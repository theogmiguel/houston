import type { ThreadId } from "@houston-app/contracts";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import { toolOutputIndicatesFailure } from "@houston-app/shared/toolOutput";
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

// Constants of the approved plan's fourth one-way door: a command's output is cut only when it is
// over 8 KiB, keeping 2 KiB at each end around a size note. A `{stdout, stderr, interrupted}`
// envelope is cut per field, which needs 4 KiB to lose anything and keeps 1 KiB at each end.
export const TRIM_THRESHOLD_BYTES = 8_192;
export const TRIM_HEAD_CHARS = 2_048;
export const TRIM_TAIL_CHARS = 2_048;
export const ENVELOPE_FIELD_THRESHOLD_CHARS = 4_096;
export const ENVELOPE_FIELD_HEAD_CHARS = 1_024;
export const ENVELOPE_FIELD_TAIL_CHARS = 1_024;

// Small transactions keep the single writer permit short. One item alone may exceed the byte cap:
// otherwise the largest outputs, the ones worth trimming, could never be trimmed.
const BATCH_MAX_ITEMS = 50;
const BATCH_MAX_BYTES = 8 * 1024 * 1024;

// Re-running the pass needs no restart; the setting is read at the start of each pass.
const PASS_INTERVAL = Duration.hours(6);
const FIRST_PASS_DELAY = Duration.minutes(1);
// A setting change starts a pass before the next interval, and switching off before it runs cancels it.
const SETTING_CHANGE_DELAY = Duration.seconds(5);

const DAY_MS = 86_400_000;

/** The ISO cutoff: a thread settled before it is old enough to trim. */
export const retentionCutoff = (nowMs: number, days: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(nowMs - days * DAY_MS));

/** Non-terminal items are never trimmed; the plan names running, pending, waiting and idle. */
export const isTerminalStatus = (status: string): boolean =>
  status !== "running" && status !== "pending" && status !== "waiting" && status !== "idle";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function codePointLength(text: string): number {
  let length = 0;
  for (let index = 0; index < text.length; index += 1, length += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) index += 1;
  }
  return length;
}

/** The first `count` code points; a surrogate pair is kept or dropped whole. */
export function headCodePoints(text: string, count: number): string {
  let index = 0;
  for (let taken = 0; taken < count && index < text.length; taken += 1) {
    const code = text.charCodeAt(index);
    index += code >= 0xd800 && code <= 0xdbff && index + 1 < text.length ? 2 : 1;
  }
  return text.slice(0, index);
}

/** The last `count` code points; a surrogate pair is kept or dropped whole. */
export function tailCodePoints(text: string, count: number): string {
  let index = text.length;
  for (let taken = 0; taken < count && index > 0; taken += 1) {
    const code = text.charCodeAt(index - 1);
    index -= code >= 0xdc00 && code <= 0xdfff && index >= 2 ? 2 : 1;
  }
  return text.slice(index);
}

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** The note between the kept head and tail; X and Y count the strings actually kept. */
export function trimNote(originalBytes: number, keptBytes: number): string {
  return `[output trimmed: was ${originalBytes} bytes, removed ${originalBytes - keptBytes} bytes]`;
}

export interface TrimmedString {
  readonly output: string;
  readonly originalBytes: number;
  readonly savedBytes: number;
}

interface CommandEnvelope {
  readonly stdout: string;
  readonly stderr: string;
  readonly interrupted: boolean;
  readonly [key: string]: unknown;
}

