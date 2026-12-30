// An older history page of a long thread reads the rows near the page, not every item of the
// thread, and returns what the read of every item returns. The threads are composed: rows are
// inserted straight into the projection tables.
import { assert, describe, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId } from "@houston-app/contracts";
import { createOrchestrationV2TurnItemVisibility } from "@houston-app/shared/orchestrationV2Timeline";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { makeRandom } from "../../scripts/db-load/random.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { BoundedHistoryRead } from "./threadHistoryBoundedRead.ts";
import {
  checkpointItem,
  command,
  cursorAt,
  reasoning,
  reply,
  seedThread,
  stopRequest,
  stopResult,
  times,
  turn,
  user,
  wake,
  type RunSpec,
} from "./threadHistory.testkit.ts";

const storeLayer = Layer.fresh(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
);

type Store = ProjectionStore.ProjectionStoreV2["Service"];
type Page = Effect.Success<ReturnType<Store["getThreadHistoryPage"]>>;
interface ReadOptions {
  readonly throughEntryId?: string;
  readonly conversationOnly?: boolean;
  readonly workMode?: "deferred" | "work";
}

/** The read of every item of the thread, which the bounded read must equal. */
const fullRead =
  (store: Store): Store["getThreadHistoryPage"] =>
  (...args) =>
    store.getThreadHistoryPage(...args).pipe(Effect.provideService(BoundedHistoryRead, false));

/** One page, with the turn-item rows its statements returned and whether it took the bounded read. */
const readCounted = Effect.fn("readCounted")(function* (
  read: Store["getThreadHistoryPage"],
  threadId: ThreadId,
  cursor: string,
  options: ReadOptions = {},
) {
  const counts = { rows: 0, readEveryItem: false };
  // Each statement on the turn items runs once more, to count the rows it returns.
  let counting = false;
  const transformer: Statement.Transformer = (statement, constructor) =>
    Effect.gen(function* () {
      const [query, params] = statement.compile();
      // The statement of the read of every item: the thread's rows, in order, without a limit.
      if (
        /WHERE item\.thread_id = \? ORDER BY item\.ordinal ASC, item\.turn_item_id ASC$/.test(
          query.replace(/\s+/g, " ").trim(),
        )
      )
        counts.readEveryItem = true;
      if (counting || !query.includes("FROM orchestration_v2_projection_turn_items"))
        return statement;
      counting = true;
      const rows = yield* constructor.unsafe(query, params).pipe(Effect.orDie);
      counting = false;
      counts.rows += rows.length;
      return statement;
    });
  const page = yield* read(
    threadId,
    cursor,
    options.throughEntryId,
    options.conversationOnly,
    options.workMode,
  ).pipe(Effect.provideService(Statement.CurrentTransformer, transformer));
  return { page, rows: counts.rows, bounded: !counts.readEveryItem };
});

/** The bounded read and the read of every item return the same page. */
const assertSamePage = Effect.fn("assertSamePage")(function* (
  threadId: ThreadId,
  cursor: string,
  options: ReadOptions = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const bounded = yield* readCounted(store.getThreadHistoryPage, threadId, cursor, options);
  const full = yield* readCounted(fullRead(store), threadId, cursor, options);
  assert.deepEqual(bounded.page, full.page, `${cursor} ${JSON.stringify(options)}`);
  assert.isFalse(full.bounded);
  return { bounded, full };
});

const sampleCursors = (threadId: ThreadId, itemIds: ReadonlyArray<string>, count: number) => {
  const random = makeRandom(20261222);
  const picked = new Set<number>([itemIds.length - 1, 1, 2, 3]);
  while (picked.size < Math.min(count, itemIds.length))
    picked.add(random.int(0, itemIds.length - 1));
  return [...picked].map((index) => cursorAt(threadId, itemIds[index]!, index));
};

/** Rows the deferred page of the 12,000-item run may read: its window and its page, not the run. */
const rowBoundLongRun = (status: string) => (status === "completed" ? 6_500 : 2_000);

