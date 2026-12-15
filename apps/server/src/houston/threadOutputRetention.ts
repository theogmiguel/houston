import type { ThreadId } from "@houston-app/contracts";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import { toolOutputIndicatesFailure, trimCommandOutput } from "@houston-app/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";

import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";

// The trim rule itself is shared with the render capture, so a capture shows exactly what the
// server stores for the same output.
export {
  ENVELOPE_FIELD_HEAD_CHARS,
  ENVELOPE_FIELD_TAIL_CHARS,
  ENVELOPE_FIELD_THRESHOLD_CHARS,
  headCodePoints,
  tailCodePoints,
  TRIM_HEAD_CHARS,
  TRIM_TAIL_CHARS,
  TRIM_THRESHOLD_BYTES,
  trimCommandOutput,
  trimNote,
  type TrimmedString,
} from "@houston-app/shared/toolOutput";

// Small transactions keep the single writer permit short. One item alone may exceed the byte cap:
// otherwise the largest outputs, the ones worth trimming, could never be trimmed.
const BATCH_MAX_ITEMS = 50;
const BATCH_MAX_BYTES = 8 * 1024 * 1024;

// Re-running the pass needs no restart; the setting is read at the start of each pass and again
// before every batch, so switching it off stops a pass that is already running.
const PASS_INTERVAL = Duration.hours(6);
const FIRST_PASS_DELAY = Duration.minutes(1);
// The same minute as the first pass: switching off within it prevents any trim (AD-E16-5).
const SETTING_CHANGE_DELAY = Duration.minutes(1);

// The meaning of a `houston_thread_output_retention_scanned` record. A record written by an
// older version is read again instead of skipped, so a later slice (tool output) does not
// inherit threads that were examined for commands only.
export const RETENTION_RECORD_VERSION = 1;

const DAY_MS = 86_400_000;

/** The ISO cutoff: a thread settled before it is old enough to trim. */
export const retentionCutoff = (nowMs: number, days: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(nowMs - days * DAY_MS));

/** Non-terminal items are never trimmed; the plan names running, pending, waiting and idle. */
export const isTerminalStatus = (status: string): boolean =>
  status !== "running" && status !== "pending" && status !== "waiting" && status !== "idle";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type CommandTrimResult =
  | { readonly kind: "unchanged" }
  | { readonly kind: "malformed" }
  | {
      readonly kind: "trimmed";
      readonly payloadJson: string;
      readonly originalBytes: number;
      readonly savedBytes: number;
    };

/**
 * What one stored command payload becomes. A trimmed item keeps every other field: its input,
 * exit code, status and title. When no exit code was reported and the pre-trim head described a
 * failure, the failure flag is stored so the wire keeps showing it after the middle is gone.
 */
export function trimCommandPayload(payloadJson: string, trimmedAt: string): CommandTrimResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return { kind: "malformed" };
  }
  if (!isRecord(parsed) || parsed.type !== "command_execution") return { kind: "malformed" };
  if (parsed.outputTrimmed !== undefined) return { kind: "unchanged" };
  if (typeof parsed.output !== "string") return { kind: "unchanged" };
  const trimmed = trimCommandOutput(parsed.output);
  if (trimmed === null) return { kind: "unchanged" };
  const next: Record<string, unknown> = {
    ...parsed,
    output: trimmed.output,
    outputTrimmed: { originalBytes: trimmed.originalBytes, trimmedAt },
  };
  if (parsed.exitCode === undefined) {
    // Judge the untrimmed head, and always store the verdict: the wire must not rescan the kept
    // tail and turn a command into a failure the original output never reported.
    next.outputIndicatesFailure = toolOutputIndicatesFailure(parsed.output.slice(0, 32_768));
  }
  return {
    kind: "trimmed",
    payloadJson: JSON.stringify(next),
    originalBytes: trimmed.originalBytes,
    savedBytes: trimmed.savedBytes,
  };
}

export interface RetentionPassResult {
  readonly itemsTrimmed: number;
  readonly bytesSaved: number;
}

const EMPTY_PASS: RetentionPassResult = { itemsTrimmed: 0, bytesSaved: 0 };

interface ShellRow {
  readonly thread_id: ThreadId;
  readonly settled_at: string;
}

interface PlannedTrim {
  readonly itemId: string;
  readonly scannedPayload: string;
  readonly nextPayload: string;
  readonly originalBytes: number;
  readonly savedBytes: number;
}

