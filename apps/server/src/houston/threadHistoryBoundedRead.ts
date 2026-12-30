import {
  RunId,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@houston-app/contracts";
import { createOrchestrationV2TurnItemVisibility } from "@houston-app/shared/orchestrationV2Timeline";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import {
  DEFERRED_WORK_ITEM_TYPES,
  THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT,
  decodeThreadHistoryCursor,
  deferredWorkAnchor,
  isDeferrableWorkItem,
  isThreadHistoryUserTurn,
  olderHistoryPagePolicy,
  selectHistoryPageFromCursor,
  type SelectTimelinePageResult,
  type ThreadHistoryPagePolicy,
} from "../orchestration-v2/threadHistoryPaging.ts";
import {
  timelineIndexColumns,
  timelineIndexJoins,
  toTimelineIndexItem,
  type TimelineIndexItem,
  type TimelineIndexSqlRow,
} from "./timelineIndexRows.ts";

// Houston: reads the rows near an older history page, not the whole thread. Only the plain and
// deferred work pages of a non-fork thread, for a cursor on a visible item and no
// `throughEntryId`; any other request gets null and the full read.

/** False makes `getThreadHistoryPage` read every item of the thread: the reference tests compare with. */
export const BoundedHistoryRead = Context.Reference<boolean>("houston/BoundedHistoryRead", {
  defaultValue: () => true,
});

export type BoundedHistoryItem = TimelineIndexItem & {
  readonly deferredWork?: OrchestrationV2TurnItem["deferredWork"];
};

export type BoundedHistoryRow = {
  readonly sourceThreadId: ThreadId;
  readonly sourceItemId: TurnItemId;
  readonly visibility: "local";
  readonly item: BoundedHistoryItem;
  readonly position: number;
  readonly canonicalPosition: number;
};

export type BoundedHistoryRecords = {
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>;
  readonly attempts: ReadonlyArray<
    Pick<OrchestrationV2RunAttempt, "runId" | "rootNodeId" | "status">
  >;
};

export type BoundedHistorySelection = {
  readonly policy: ThreadHistoryPagePolicy;
  readonly page: SelectTimelinePageResult<BoundedHistoryRow>;
  readonly hasUserTurns: boolean;
  /** The visible interrupt requests of these runs, oldest first. */
  readonly readInterruptRequests: (
    runIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<BoundedHistoryRow>, unknown>;
};

type Key = { readonly ordinal: number; readonly id: string };
/** Ordinals count up one by one in a thread, so an ordinal names one row. */
type WorkGroup = {
  readonly count: number;
  readonly firstOrdinal: number;
  readonly lastOrdinal: number;
  /** Set for the groups that fold, which are the ones that need it. */
  lastId?: string | undefined;
};
type RunFacts = {
  readonly blocked: boolean;
  /** The visible user messages of the run, oldest first: each starts a segment of its work. */
  readonly userMessages: ReadonlyArray<Key>;
  /** The foldable work of the run by segment and attempt, as `groupKey` names them. */
  readonly groups: ReadonlyMap<string, WorkGroup>;
};

const FIRST_CHUNK = 256;
const CHUNK_GROWTH = 2;
/** The growth while folded work leaves under a quarter of the rows read for the page. */
const FOLDED_CHUNK_GROWTH = 4;
const USER_TURN_PROBE = 16;
/** Stands in for a position until the page is numbered. */
const UNNUMBERED = -1;
const THREAD_RUN_INDEX = "orchestration_v2_projection_turn_items_thread_run_idx";
const RUN_ORDINAL_INDEX = "orchestration_v2_projection_turn_items_run_ordinal_idx";
/** Covers the columns visibility and paging read (houston/projectionReadModels.ts). */
const TIMELINE_INDEX = "houston_turn_items_timeline_idx";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeList = (values: ReadonlyArray<string>) => encodeJson(values);
const isBefore = (a: Key, b: Key) =>
  a.ordinal < b.ordinal || (a.ordinal === b.ordinal && a.id < b.id);
const groupKey = (segment: number, attemptId: string | null) => `${segment}:${attemptId ?? ""}`;

export const readBoundedHistorySelection = Effect.fn("ProjectionStore.readBoundedHistorySelection")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly threadId: ThreadId;
    readonly cursor: string;
    readonly snapshotSequence: number;
    readonly records: BoundedHistoryRecords;
    /** Group finished work the way the deferred work view does. */
    readonly deferred: boolean;
    /** The condition that marks a dynamic tool whose output stays inline (the full read's). */
    readonly inlineWorkOutput: Statement.Fragment;
  }): Effect.fn.Return<BoundedHistorySelection | null, unknown> {
    const { sql, threadId, records, deferred, inlineWorkOutput } = input;
    const decoded = (() => {
      try {
        return decodeThreadHistoryCursor(input.cursor);
      } catch {
        return null;
      }
    })();
    if (decoded === null || decoded.inclusive === true || decoded.st !== String(threadId)) {
      return null;
    }

    const runStatus = new Map<string, string>(
      records.runs.map((run) => [String(run.id), run.status]),
    );
    const idsWithStatus = (status: string) =>
      records.runs.flatMap((run) => (run.status === status ? [String(run.id)] : []));
    const rolledBack = idsWithStatus("rolled_back");
    const cancelled = idsWithStatus("cancelled");
    const supersededRoots = new Map<string, Set<string>>();
    for (const attempt of records.attempts) {
      if (attempt.status !== "superseded") continue;
      const roots = supersededRoots.get(String(attempt.runId)) ?? new Set<string>();
      roots.add(String(attempt.rootNodeId));
      supersededRoots.set(String(attempt.runId), roots);
    }
    const supersededRuns = [...supersededRoots.keys()];

    const interruptRuns =
      supersededRuns.length === 0
        ? new Set<string>()
        : new Set(
            (yield* sql<{ readonly run_id: string }>`
              SELECT DISTINCT run_id FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ${threadId} AND type = 'run_interrupt_request'
                AND run_id IN (SELECT value FROM json_each(${encodeList(supersededRuns)}))
            `).map((row) => row.run_id),
          );
    const isVisible = createOrchestrationV2TurnItemVisibility({
      runs: records.runs,
      attempts: records.attempts,
      items: [...interruptRuns].map((runId) => ({
        type: "run_interrupt_request" as const,
        runId: RunId.make(runId),
        nodeId: null,
      })),
    });

    const toItem = (row: TimelineIndexSqlRow): BoundedHistoryItem =>
      toTimelineIndexItem(row, threadId, runStatus);
    const toRow = (item: BoundedHistoryItem, position: number): BoundedHistoryRow => ({
      sourceThreadId: threadId,
      sourceItemId: item.id,
      visibility: "local",
      item,
      position,
      canonicalPosition: position,
    });

    // The same columns and joins as the read of every item; the deferred work view adds the
    // attempt and the inline-output flag to them.
    const itemColumns = timelineIndexColumns(sql, {
      includePersistentOutput: deferred,
      inlineWorkOutput,
    });
    const itemJoins = timelineIndexJoins(sql, deferred);
    const plainColumns = timelineIndexColumns(sql, {
      includePersistentOutput: false,
      inlineWorkOutput,
    });

    // Deferred work folds a run's finished work into groups that the whole run sets, so the
    // grouping facts of each run in the window come from SQLite aggregates, not from its rows.
    const runFacts = new Map<string, RunFacts>();
    const loadRunFacts = Effect.fn("ProjectionStore.readBoundedRunFacts")(function* (
      runIds: ReadonlyArray<string>,
    ) {
      const missing = [...new Set(runIds)].filter((runId) => !runFacts.has(runId));
      if (missing.length === 0) return;
      const wanted = encodeList(missing);
      // A run's rows lie between its first and last ordinal, which the covering timeline index
      // reads in order without opening the rows.
      const spans = yield* sql<{
        readonly run_id: string;
        readonly first_ordinal: number | null;
        readonly last_ordinal: number | null;
      }>`
        SELECT wanted.value AS run_id,
          (SELECT MIN(span.ordinal) FROM orchestration_v2_projection_turn_items AS span
            INDEXED BY ${sql.literal(RUN_ORDINAL_INDEX)} WHERE span.run_id = wanted.value) AS first_ordinal,
          (SELECT MAX(span.ordinal) FROM orchestration_v2_projection_turn_items AS span
            INDEXED BY ${sql.literal(RUN_ORDINAL_INDEX)} WHERE span.run_id = wanted.value) AS last_ordinal
        FROM json_each(${wanted}) AS wanted
      `;
      const spanOf = new Map(spans.map((span) => [span.run_id, span]));
      const spanList = encodeJson(
        spans.flatMap((span) =>
          span.first_ordinal === null ? [] : [[span.run_id, span.first_ordinal, span.last_ordinal]],
        ),
      );
      const markers = yield* sql<TimelineIndexSqlRow>`
        WITH span(run_id, first_ordinal, last_ordinal) AS (
          SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(${spanList})
        )
        SELECT ${plainColumns}
        FROM span CROSS JOIN orchestration_v2_projection_turn_items AS item INDEXED BY ${sql.literal(TIMELINE_INDEX)}
        WHERE item.thread_id = ${threadId} AND item.run_id = span.run_id
          AND item.ordinal >= span.first_ordinal AND item.ordinal <= span.last_ordinal
          AND (item.type IN ('user_message', 'run_interrupt_request', 'run_interrupt_result')
            OR (item.type = 'error' AND item.status = 'failed' AND item.parent_item_id IS NULL))
      `;
      const attempts = yield* sql<{
        readonly attempt_id: string;
        readonly run_id: string;
        readonly root_node_id: string;
        readonly attempt_ordinal: number;
        readonly status: string;
      }>`
        SELECT attempt_id, run_id, root_node_id, attempt_ordinal, status
        FROM orchestration_v2_projection_run_attempts
        WHERE thread_id = ${threadId} AND run_id IN (SELECT value FROM json_each(${wanted}))
      `;
      // The attempt of a row is the latest one of its root.
      const attemptOf = new Map<string, (typeof attempts)[number]>();
      for (const attempt of attempts) {
        const key = `${attempt.run_id}\u0000${attempt.root_node_id}`;
        const known = attemptOf.get(key);
        if (known === undefined || known.attempt_ordinal < attempt.attempt_ordinal)
          attemptOf.set(key, attempt);
      }
      const blocked = new Set<string>();
      const userMessages = new Map<string, Array<Key>>(missing.map((runId) => [runId, []]));
      for (const row of markers) {
        if (row.run_id === null || !isVisible(toItem(row))) continue;
        if (row.type === "user_message")
          userMessages.get(row.run_id)!.push({ ordinal: row.ordinal, id: row.turn_item_id });
        else blocked.add(row.run_id);
      }
      // A run keeps all its rows unless it completed or one of its attempts was superseded.
      const superseded = new Set(
        attempts.filter((attempt) => attempt.status === "superseded").map((a) => a.run_id),
      );
      const foldable = missing.filter(
        (runId) =>
          !blocked.has(runId) && (runStatus.get(runId) === "completed" || superseded.has(runId)),
      );
      const segments = foldable.flatMap((runId) => {
        const starts = userMessages.get(runId)!.sort((a, b) => (isBefore(a, b) ? -1 : 1));
        userMessages.set(runId, starts);
        const span = spanOf.get(runId);
        return [...starts, null].map((end, segment) => {
          // A segment runs from its user message to the next one; the first from the run's start.
          const from = segment === 0 ? (span?.first_ordinal ?? -1) : starts[segment - 1]!.ordinal;
          const to = end?.ordinal ?? (span?.last_ordinal ?? Number.MAX_SAFE_INTEGER) + 1;
          return [runId, segment, from, to];
        });
      });
      const groupRows =
        segments.length === 0
          ? []
          : yield* sql<{
              readonly run_id: string;
              readonly segment: number;
              readonly root_id: string | null;
              readonly n: number;
              readonly first_ordinal: number;
              readonly last_ordinal: number;
            }>`
              WITH segment(run_id, segment, from_ordinal, to_ordinal) AS (
                SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3
                FROM json_each(${encodeJson(segments)})
              )
              -- The work is counted per node first: a run's work has few nodes, and the root of a
              -- row is found once per node, not once per row.
              SELECT part.run_id AS run_id, part.segment AS segment,
                COALESCE(node.root_node_id, part.node_id) AS root_id, SUM(part.n) AS n,
                MIN(part.first_ordinal) AS first_ordinal, MAX(part.last_ordinal) AS last_ordinal
              FROM (
                SELECT item.run_id AS run_id, segment.segment AS segment, item.node_id AS node_id,
                  COUNT(*) AS n, MIN(item.ordinal) AS first_ordinal, MAX(item.ordinal) AS last_ordinal
                FROM segment
                  CROSS JOIN orchestration_v2_projection_turn_items AS item INDEXED BY ${sql.literal(TIMELINE_INDEX)}
                WHERE item.thread_id = ${threadId} AND item.run_id = segment.run_id
                  AND item.ordinal >= segment.from_ordinal AND item.ordinal < segment.to_ordinal
                  AND item.status = 'completed'
                  AND item.type IN ${sql.in(DEFERRED_WORK_ITEM_TYPES)}
                  AND NOT (${inlineWorkOutput})
                GROUP BY item.run_id, segment.segment, item.node_id
              ) AS part
                LEFT JOIN orchestration_v2_projection_nodes AS node ON node.node_id = part.node_id
              GROUP BY part.run_id, part.segment, root_id
            `;
      const groups = new Map<string, Map<string, WorkGroup>>();
      for (const row of groupRows) {
        const attempt =
          row.root_id === null ? undefined : attemptOf.get(`${row.run_id}\u0000${row.root_id}`);
        if (runStatus.get(row.run_id) !== "completed" && attempt?.status !== "superseded") continue;
        const runGroups = groups.get(row.run_id) ?? new Map<string, WorkGroup>();
        groups.set(row.run_id, runGroups);
        const key = groupKey(row.segment, attempt?.attempt_id ?? null);
        const known = runGroups.get(key);
        runGroups.set(
          key,
          known === undefined
            ? { count: row.n, firstOrdinal: row.first_ordinal, lastOrdinal: row.last_ordinal }
            : {
                count: known.count + row.n,
                firstOrdinal: Math.min(known.firstOrdinal, row.first_ordinal),
                lastOrdinal: Math.max(known.lastOrdinal, row.last_ordinal),
              },
        );
      }
      // A group that folds carries the cursor of its last row: look those rows up by ordinal.
      const folding = [...groups.values()]
        .flatMap((runGroups) => [...runGroups.values()])
        .filter((group) => group.count > THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT);
      if (folding.length > 0) {
        const lastRows = yield* sql<{ readonly turn_item_id: string; readonly ordinal: number }>`
          SELECT turn_item_id, ordinal FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId}
            AND ordinal IN (SELECT value FROM json_each(${encodeJson(folding.map((group) => group.lastOrdinal))}))
        `;
        const idOf = new Map(lastRows.map((row) => [row.ordinal, row.turn_item_id]));
        for (const group of folding) group.lastId = idOf.get(group.lastOrdinal);
      }
      for (const runId of missing) {
        runFacts.set(runId, {
          blocked: blocked.has(runId),
          userMessages: userMessages.get(runId)!,
          groups: groups.get(runId) ?? new Map(),
        });
      }
    });

    /** What the deferred work view does with a row: keep it, fold it away, or make it a group's anchor. */
    const foldedRow = (row: BoundedHistoryRow): BoundedHistoryRow | null => {
      const { item } = row;
      if (item.runId === null) return row;
      const facts = runFacts.get(String(item.runId));
      if (
        facts === undefined ||
        facts.blocked ||
        (item.runStatus !== "completed" && item.attemptStatus !== "superseded") ||
        !isDeferrableWorkItem(item)
      )
        return row;
      const at = { ordinal: item.ordinal, id: item.id };
      const segment = facts.userMessages.filter((start) => !isBefore(at, start)).length;
      const group = facts.groups.get(groupKey(segment, item.attemptId ?? null));
      if (group === undefined || group.count <= THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT) return row;
      if (group.firstOrdinal !== item.ordinal) return null;
      return deferredWorkAnchor(
        row,
        {
          sourceThreadId: threadId,
          sourceItemId: TurnItemId.make(group.lastId!),
          ordinal: group.lastOrdinal,
        },
        group.count,
      );
    };

    const cursorRows = yield* sql<TimelineIndexSqlRow>`
      SELECT ${itemColumns}
      FROM orchestration_v2_projection_turn_items AS item
        ${itemJoins}
      WHERE item.thread_id = ${threadId} AND item.turn_item_id = ${decoded.si}
    `;
    const cursorRaw = cursorRows[0];
    if (cursorRaw === undefined) return null;
    const cursorItem = toItem(cursorRaw);
    if (!isVisible(cursorItem)) return null;
    // A cursor on a row the grouping folds away is left to the full read, before anything else is read.
    if (deferred && cursorItem.runId !== null) {
      yield* loadRunFacts([String(cursorItem.runId)]);
      if (foldedRow(toRow(cursorItem, UNNUMBERED)) === null) return null;
    }

    // The cursor row's position among visible rows: every row before it, less the hidden ones.
    const before = (alias: string) =>
      sql`(${sql.literal(alias)}.ordinal, ${sql.literal(alias)}.turn_item_id) < (${cursorItem.ordinal}, ${cursorItem.id})`;
    const counted = yield* sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM orchestration_v2_projection_turn_items AS item
      WHERE item.thread_id = ${threadId} AND ${before("item")}
    `;
    let hidden = 0;
    if (rolledBack.length > 0) {
      hidden += (yield* sql<{ readonly n: number }>`
        SELECT COUNT(*) AS n FROM orchestration_v2_projection_turn_items AS item INDEXED BY ${sql.literal(THREAD_RUN_INDEX)}
        WHERE item.thread_id = ${threadId} AND ${before("item")}
          AND item.run_id IN (SELECT value FROM json_each(${encodeList(rolledBack)}))
      `)[0]!.n;
    }
    if (cancelled.length > 0) {
      hidden += (yield* sql<{ readonly n: number }>`
        SELECT COUNT(*) AS n FROM orchestration_v2_projection_turn_items AS item INDEXED BY ${sql.literal(THREAD_RUN_INDEX)}
        WHERE item.thread_id = ${threadId} AND item.type = 'user_message' AND ${before("item")}
          AND item.run_id IN (SELECT value FROM json_each(${encodeList(cancelled)}))
          AND json_extract(item.payload_json, '$.inputIntent') = 'queued_turn'
      `)[0]!.n;
    }
    if (supersededRuns.length > 0) {
      const results = yield* sql<{ readonly run_id: string; readonly node_id: string | null }>`
        SELECT item.run_id, item.node_id FROM orchestration_v2_projection_turn_items AS item INDEXED BY ${sql.literal(THREAD_RUN_INDEX)}
        WHERE item.thread_id = ${threadId} AND item.type = 'run_interrupt_result'
          AND ${before("item")}
          AND item.run_id IN (SELECT value FROM json_each(${encodeList(supersededRuns)}))
      `;
      hidden += results.filter(
        (row) =>
          row.node_id !== null &&
          supersededRoots.get(row.run_id)?.has(row.node_id) === true &&
          !interruptRuns.has(row.run_id) &&
          runStatus.get(row.run_id) !== "rolled_back",
      ).length;
    }
    const cursorPosition = counted[0]!.n - hidden;
    const cursorRow = toRow(cursorItem, cursorPosition);
    const boundary = foldedRow(cursorRow) ?? cursorRow;

    const isUserTurnItem = (item: BoundedHistoryItem) => isThreadHistoryUserTurn(item);

    // Whether a visible user turn lies before the cursor, found once, newest first. When none of
    // the rows read is one, this decides whether the page limits widen.
    let userTurnBeforeCursor: boolean | undefined;
    const hasUserTurnBeforeCursor = Effect.fn("ProjectionStore.probeUserTurn")(function* () {
      if (userTurnBeforeCursor !== undefined) return userTurnBeforeCursor;
      let probeKey: Key = { ordinal: cursorItem.ordinal, id: cursorItem.id };
      for (;;) {
        const probe = yield* sql<TimelineIndexSqlRow>`
          SELECT ${plainColumns}
          FROM orchestration_v2_projection_turn_items AS item
          WHERE item.thread_id = ${threadId} AND item.type = 'user_message'
            AND (item.ordinal, item.turn_item_id) < (${probeKey.ordinal}, ${probeKey.id})
            AND json_extract(item.payload_json, '$.createdBy') = 'user'
            AND json_extract(item.payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
          ORDER BY item.ordinal DESC, item.turn_item_id DESC
          LIMIT ${USER_TURN_PROBE}
        `;
        if (probe.some((row) => isVisible(toItem(row)))) return (userTurnBeforeCursor = true);
        const last = probe.at(-1);
        if (probe.length < USER_TURN_PROBE || last === undefined)
          return (userTurnBeforeCursor = false);
        probeKey = { ordinal: last.ordinal, id: last.turn_item_id };
      }
    });

    // Rows are read newest first in growing chunks until the policy stops inside the rows read.
    // The visible rows read so far, newest first, and what the page policy gets of them. A row is
    // numbered by its distance from the cursor row, so the rows of an earlier chunk stay as built.
    const windowNewestFirst: Array<BoundedHistoryRow> = [];
    const selectableNewestFirst: Array<BoundedHistoryRow> = [];
    const notificationRunIds = new Set<string>();
    let windowHasUserTurn = false;
    let reachedStart = false;
    let rowsRead = 0;
    let chunk = FIRST_CHUNK;
    let lastKey: Key = { ordinal: cursorItem.ordinal, id: cursorItem.id };
    for (;;) {
      const rows = yield* sql<TimelineIndexSqlRow>`
        SELECT ${itemColumns}
        FROM orchestration_v2_projection_turn_items AS item
        ${itemJoins}
        WHERE item.thread_id = ${threadId}
          AND (item.ordinal, item.turn_item_id) < (${lastKey.ordinal}, ${lastKey.id})
        ORDER BY item.ordinal DESC, item.turn_item_id DESC
        LIMIT ${chunk}
      `;
      const oldest = rows.at(-1);
      if (oldest !== undefined) lastKey = { ordinal: oldest.ordinal, id: oldest.turn_item_id };
      if (rows.length < chunk) reachedStart = true;
      rowsRead += rows.length;

      const added: Array<BoundedHistoryRow> = [];
      for (const raw of rows) {
        const item = toItem(raw);
        if (!isVisible(item)) continue;
        const row = toRow(item, cursorPosition - 1 - windowNewestFirst.length);
        windowNewestFirst.push(row);
        added.push(row);
        if (isUserTurnItem(item)) windowHasUserTurn = true;
        if (item.type === "notification" && item.runId !== null)
          notificationRunIds.add(String(item.runId));
      }
      if (deferred) {
        yield* loadRunFacts(
          added.flatMap(({ item }) => (item.runId === null ? [] : [String(item.runId)])),
        );
        for (const row of added) {
          const folded = foldedRow(row);
          if (folded !== null) selectableNewestFirst.push(folded);
        }
      } else {
        selectableNewestFirst.push(...added);
      }
      chunk *= selectableNewestFirst.length * 4 < rowsRead ? FOLDED_CHUNK_GROWTH : CHUNK_GROWTH;
      if (reachedStart && (windowNewestFirst.at(-1)?.position ?? cursorPosition) !== 0) {
        // The rows read do not add up to the thread's visible rows; leave it to the full read.
        return null;
      }

      // What the paging policy reads from the rows before the window, stood in for by rows that
      // are never selected: a user turn (it widens the page limits) and the runs whose first
      // input lies before the window (a notification counts as a turn start only for a new run).
      const prefix: Array<BoundedHistoryRow> = [];
      if (!reachedStart) {
        const notificationRuns = [...notificationRunIds];
        if (
          notificationRuns.some((runId) => {
            const status = runStatus.get(runId);
            return status === "cancelled" || status === "rolled_back";
          })
        ) {
          return null;
        }
        if (notificationRuns.length > 0) {
          const started = yield* sql<{ readonly run_id: string }>`
            SELECT DISTINCT item.run_id FROM orchestration_v2_projection_turn_items AS item INDEXED BY ${sql.literal(THREAD_RUN_INDEX)}
            WHERE item.thread_id = ${threadId}
              AND item.run_id IN (SELECT value FROM json_each(${encodeList(notificationRuns)}))
              AND item.type IN ('user_message', 'notification')
              AND (item.ordinal, item.turn_item_id) < (${lastKey.ordinal}, ${lastKey.id})
          `;
          for (const row of started) {
            prefix.push(
              toRow(
                {
                  id: TurnItemId.make(`bounded-history-prefix-run:${row.run_id}`),
                  threadId,
                  runId: RunId.make(row.run_id),
                  nodeId: null,
                  parentItemId: null,
                  type: "user_message",
                  status: "completed",
                  ordinal: -1,
                  createdBy: "agent",
                },
                UNNUMBERED,
              ),
            );
          }
        }
        if (!windowHasUserTurn && (yield* hasUserTurnBeforeCursor())) {
          prefix.unshift(
            toRow(
              {
                id: TurnItemId.make("bounded-history-prefix-user-turn"),
                threadId,
                runId: null,
                nodeId: null,
                parentItemId: null,
                type: "user_message",
                status: "completed",
                ordinal: -1,
                inputIntent: "turn_start",
                createdBy: "user",
              },
              UNNUMBERED,
            ),
          );
        }
      }

      const items: Array<BoundedHistoryRow> = [
        ...prefix,
        ...selectableNewestFirst.toReversed(),
        boundary,
      ];
      const policy = olderHistoryPagePolicy({ items, cursor: input.cursor });
      const page = selectHistoryPageFromCursor({
        items,
        cursor: input.cursor,
        snapshotSequence: input.snapshotSequence,
        rowEncodedBytes: () => 0,
        policy,
      });
      const oldestSelected = page.items[0];
      const oldestIndex =
        oldestSelected === undefined
          ? -1
          : items.findIndex((row) => row.sourceItemId === oldestSelected.sourceItemId);
      if (!reachedStart && (oldestIndex < 0 || oldestIndex <= prefix.length)) continue;
      return {
        policy,
        page,
        hasUserTurns:
          page.items.length > 0 &&
          items.slice(0, items.length - 1).some((row) => isUserTurnItem(row.item)),
        readInterruptRequests: (runIds) =>
          runIds.length === 0
            ? Effect.succeed([])
            : sql<TimelineIndexSqlRow>`
                SELECT ${itemColumns}
                FROM orchestration_v2_projection_turn_items AS item
                  ${itemJoins}
                WHERE item.thread_id = ${threadId} AND item.type = 'run_interrupt_request'
                  AND item.run_id IN (SELECT value FROM json_each(${encodeList(runIds)}))
                ORDER BY item.ordinal ASC, item.turn_item_id ASC
              `.pipe(
                Effect.map((rows) =>
                  rows
                    .map(toItem)
                    .flatMap((item) => (isVisible(item) ? [toRow(item, UNNUMBERED)] : [])),
                ),
              ),
      };
    }
  },
);