describe("older history pages of a long thread", () => {
  const fixtures: ReadonlyArray<readonly [string, ReadonlyArray<RunSpec>]> = [
    ["a plain thread", times(400, () => turn(3))],
    [
      "an agent-only stretch of 700 items",
      [
        ...times(3, () => turn(1)),
        { items: times(700, (i) => (i % 9 === 8 ? reply : command)) },
        ...times(6, () => turn(2)),
      ],
    ],
    [
      "a cap of 150 raw turns",
      [
        turn(1),
        ...times(260, (i) =>
          i % 10 === 9
            ? { items: [wake, command, reply] }
            : {
                // One turn carries a late result of the thread's first run, which is not a new turn.
                items: [
                  i % 40 === 0 ? user() : user("turn_start", "agent"),
                  ...(i === 200 ? [{ ...wake, ofRun: 1 }] : []),
                  reply,
                ],
              },
        ),
      ],
    ],
    ["a short thread, to its first item", [turn(2), turn(3), turn(1)]],
    [
      "finished work that folds into groups",
      [
        ...times(30, (i) =>
          i % 5 === 2
            ? // A steered run: two user messages split its work into two groups.
              {
                items: [
                  user(),
                  ...times(200, () => command),
                  user("queued_turn"),
                  ...times(170, () => command),
                  reply,
                ],
              }
            : i % 5 === 3
              ? // A stopped run keeps its work inline.
                { items: [user(), stopRequest, ...times(200, () => command), stopResult, reply] }
              : i % 5 === 4
                ? // Under the group limit nothing folds.
                  turn(120)
                : {
                    items: [
                      user(),
                      ...times(260, (j) => (j % 9 === 8 ? reasoning : command)),
                      reply,
                    ],
                  },
        ),
        { status: "running", items: [user(), ...times(300, () => command)] },
        ...times(5, () => turn(2)),
      ],
    ],
    [
      // Each attempt of a run folds its own work, and a running run folds a superseded attempt's.
      "finished work of superseded attempts",
      [
        ...times(3, () => turn(2)),
        {
          superseded: true,
          items: [
            user(),
            ...times(200, () => ({ ...command, firstAttempt: true as const })),
            ...times(220, () => command),
            reply,
          ],
        },
        {
          status: "running",
          superseded: true,
          items: [
            user(),
            ...times(180, () => ({ ...command, firstAttempt: true as const })),
            ...times(170, () => command),
          ],
        },
        ...times(4, () => turn(2)),
      ],
    ],
    [
      "rolled back, cancelled and superseded rows",
      [
        ...times(40, () => turn(3)),
        { status: "rolled_back", items: [user(), ...times(50, () => command), reply] },
        ...times(30, () => turn(3)),
        {
          status: "cancelled",
          items: [user("queued_turn"), user("queued_turn"), ...times(5, () => command)],
        },
        ...times(30, () => turn(2)),
        // A superseded attempt's stop result without its request is hidden; with it, shown.
        {
          superseded: true,
          items: [user(), { ...stopResult, firstAttempt: true }, command, reply],
        },
        {
          superseded: true,
          items: [user(), stopRequest, { ...stopResult, firstAttempt: true }, command, reply],
        },
        ...times(30, () => turn(3)),
      ],
    ],
    [
      // The page's raw-turn stop falls at the first chunk's start, so the page reaches into the
      // runs that started before the window and keeps their first inputs.
      "runs that started before the page",
      [
        turn(1),
        { items: [user("turn_start", "agent"), reply] },
        ...times(105, () => ({ items: [user("turn_start", "agent"), reply] })),
        ...times(43, () => ({ items: [user("turn_start", "agent")] })),
        { items: [user(), { ...wake, ofRun: 2 }] },
        { items: [reply] },
      ],
    ],
    [
      "a stop result whose request lies before the page",
      [
        turn(2),
        {
          items: [user(), stopRequest, ...times(700, () => command), stopResult, reply],
        },
        ...times(8, () => turn(4)),
      ],
    ],
  ];

  const fixtureRuns = (label: string) => fixtures.find(([name]) => name === label)![1];

  it.effect.each(fixtures)("returns what the full read returns for %s", ([label, runs]) =>
    Effect.gen(function* () {
      const { threadId, itemIds } = yield* seedThread("equal", runs);
      const cursors = sampleCursors(threadId, itemIds, 40);
      let pages = 0;
      let taken = 0;
      let deferredPages = 0;
      let deferredTaken = 0;
      let lastPage = 0;
      for (const cursor of cursors) {
        for (const options of [
          {},
          { conversationOnly: true },
          { workMode: "deferred" as const },
          { conversationOnly: true, workMode: "deferred" as const },
        ]) {
          const { bounded } = yield* assertSamePage(threadId, cursor, options);
          if (options.workMode === "deferred") {
            deferredPages += 1;
            if (bounded.bounded) deferredTaken += 1;
          } else {
            pages += 1;
            if (bounded.bounded) taken += 1;
          }
          if (options.workMode === undefined && !bounded.page.hasMoreHistory) lastPage += 1;
        }
      }
      assert.isAbove(pages, 0);
      // Only a cursor that names a hidden row, as in the rolled back fixture, takes the full read.
      assert.isAtLeast(taken, Math.floor(pages * 0.8), "most pages take the bounded read");
      // A deferred page also falls back when its cursor names a row the grouping folds away.
      assert.isAbove(deferredPages, 0);
      assert.isAbove(deferredTaken, 0, "some deferred pages take the bounded read");
      if (label === "a short thread, to its first item") assert.isAbove(lastPage, 0);
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("pages a thread back to its first item the same way under both reads", () =>
    Effect.gen(function* () {
      const { threadId, itemIds } = yield* seedThread(
        "chain",
        fixtureRuns("an agent-only stretch of 700 items"),
      );
      let cursor: string | null = cursorAt(threadId, itemIds.at(-1)!, itemIds.length - 1);
      const seen: Array<string> = [];
      for (let pages = 0; cursor !== null; pages += 1) {
        assert.isBelow(pages, 200);
        const same: Effect.Success<ReturnType<typeof assertSamePage>> = yield* assertSamePage(
          threadId,
          cursor,
        );
        const { bounded } = same;
        assert.isTrue(bounded.bounded);
        seen.unshift(...bounded.page.items.map((row) => String(row.sourceItemId)));
        cursor = bounded.page.nextCursor;
      }
      assert.deepEqual(seen, itemIds.slice(0, -1));
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("returns what the full read returns for a fork, targeted pages and work views", () =>
    Effect.gen(function* () {
      const source = yield* seedThread(
        "source",
        times(60, () => turn(3)),
      );
      const sourceRunId = RunId.make("run:source:30");
      const fork = yield* seedThread(
        "fork",
        times(20, () => turn(2)),
        { forkedFrom: { type: "run", threadId: source.threadId, runId: sourceRunId } },
      );
      for (const cursor of sampleCursors(fork.threadId, fork.itemIds, 12)) {
        const { bounded } = yield* assertSamePage(fork.threadId, cursor);
        assert.isFalse(bounded.bounded, "a fork takes the full read");
      }
      const plain = yield* seedThread(
        "targeted",
        times(80, () => turn(3)),
      );
      for (const cursor of sampleCursors(plain.threadId, plain.itemIds, 8)) {
        const through = plain.itemIds[3]!;
        const { bounded } = yield* assertSamePage(plain.threadId, cursor, {
          throughEntryId: through,
        });
        assert.isFalse(bounded.bounded, "a targeted page takes the full read");
        // A work page needs an anchor before the cursor: both reads fail or return the same page.
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const viaBounded = yield* Effect.exit(
          store.getThreadHistoryPage(plain.threadId, cursor, through, false, "work"),
        );
        const viaFull = yield* Effect.exit(
          fullRead(store)(plain.threadId, cursor, through, false, "work"),
        );
        assert.strictEqual(Exit.isFailure(viaBounded), Exit.isFailure(viaFull));
        if (Exit.isSuccess(viaBounded) && Exit.isSuccess(viaFull))
          assert.deepEqual(viaBounded.value, viaFull.value);
      }
      const missing = cursorAt(plain.threadId, "item:missing", 20);
      const { bounded } = yield* assertSamePage(plain.threadId, missing);
      assert.isFalse(bounded.bounded, "a cursor that names no visible item takes the full read");
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("reads the rows near the page and none of the payloads outside it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      // 40 turns of 130 tool rows: twenty user turns reach back 2,600 rows, the page stops at 500.
      const runs = times(60, () => turn(130));
      const { threadId, itemIds } = yield* seedThread("bounded", runs);
      const cursor = cursorAt(threadId, itemIds[itemIds.length - 300]!, itemIds.length - 300);
      const bounded = yield* readCounted(store.getThreadHistoryPage, threadId, cursor);
      const full = yield* readCounted(fullRead(store), threadId, cursor);
      assert.deepEqual(bounded.page, full.page);
      assert.isAtLeast(full.rows, itemIds.length, "the full read reads every row");
      // The page's rows, the rows read to find its boundary, and their payloads.
      assert.isAtMost(bounded.rows, 2 * bounded.page.items.length + 1_500);
      assert.isBelow(bounded.rows * 4, itemIds.length);
      assert.isTrue(bounded.bounded);
      // The page "Load earlier turns" asks for groups finished work, and reads as few rows.
      const deferred = yield* readCounted(store.getThreadHistoryPage, threadId, cursor, {
        workMode: "deferred",
      });
      const deferredFull = yield* readCounted(fullRead(store), threadId, cursor, {
        workMode: "deferred",
      });
      assert.deepEqual(deferred.page, deferredFull.page);
      assert.isTrue(deferred.bounded);
      assert.isBelow(deferred.rows * 3, itemIds.length);

      // Payloads outside the page cannot be parsed by the bounded read.
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items SET payload_json = 'not json'
        WHERE thread_id = ${threadId} AND ordinal <= ${itemIds.length - 3_000}
      `;
      const again = yield* readCounted(store.getThreadHistoryPage, threadId, cursor);
      assert.deepEqual(again.page, bounded.page);
      const againDeferred = yield* readCounted(store.getThreadHistoryPage, threadId, cursor, {
        workMode: "deferred",
      });
      assert.deepEqual(againDeferred.page, deferred.page);
      const failure = yield* Effect.exit(readCounted(fullRead(store), threadId, cursor));
      assert.isTrue(Exit.isFailure(failure), "the full read parses every payload and fails");
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("reads no more rows than the full read for a run of 12,000 items", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      for (const status of ["completed", "running"]) {
        const { threadId, itemIds } = yield* seedThread(`long-${status}`, [
          ...times(5, () => turn(2)),
          { status, items: [user(), ...times(12_000, (i) => (i % 9 === 8 ? reply : command))] },
          ...times(3, () => turn(2)),
        ]);
        const cursor = cursorAt(threadId, itemIds.at(-1)!, itemIds.length - 1);
        const bounded = yield* readCounted(store.getThreadHistoryPage, threadId, cursor, {
          workMode: "deferred",
        });
        const full = yield* readCounted(fullRead(store), threadId, cursor, {
          workMode: "deferred",
        });
        assert.deepEqual(bounded.page, full.page, status);
        assert.isTrue(bounded.bounded, status);
        assert.isAbove(full.rows, 12_000);
        // The run's size sets the cost of its grouping facts, which come back as a few rows.
        assert.isAtMost(bounded.rows, rowBoundLongRun(status), status);
        assert.isAtMost(bounded.rows, full.rows, status);
      }
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("returns what the full read returns for every kind of hidden row", () =>
    Effect.gen(function* () {
      // A run of each status, with and without a superseded attempt and a stop request, holding
      // every item the visibility rules read: a cancelled run's queued input, a stop result of
      // a superseded attempt, anything of a rolled-back run. A new hidden kind that only the
      // shared visibility function knows then changes a position here and fails this test.
      const runs: Array<RunSpec> = [];
      for (let round = 0; round < 4; round += 1) {
        for (const status of [
          "completed",
          "running",
          "failed",
          "interrupted",
          "cancelled",
          "rolled_back",
        ]) {
          for (const superseded of [false, true]) {
            for (const withRequest of [false, true]) {
              runs.push({
                status,
                ...(superseded ? { superseded: true as const } : {}),
                items: [
                  user(),
                  user("queued_turn"),
                  user("steer"),
                  command,
                  ...(withRequest ? [stopRequest] : []),
                  { ...stopResult, firstAttempt: true },
                  // A notification in a cancelled or rolled-back run takes the full read.
                  ...(status === "cancelled" || status === "rolled_back" ? [] : [wake]),
                  reasoning,
                  stopResult,
                  reply,
                ],
              });
            }
          }
        }
      }
      const { threadId, itemIds } = yield* seedThread("hidden-kinds", runs);
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        readonly turn_item_id: string;
        readonly run_id: string;
        readonly node_id: string;
        readonly type: string;
        readonly intent: string | null;
      }>`SELECT turn_item_id, run_id, node_id, type, json_extract(payload_json, '$.inputIntent') AS intent
        FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId} ORDER BY ordinal`;
      const runRows = yield* sql<{ readonly run_id: string; readonly status: string }>`
        SELECT run_id, status FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`;
      const attemptRows = yield* sql<{
        readonly run_id: string;
        readonly root_node_id: string;
        readonly status: string;
      }>`SELECT run_id, root_node_id, status FROM orchestration_v2_projection_run_attempts
        WHERE thread_id = ${threadId}`;
      const isVisible = createOrchestrationV2TurnItemVisibility({
        runs: runRows.map((run) => ({ id: RunId.make(run.run_id), status: run.status as never })),
        attempts: attemptRows.map((attempt) => ({
          runId: RunId.make(attempt.run_id),
          rootNodeId: NodeId.make(attempt.root_node_id),
          status: attempt.status as never,
        })),
        items: rows
          .filter((row) => row.type === "run_interrupt_request")
          .map((row) => ({
            type: "run_interrupt_request" as const,
            runId: RunId.make(row.run_id),
            nodeId: NodeId.make(row.node_id),
          })),
      });
      const visible = rows.filter((row) =>
        isVisible({
          type: row.type as never,
          runId: RunId.make(row.run_id),
          nodeId: NodeId.make(row.node_id),
          ...(row.intent === null ? {} : { inputIntent: row.intent as never }),
        }),
      );
      assert.isBelow(visible.length, itemIds.length, "the fixture hides rows");
      assert.isAbove(visible.length, itemIds.length / 2);

      // Paged to its first item, the bounded read returns the rows the shared function shows.
      let cursor: string | null = cursorAt(
        threadId,
        visible.at(-1)!.turn_item_id,
        visible.length - 1,
      );
      const seen: Array<string> = [];
      for (let pages = 0; cursor !== null; pages += 1) {
        assert.isBelow(pages, 200);
        const same: Effect.Success<ReturnType<typeof assertSamePage>> = yield* assertSamePage(
          threadId,
          cursor,
        );
        seen.unshift(...same.bounded.page.items.map((row) => String(row.sourceItemId)));
        cursor = same.bounded.page.nextCursor;
      }
      assert.deepEqual(
        seen,
        visible.slice(0, -1).map((row) => row.turn_item_id),
      );

      // Pages from the middle of the thread agree with the full read, deferred or not.
      let taken = 0;
      let pages = 0;
      for (const sampled of sampleCursors(
        threadId,
        visible.map((row) => row.turn_item_id),
        60,
      )) {
        for (const options of [{}, { workMode: "deferred" as const }]) {
          const { bounded } = yield* assertSamePage(threadId, sampled, options);
          pages += 1;
          if (bounded.bounded) taken += 1;
        }
      }
      assert.isAtLeast(taken, Math.floor(pages * 0.8));
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("keeps the page boundary and the visible position when hidden rows lie before it", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const { threadId, itemIds } = yield* seedThread(
        "hidden",
        fixtureRuns("rolled back, cancelled and superseded rows"),
      );
      const cursor = cursorAt(threadId, itemIds.at(-1)!, 0);
      const page = yield* store.getThreadHistoryPage(threadId, cursor);
      const full = yield* fullRead(store)(threadId, cursor);
      assert.deepEqual(page, full);
      assert.isNotNull(page.nextCursor);
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("ends one click with a user turn added or all history loaded over 300 agent rows", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const runs = [turn(2), turn(2), { items: times(300, () => command) }, turn(2)];
      const { threadId, itemIds } = yield* seedThread("click", runs);
      // What `threads.loadEarlier` does for one click: more pages while a page has no user turn.
      const click = Effect.fn("click")(function* (
        read: Store["getThreadHistoryPage"],
        start: string,
      ) {
        let cursor: string | null = start;
        const added: Array<Page> = [];
        while (cursor !== null) {
          const page: Page = yield* read(threadId, cursor);
          added.push(page);
          const hasUserTurn = page.items.some(
            (row) =>
              row.item.type === "user_message" &&
              row.item.createdBy === "user" &&
              (row.item.inputIntent === "turn_start" || row.item.inputIntent === "queued_turn"),
          );
          if (!page.hasMoreHistory || hasUserTurn) break;
          cursor = page.nextCursor;
        }
        return added;
      });
      const start = cursorAt(threadId, itemIds[itemIds.length - 3]!, itemIds.length - 3);
      const boundedPages = yield* click(store.getThreadHistoryPage, start);
      const fullPages = yield* click(fullRead(store), start);
      assert.deepEqual(boundedPages, fullPages);
      const last = boundedPages.at(-1)!;
      assert.isTrue(
        !last.hasMoreHistory || last.items.some((row) => row.item.type === "user_message"),
        "the click ends with a user turn or all history loaded",
      );
    }).pipe(Effect.provide(storeLayer)),
  );

  it.effect(
    "carries older turn checkpoints and changed-files summaries identically on both reads",
    () =>
      Effect.gen(function* () {
        const standaloneId = "checkpoint:checkpoints:standalone";
        const standaloneScope = "scope:checkpoints:standalone";
        const standaloneFiles = [
          { path: "src/standalone.ts", kind: "added", additions: 14, deletions: 0 },
        ];
        // 35 turns with run-linked checkpoints and changed-files summaries, one turn with >150
        // commands that folds in deferred mode, and one standalone checkpoint item with runId=null.
        const runs: Array<RunSpec> = times(35, (index) => {
          const files = [
            {
              path: `src/turn-${index + 1}.ts`,
              kind: "modified",
              additions: index + 1,
              deletions: index % 4,
            },
          ];
          if (index === 10) {
            return {
              checkpoint: { files },
              items: [
                user(),
                ...times(180, () => command),
                checkpointItem(standaloneId, standaloneScope, standaloneFiles),
                reply,
              ],
            };
          }
          return {
            checkpoint: { files },
            items: [user(), command, reply],
          };
        });
        const { threadId, itemIds } = yield* seedThread("checkpoints", runs, {}, [
          {
            id: standaloneId,
            scopeId: standaloneScope,
            ordinalWithinScope: 1,
            runId: null,
            files: standaloneFiles,
          },
        ]);

        // Walk the whole thread back in both plain and deferred modes: every page matches full read
        // field for field (including `checkpoints` and their changed-files arrays) and recovers all
        // older checkpoints plus assistant message links for the changed-files card.
        for (const options of [{}, { workMode: "deferred" as const }] as const) {
          let cursor: string | null = cursorAt(threadId, itemIds.at(-1)!, itemIds.length - 1);
          const seenCheckpoints = new Map<string, number>();
          const assistantRuns = new Set<string>();
          let pages = 0;
          while (cursor !== null) {
            pages += 1;
            assert.isBelow(pages, 40);
            const same: Effect.Success<ReturnType<typeof assertSamePage>> = yield* assertSamePage(
              threadId,
              cursor,
              options,
            );
            const { bounded, full } = same;
            assert.isTrue(bounded.bounded, `${JSON.stringify(options)} page ${pages}`);
            assert.deepEqual(bounded.page.checkpoints, full.page.checkpoints);
            assert.isNotEmpty(bounded.page.checkpoints ?? []);
            for (const checkpoint of bounded.page.checkpoints ?? []) {
              seenCheckpoints.set(String(checkpoint.id), checkpoint.files.length);
            }
            for (const row of bounded.page.items) {
              if (row.item.type === "assistant_message" && row.item.runId !== null) {
                assert.isNotEmpty(row.item.messageId);
                assistantRuns.add(String(row.item.runId));
              }
            }
            cursor = bounded.page.nextCursor;
          }
          assert.isAbove(pages, 1, "requires multiple older pages");
          assert.strictEqual(seenCheckpoints.get("checkpoint:run:checkpoints:1"), 1);
          assert.strictEqual(seenCheckpoints.get(standaloneId), 1);
          assert.isTrue(assistantRuns.has("run:checkpoints:1"));
          assert.isTrue(assistantRuns.has("run:checkpoints:11"));
        }

        // Conversation-only mode also returns identical checkpoints on both reads, including across
        // the folded run and its standalone checkpoint item.
        const cursorBeforeRun11End = itemIds.at(-30)!;
        const conv = yield* assertSamePage(
          threadId,
          cursorAt(threadId, cursorBeforeRun11End, itemIds.length - 30),
          { conversationOnly: true, workMode: "deferred" },
        );
        assert.isTrue(conv.bounded.bounded);
        assert.isNotEmpty(conv.bounded.page.checkpoints ?? []);
        assert.include(
          (conv.bounded.page.checkpoints ?? []).map((checkpoint) => String(checkpoint.id)),
          standaloneId,
        );
      }).pipe(Effect.provide(storeLayer)),
  );

  it.effect("leaves the thread timeline page as it was", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const { threadId, itemIds } = yield* seedThread(
        "timeline",
        fixtureRuns("rolled back, cancelled and superseded rows"),
      );
      // The visible rows in order, from the history pages of the full read.
      const visible: Array<string> = [];
      let cursor: string | null = cursorAt(threadId, itemIds.at(-1)!, itemIds.length - 1);
      while (cursor !== null) {
        const page: Page = yield* fullRead(store)(threadId, cursor);
        visible.unshift(...page.items.map((row) => String(row.sourceItemId)));
        cursor = page.nextCursor;
      }
      visible.push(String(itemIds.at(-1)));
      const everything = yield* store.getTimelinePage(threadId, {
        limit: 100_000,
        view: "activity",
      });
      assert.deepEqual(
        everything.items.map((row) => String(row.sourceItemId)),
        visible,
      );
      assert.isFalse(everything.hasMore);
      const first = yield* store.getTimelinePage(threadId, { limit: 50, view: "activity" });
      assert.deepEqual(
        first.items.map((row) => String(row.sourceItemId)),
        visible.slice(0, 50),
      );
      assert.isTrue(first.hasMore);
      assert.isBelow(visible.length, itemIds.length, "hidden rows are not in the timeline");
    }).pipe(Effect.provide(storeLayer)),
  );
});