function parseCommandEnvelope(output: string): CommandEnvelope | null {
  if (!output.trimStart().startsWith('{"stdout"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  return isRecord(parsed) &&
    typeof parsed.stdout === "string" &&
    typeof parsed.stderr === "string" &&
    typeof parsed.interrupted === "boolean"
    ? (parsed as unknown as CommandEnvelope)
    : null;
}

function trimEnvelopeField(value: string): string {
  if (codePointLength(value) <= ENVELOPE_FIELD_THRESHOLD_CHARS) return value;
  const head = headCodePoints(value, ENVELOPE_FIELD_HEAD_CHARS);
  const tail = tailCodePoints(value, ENVELOPE_FIELD_TAIL_CHARS);
  const originalBytes = utf8Bytes(value);
  const keptBytes = utf8Bytes(head + tail);
  return `${head}${trimNote(originalBytes, keptBytes)}${tail}`;
}

/**
 * One command output cut to head, note and tail. An envelope keeps its keys and is cut per field;
 * it changes only when at least one field did. Null means it stays as stored.
 */
export function trimCommandOutput(output: string): TrimmedString | null {
  const originalBytes = utf8Bytes(output);
  if (originalBytes <= TRIM_THRESHOLD_BYTES) return null;
  const envelope = parseCommandEnvelope(output);
  if (envelope !== null) {
    const stdout = trimEnvelopeField(envelope.stdout);
    const stderr = trimEnvelopeField(envelope.stderr);
    if (stdout === envelope.stdout && stderr === envelope.stderr) return null;
    const next = JSON.stringify({ ...envelope, stdout, stderr });
    return { output: next, originalBytes, savedBytes: originalBytes - utf8Bytes(next) };
  }
  const head = headCodePoints(output, TRIM_HEAD_CHARS);
  const tail = tailCodePoints(output, TRIM_TAIL_CHARS);
  const keptBytes = utf8Bytes(head + tail);
  const next = `${head}${trimNote(originalBytes, keptBytes)}${tail}`;
  return { output: next, originalBytes, savedBytes: originalBytes - utf8Bytes(next) };
}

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
  if (parsed.exitCode === undefined && toolOutputIndicatesFailure(parsed.output.slice(0, 32_768))) {
    next.outputIndicatesFailure = true;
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

  const readEligibleRoots = (cutoff: string) =>
    sql<ShellRow>`
      SELECT shell.thread_id, shell.settled_at
      FROM houston_thread_shell AS shell
      WHERE ${LISTED_ELIGIBLE_SQL(sql)}
        AND shell.settled_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM houston_thread_output_retention_scanned AS scanned
          WHERE scanned.thread_id = shell.thread_id AND scanned.settled_at = shell.settled_at
        )
      ORDER BY shell.settled_at ASC, shell.thread_id ASC
    `.pipe(NodeSqliteClient.readOnly);

  const readEligibleChildren = (rootId: ThreadId) =>
    sql<ShellRow>`
      WITH RECURSIVE family(thread_id) AS (
        SELECT ${rootId}
        UNION ALL
        SELECT child.thread_id
        FROM houston_thread_shell AS child
        JOIN family ON child.parent_thread_id = family.thread_id
        WHERE child.deleted = 0 AND child.archived = 0
          AND (child.relationship_to_parent = 'subagent' OR child.side_chat = 1)
      )
      SELECT shell.thread_id, shell.settled_at
      FROM family
      JOIN houston_thread_shell AS shell ON shell.thread_id = family.thread_id
      WHERE family.thread_id <> ${rootId}
        AND shell.settled_at IS NOT NULL
        AND shell.settled_override IS NOT 'active'
        AND NOT EXISTS (
          SELECT 1 FROM houston_thread_output_retention_scanned AS scanned
          WHERE scanned.thread_id = shell.thread_id AND scanned.settled_at = shell.settled_at
        )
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
            INSERT INTO houston_thread_output_retention_scanned (thread_id, settled_at)
            SELECT thread_id, settled_at FROM houston_thread_shell
            WHERE thread_id = ${input.threadId} AND settled_at = ${input.recordSettledAt}
            ON CONFLICT (thread_id) DO UPDATE SET settled_at = excluded.settled_at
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
  // trim commands in small batches. A thread is recorded only when every item was examined,
  // none was non-terminal and none was skipped by the batch recheck.
  const examineThread = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly ownerId: ThreadId | null;
    readonly settledAt: string;
    readonly cutoff: string;
    readonly nowIso: string;
    readonly beforeBatch: Effect.Effect<void>;
  }) {
    let cursor = { ordinal: -1, itemId: "" };
    let current = yield* readNextItem(input.threadId, cursor);
    let recordable = true;
    let skippedAny = false;
    let trimmedTotal = 0;
    let savedTotal = 0;
    if (current === null) {
      // Nothing to trim, but the thread was examined: record it so later passes skip it.
      yield* commitBatch({
        ...input,
        trims: [],
        recordSettledAt: input.settledAt,
        recordable: true,
      });
      return { itemsTrimmed: 0, bytesSaved: 0 };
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
    return { itemsTrimmed: trimmedTotal, bytesSaved: savedTotal };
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
    let itemsTrimmed = 0;
    let bytesSaved = 0;
    for (const root of roots) {
      const children = yield* readEligibleChildren(root.thread_id);
      for (const thread of [
        { ...root, ownerId: null },
        ...children.map((child) => ({ ...child, ownerId: root.thread_id })),
      ]) {
        const result = yield* examineThread({
          threadId: thread.thread_id,
          ownerId: thread.ownerId,
          settledAt: thread.settled_at,
          cutoff,
          nowIso,
          beforeBatch,
        });
        itemsTrimmed += result.itemsTrimmed;
        bytesSaved += result.bytesSaved;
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

  const start = Effect.fn("ThreadOutputRetention.start")(function* () {
    const changes = yield* settingsService.subscribeChanges;
    let lastDays = yield* readSetting.pipe(Effect.orDie);
    yield* forkParked(
      Effect.sleep(FIRST_PASS_DELAY).pipe(
        Effect.andThen(runPass()),
        Effect.repeat(Schedule.spaced(PASS_INTERVAL)),
        Effect.asVoid,
      ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) => {
        const days = settings.storageCleanup.trimOutputAfterDays;
        if (days === lastDays) return Effect.void;
        lastDays = days;
        if (days === null) return Effect.void;
        return Effect.sleep(SETTING_CHANGE_DELAY).pipe(Effect.andThen(runPass()), Effect.asVoid);
      }).pipe(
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