interface BatchOutcome {
  readonly trimmed: number;
  readonly savedBytes: number;
  readonly originalBytes: number;
  readonly skipped: number;
  readonly recorded: boolean;
}

export class ThreadOutputRetention extends Context.Service<
  ThreadOutputRetention,
  {
    /**
     * Runs one pass now, bounded by the setting and the eligible, not yet examined threads.
     * `beforeBatch` runs between a batch's scan and its transaction; tests use it to change state
     * the in-transaction recheck must notice.
     */
    readonly runNow: (beforeBatch?: Effect.Effect<void>) => Effect.Effect<RetentionPassResult>;
  }
>()("@houston-app/cli/houston/threadOutputRetention") {}

// The listed-thread rule, repeated word for word from the retention index's WHERE terms so the
// partial index serves it.
const LISTED_ELIGIBLE_SQL = (sql: SqlClient.SqlClient) => sql`deleted = 0 AND archived = 0
  AND settled_override = 'settled' AND settled_at IS NOT NULL AND pinned_at IS NULL
  AND relationship_to_parent IS NOT 'subagent' AND side_chat IS NOT 1`;

const make = Effect.fn("ThreadOutputRetention.make")(function* (options: {
  readonly start: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const settingsService = yield* Settings.ServerSettingsService;

  const readSetting = settingsService.getSettings.pipe(
    Effect.map((settings) => settings.storageCleanup.trimOutputAfterDays),
  );

  interface ChildRow extends ShellRow {
    readonly owner_id: ThreadId;
  }

  const readEligibleRoots = (cutoff: string) =>
    sql<ShellRow>`
      SELECT shell.thread_id, shell.settled_at
      FROM houston_thread_shell AS shell
      WHERE ${LISTED_ELIGIBLE_SQL(sql)}
        AND shell.settled_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM houston_thread_output_retention_scanned AS scanned
          WHERE scanned.thread_id = shell.thread_id AND scanned.settled_at = shell.settled_at
            AND scanned.version = ${RETENTION_RECORD_VERSION}
        )
      ORDER BY shell.settled_at ASC, shell.thread_id ASC
    `.pipe(NodeSqliteClient.readOnly);

  // Children are selected on their own, then their owner is found by walking parent_thread_id up
  // to the nearest listed thread. Selecting them under unexamined owners only would miss a child
  // that settles after its owner was recorded. The walk stops at an archived or deleted
  // intermediate subagent: such a thread is excluded, so its descendants are not reached through it.
  const readEligibleChildren = (cutoff: string) =>
    sql<ChildRow>`
      WITH RECURSIVE
        unexamined_child(thread_id, settled_at, parent_thread_id) AS (
          SELECT shell.thread_id, shell.settled_at, shell.parent_thread_id
          FROM houston_thread_shell AS shell
          WHERE (shell.relationship_to_parent = 'subagent' OR shell.side_chat = 1)
            AND shell.deleted = 0 AND shell.archived = 0
            AND shell.settled_at IS NOT NULL
            AND shell.settled_override IS NOT 'active'
            AND NOT EXISTS (
              SELECT 1 FROM houston_thread_output_retention_scanned AS scanned
              WHERE scanned.thread_id = shell.thread_id AND scanned.settled_at = shell.settled_at
                AND scanned.version = ${RETENTION_RECORD_VERSION}
            )
        ),
        ancestors(child_id, ancestor_id, is_owner) AS (
          SELECT child.thread_id, parent.thread_id,
            CASE WHEN parent.relationship_to_parent IS NOT 'subagent' AND parent.side_chat IS NOT 1
              THEN 1 ELSE 0 END
          FROM unexamined_child AS child
          JOIN houston_thread_shell AS parent ON parent.thread_id = child.parent_thread_id
          UNION ALL
          SELECT walk.child_id, parent.thread_id,
            CASE WHEN parent.relationship_to_parent IS NOT 'subagent' AND parent.side_chat IS NOT 1
              THEN 1 ELSE 0 END
          FROM ancestors AS walk
          JOIN houston_thread_shell AS current ON current.thread_id = walk.ancestor_id
          JOIN houston_thread_shell AS parent ON parent.thread_id = current.parent_thread_id
          WHERE walk.is_owner = 0 AND current.deleted = 0 AND current.archived = 0
            AND parent.deleted = 0 AND parent.archived = 0
        )
      SELECT walk.child_id AS thread_id, child.settled_at AS settled_at,
        walk.ancestor_id AS owner_id
      FROM ancestors AS walk
      JOIN unexamined_child AS child ON child.thread_id = walk.child_id
      WHERE walk.is_owner = 1
        AND EXISTS (
          SELECT 1 FROM houston_thread_shell AS owner
          WHERE owner.thread_id = walk.ancestor_id AND ${LISTED_ELIGIBLE_SQL(sql)}
            AND owner.settled_at < ${cutoff}
        )
      ORDER BY child.settled_at ASC, walk.child_id ASC
    `.pipe(NodeSqliteClient.readOnly);

  const readNextItem = (
    threadId: ThreadId,
    cursor: { readonly ordinal: number; readonly itemId: string },
  ) =>
    sql<{
      readonly turn_item_id: string;
      readonly type: string;
      readonly status: string;
      readonly ordinal: number;
      readonly payload_json: string;
    }>`
      SELECT turn_item_id, type, status, ordinal, payload_json
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId}
        AND type IN ('command_execution', 'dynamic_tool')
        AND (ordinal > ${cursor.ordinal} OR (ordinal = ${cursor.ordinal} AND turn_item_id > ${cursor.itemId}))
      ORDER BY ordinal ASC, turn_item_id ASC
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0] ?? null),
    );

  // The in-transaction recheck: the thread is still eligible, and a child's owner still is. The
  // owner is the nearest listed ancestor, which the family walk found, never `root_thread_id`: a
  // fork shares its source's root.
  const stillEligible = Effect.fnUntraced(function* (
    threadId: ThreadId,
    ownerId: ThreadId | null,
    cutoff: string,
  ) {
    // A child needs no age of its own; its owner's age is checked below.
    const thread = yield* sql<{ readonly eligible: number }>`
        SELECT 1 AS eligible FROM houston_thread_shell
        WHERE thread_id = ${threadId} AND deleted = 0 AND archived = 0
          AND ${
            ownerId === null
              ? sql`${LISTED_ELIGIBLE_SQL(sql)} AND settled_at < ${cutoff}`
              : sql`settled_at IS NOT NULL AND settled_override IS NOT 'active'`
          }
      `;
    if (thread.length === 0) return false;
    if (ownerId === null) return true;
    const owner = yield* sql<{ readonly eligible: number }>`
        SELECT 1 AS eligible FROM houston_thread_shell
        WHERE thread_id = ${ownerId} AND ${LISTED_ELIGIBLE_SQL(sql)} AND settled_at < ${cutoff}
      `;
    return owner.length > 0;
  });

  const commitBatch = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly ownerId: ThreadId | null;
    readonly cutoff: string;
    readonly nowIso: string;
    readonly trims: ReadonlyArray<PlannedTrim>;
    readonly recordSettledAt: string | null;
    readonly recordable: boolean;
  }): Effect.fn.Return<BatchOutcome, SqlError.SqlError> {
    if (input.trims.length === 0 && !(input.recordable && input.recordSettledAt !== null)) {
      return { trimmed: 0, savedBytes: 0, originalBytes: 0, skipped: 0, recorded: false };
    }
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if (!(yield* stillEligible(input.threadId, input.ownerId, input.cutoff))) {
          return {
            trimmed: 0,
            savedBytes: 0,
            originalBytes: 0,
            skipped: input.trims.length,
            recorded: false,
          };
        }
        let trimmed = 0;
        let savedBytes = 0;
        let originalBytes = 0;
        for (const trim of input.trims) {
          // Byte-identical means nothing rewrote it since the scan; a live event that did is
          // retried next pass. The marker and the terminal state are rechecked from that payload.
          const updated = yield* sql<{ readonly turn_item_id: string }>`
            UPDATE orchestration_v2_projection_turn_items
            SET payload_json = ${trim.nextPayload}
            WHERE turn_item_id = ${trim.itemId}
              AND payload_json = ${trim.scannedPayload}
              AND type = 'command_execution'
              AND status NOT IN ('running', 'pending', 'waiting', 'idle')
            RETURNING turn_item_id
          `;
          if (updated.length === 0) continue;
          trimmed += 1;
          savedBytes += trim.savedBytes;
          originalBytes += trim.originalBytes;
        }
        if (trimmed > 0) {
          yield* sql`
            UPDATE houston_thread_output_retention_state
            SET total_items = total_items + ${trimmed},
              total_bytes_saved = total_bytes_saved + ${savedBytes},
              total_output_bytes = total_output_bytes + ${originalBytes},
              last_run_at = ${input.nowIso}
            WHERE id = 1
          `;
        }
        let recorded = false;
        if (input.recordable && input.recordSettledAt !== null && trimmed === input.trims.length) {
          // Only when the thread still settles at the time examined; otherwise the next pass
          // reads it again.
          const rows = yield* sql<{ readonly thread_id: string }>`
            INSERT INTO houston_thread_output_retention_scanned (thread_id, settled_at, version)
            SELECT thread_id, settled_at, ${RETENTION_RECORD_VERSION} FROM houston_thread_shell
            WHERE thread_id = ${input.threadId} AND settled_at = ${input.recordSettledAt}
            ON CONFLICT (thread_id) DO UPDATE
              SET settled_at = excluded.settled_at, version = excluded.version
            RETURNING thread_id
          `;
          recorded = rows.length > 0;
        }
        return {
          trimmed,
          savedBytes,
          originalBytes,
          skipped: input.trims.length - trimmed,
          recorded,
        };
      }),
    );
  });

  // One thread: read its command and tool items in ordinal order, one payload at a time, and
  // trim commands in small batches. It is recorded only when every item was examined, none was
  // non-terminal and none was skipped by the recheck; the setting is read again before each
  // batch, so switching it off (or changing it) stops the pass instead of trimming at the old cutoff.
  const examineThread = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly ownerId: ThreadId | null;
    readonly settledAt: string;
    readonly cutoff: string;
    readonly days: number;
    readonly nowIso: string;
    readonly beforeBatch: Effect.Effect<void>;
  }) {
    let cursor = { ordinal: -1, itemId: "" };
    let current = yield* readNextItem(input.threadId, cursor);
    let recordable = true;
    let skippedAny = false;
    let trimmedTotal = 0;
    let savedTotal = 0;
    const stillEnabled = readSetting.pipe(Effect.map((days) => days === input.days));
    if (current === null) {
      // Nothing to trim, but the thread was examined: record it so later passes skip it.
      if (!(yield* stillEnabled)) return { itemsTrimmed: 0, bytesSaved: 0, stopped: true };
      yield* commitBatch({
        ...input,
        trims: [],
        recordSettledAt: input.settledAt,
        recordable: true,
      });
      return { itemsTrimmed: 0, bytesSaved: 0, stopped: false };
    }
    let batch: PlannedTrim[] = [];
    let batchBytes = 0;
    while (current !== null) {
      cursor = { ordinal: current.ordinal, itemId: current.turn_item_id };
      const next = yield* readNextItem(input.threadId, cursor);
      if (!isTerminalStatus(current.status)) {
        recordable = false;
      } else if (current.type === "command_execution") {
        // Tool items are examined but not trimmed yet: the tool slice owns their summary.
        const decision = trimCommandPayload(current.payload_json, input.nowIso);
        if (decision.kind === "malformed") {
          recordable = false;
          yield* Effect.logWarning("Output retention skipped a malformed turn item", {
            threadId: input.threadId,
            itemId: current.turn_item_id,
          });
        } else if (decision.kind === "trimmed") {
          const bytes = decision.originalBytes;
          if (
            batch.length > 0 &&
            (batch.length >= BATCH_MAX_ITEMS || batchBytes + bytes > BATCH_MAX_BYTES)
          ) {
            yield* input.beforeBatch;
            if (!(yield* stillEnabled)) {
              return { itemsTrimmed: trimmedTotal, bytesSaved: savedTotal, stopped: true };
            }
            const outcome: BatchOutcome = yield* commitBatch({
              ...input,
              trims: batch,
              recordSettledAt: null,
              recordable: false,
            });
            skippedAny ||= outcome.skipped > 0;
            trimmedTotal += outcome.trimmed;
            savedTotal += outcome.savedBytes;
            batch = [];
            batchBytes = 0;
          }
          batch.push({
            itemId: current.turn_item_id,
            scannedPayload: current.payload_json,
            nextPayload: decision.payloadJson,
            originalBytes: decision.originalBytes,
            savedBytes: decision.savedBytes,
          });
          batchBytes += bytes;
        }
      }
      if (next === null || batch.length >= BATCH_MAX_ITEMS || batchBytes >= BATCH_MAX_BYTES) {
        yield* input.beforeBatch;
        if (!(yield* stillEnabled)) {
          return { itemsTrimmed: trimmedTotal, bytesSaved: savedTotal, stopped: true };
        }
        const outcome: BatchOutcome = yield* commitBatch({
          ...input,
          trims: batch,
          recordSettledAt: next === null ? input.settledAt : null,
          recordable: recordable && !skippedAny,
        });
        skippedAny ||= outcome.skipped > 0;
        trimmedTotal += outcome.trimmed;
        savedTotal += outcome.savedBytes;
        batch = [];
        batchBytes = 0;
      }
      current = next;
      yield* Effect.yieldNow;
    }
    return { itemsTrimmed: trimmedTotal, bytesSaved: savedTotal, stopped: false };
  });

  const runPassOnce = Effect.fn("ThreadOutputRetention.runPass")(function* (
    beforeBatch: Effect.Effect<void> = Effect.void,
  ) {
    const days = yield* readSetting;
    if (days === null) return EMPTY_PASS;
    const nowMs = yield* Clock.currentTimeMillis;
    const cutoff = retentionCutoff(nowMs, days);
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const roots = yield* readEligibleRoots(cutoff);
    const children = yield* readEligibleChildren(cutoff);
    let itemsTrimmed = 0;
    let bytesSaved = 0;
    const queue = [
      ...roots.map((root) => ({ ...root, ownerId: null })),
      ...children.map((child) => ({
        thread_id: child.thread_id,
        settled_at: child.settled_at,
        ownerId: child.owner_id,
      })),
    ];
    for (const thread of queue) {
      const result = yield* examineThread({
        threadId: thread.thread_id,
        ownerId: thread.ownerId,
        settledAt: thread.settled_at,
        cutoff,
        days,
        nowIso,
        beforeBatch,
      });
      itemsTrimmed += result.itemsTrimmed;
      bytesSaved += result.bytesSaved;
      if (result.stopped) {
        break;
      }
      yield* Effect.yieldNow;
    }
    return { itemsTrimmed, bytesSaved };
  });
  const runPass = (beforeBatch: Effect.Effect<void> = Effect.void) =>
    runPassOnce(beforeBatch).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Output retention pass failed", { cause }).pipe(Effect.as(EMPTY_PASS)),
      ),
    );

  // A scheduled pass must not start inside the minute after the setting changed: switching off
  // in that minute then prevents every trim, whichever pass would have run first (AD-E16-5). The
  // change-triggered pass sleeps the same minute, so the guard never skips it; the six-hourly
  // pass is skipped and that pass covers it once the minute has passed.
  let lastSettingChangeAtMs: number | null = null;
  const runScheduledPass = Effect.gen(function* () {
    if (lastSettingChangeAtMs !== null) {
      const nowMs = yield* Clock.currentTimeMillis;
      if (nowMs - lastSettingChangeAtMs < Duration.toMillis(SETTING_CHANGE_DELAY)) {
        return EMPTY_PASS;
      }
    }
    return yield* runPass();
  });

  const start = Effect.fn("ThreadOutputRetention.start")(function* () {
    const changes = yield* settingsService.subscribeChanges;
    let lastDays = yield* readSetting.pipe(Effect.orDie);
    yield* forkParked(
      Effect.sleep(FIRST_PASS_DELAY).pipe(
        Effect.andThen(runScheduledPass),
        Effect.repeat(Schedule.spaced(PASS_INTERVAL)),
        Effect.asVoid,
      ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) =>
        Effect.gen(function* () {
          const days = settings.storageCleanup.trimOutputAfterDays;
          if (days === lastDays) return;
          lastDays = days;
          lastSettingChangeAtMs = yield* Clock.currentTimeMillis;
          if (days === null) return;
          yield* Effect.sleep(SETTING_CHANGE_DELAY);
          yield* runScheduledPass;
        }),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Output retention settings stream failed", { cause }),
        ),
      ),
    );
  });
  if (options.start) yield* start();

  return ThreadOutputRetention.of({ runNow: runPass });
});

export const layer = Layer.effect(ThreadOutputRetention, make({ start: true }));

/** The service without its background loop, for tests that run passes themselves. */
export const layerTest = Layer.effect(ThreadOutputRetention, make({ start: false }));
