// Item reads filtered by status or type name their partial index. SQLite plans without statistics,
// so it otherwise prefers the covering timeline index, which reads every item of the thread.
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  type OrchestrationV2TurnItem,
  ProviderSessionId,
  ProviderTurnId,
  RuntimeRequestId,
  TurnItemId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../orchestration-v2/threadHistoryPaging.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { replayedTurnEvents } from "./shellReads.testkit.ts";
import {
  command,
  cursorAt,
  reply,
  seedThread,
  stopResult,
  times,
  turn,
  user,
  wake,
} from "./threadHistory.testkit.ts";

const TIMELINE_INDEX = "houston_turn_items_timeline_idx";
const CONVERSATION_INDEX = "houston_turn_items_conversation_idx";
const KEPT_NODES_INDEX = "houston_nodes_kept_idx";
const ACTIVE_ITEMS_INDEX = "orchestration_v2_projection_turn_items_active_ordinal_idx";
const MESSAGE_ORDINAL_INDEX = "houston_turn_items_message_ordinal_idx";

const layer = Layer.fresh(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
);

/** Runs `read`, then returns the plan lines of each statement it ran that mentions `marker`. */
const plansOf = <A, E, R>(marker: string, read: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const record: Statement.Transformer = (statement) => {
      const compiled = statement.compile();
      if (compiled[0].includes(marker)) statements.push(compiled);
      return Effect.succeed(statement);
    };
    yield* read.pipe(Effect.provideService(Statement.CurrentTransformer, record));
    assert.isNotEmpty(statements, `a statement mentions ${marker}`);
    const plans: Array<ReadonlyArray<string>> = [];
    for (const [query, params] of statements) {
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${query}`,
        params,
      );
      plans.push(plan.map((row) => row.detail.trim()));
    }
    return plans;
  });

/** Runs `read`, then returns the compiled SQL of each statement it ran that mentions `marker`. */
const statementsOf = <A, E, R>(marker: string, read: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const statements: Array<string> = [];
    const record: Statement.Transformer = (statement) => {
      const [query] = statement.compile();
      if (query.includes(marker)) statements.push(query);
      return Effect.succeed(statement);
    };
    yield* read.pipe(Effect.provideService(Statement.CurrentTransformer, record));
    assert.isNotEmpty(statements, `a statement mentions ${marker}`);
    return statements;
  });

/** Each plan searches `alias` `count` times, each through an index that `index` matches. */
const assertSearches = (
  plans: ReadonlyArray<ReadonlyArray<string>>,
  alias: string,
  index: RegExp,
  count: number,
) => {
  for (const plan of plans) {
    const searches = plan.filter((detail) => detail.startsWith(`SEARCH ${alias} `));
    assert.lengthOf(searches, count, plan.join(" | "));
    for (const detail of searches) assert.match(detail, index, plan.join(" | "));
    for (const detail of plan) assert.notInclude(detail, TIMELINE_INDEX);
  }
};

const replayedThread = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const events = yield* replayedTurnEvents;
  for (const event of events) yield* store.apply(event);
  const threadId = events.find((event) => event.type === "thread.created")?.threadId;
  assert.isDefined(threadId);
  return threadId;
});

describe("item reads filtered by status or type use their partial index", () => {
  it.effect("the active shell index looks for pending items in the shell pending index", () =>
    Effect.gen(function* () {
      yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const plans = yield* plansOf("AS may_be_live", store.listActiveShellIndex());
      assertSearches(
        plans,
        "item",
        / INDEX orchestration_v2_projection_turn_items_shell_pending_idx /,
        1,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("pending native user inputs read only the thread's conversation items", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const nodeId = NodeId.make("node:pending-input");
      const providerTurnId = ProviderTurnId.make("provider-turn:pending-input");
      const occurredAt = yield* DateTime.now;
      // Without a pending request the read stops before it reaches the turn items.
      yield* store.apply({
        id: EventId.make("event:pending-input"),
        type: "runtime-request.updated",
        threadId,
        nodeId,
        occurredAt,
        payload: {
          id: RuntimeRequestId.make("request:pending-input"),
          nodeId,
          providerTurnId,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("session:pending-input"),
          },
          createdAt: occurredAt,
          resolvedAt: null,
        },
      });
      yield* store.apply({
        id: EventId.make("event:pending-input:item"),
        type: "turn-item.updated",
        threadId,
        nodeId,
        occurredAt,
        payload: {
          id: TurnItemId.make("item:pending-input"),
          threadId,
          runId: null,
          nodeId,
          providerThreadId: null,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1_000_000,
          status: "running",
          title: null,
          startedAt: occurredAt,
          completedAt: null,
          updatedAt: occurredAt,
          type: "user_input_request",
          requestId: RuntimeRequestId.make("request:pending-input"),
          questions: [],
        },
      });
      const read = store.getPendingNativeUserInputs(threadId, providerTurnId);
      assert.lengthOf((yield* read).turnItems, 1);
      const plans = yield* plansOf("type = 'user_input_request'", read);
      assert.deepEqual(plans, [
        [
          `SEARCH orchestration_v2_projection_turn_items USING INDEX ${CONVERSATION_INDEX} (thread_id=?)`,
        ],
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("runtime recovery reads only active items", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const plans = yield* plansOf("AS section", store.getRuntimeRecoveryProjection(threadId));
      // runs, nodes (2), subagents, provider threads (2) and turn items, which reads in ordinal order.
      assertSearches(
        plans,
        "item",
        / INDEX orchestration_v2_projection_turn_items_active_(run|ordinal)_idx /,
        7,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("shell rows and settlement candidates look up failed compactions by run", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const index =
        / INDEX orchestration_v2_projection_turn_items_thread_run_idx \(thread_id=\? AND run_id=\?\)/;
      assertSearches(
        yield* plansOf("AS activity_run_status", store.getThreadShell(threadId)),
        "compaction",
        index,
        3,
      );
      assertSearches(
        yield* plansOf("AS latest_user_message_at", store.getSettlementCandidates()),
        "compaction",
        index,
        1,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("the command read seeks the conversation items and the kept nodes", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const command: ProjectionStore.ProjectionRecordFilter = {
        turnItemTypes: ["user_message", "error"],
        messageRoles: ["user"],
        omitSettledLeafNodes: true,
        omitSettledSubagents: true,
      };
      const itemPlans = yield* plansOf(
        "FROM orchestration_v2_projection_turn_items",
        store.getThreadRecords(threadId, ["turnItems"], command),
      );
      const itemDetails = itemPlans.flat();
      assert.isTrue(
        itemDetails.some((detail) => detail.includes(CONVERSATION_INDEX)),
        itemDetails.join(" | "),
      );
      const nodePlans = yield* plansOf(
        "FROM orchestration_v2_projection_nodes AS node",
        store.getThreadRecords(threadId, ["nodes"], command),
      );
      const nodeDetails = nodePlans.flat();
      assert.isTrue(
        nodeDetails.some((detail) => detail.includes(`${KEPT_NODES_INDEX} (thread_id=?)`)),
        nodeDetails.join(" | "),
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("the message-ordinal read seeks the message index in both query forms", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      // No message filter groups every message item of the thread; a role filter looks the
      // loaded messages up by id. Both must reach the index rather than walk the thread.
      for (const filter of [undefined, { messageRoles: ["user" as const] }]) {
        const plans = yield* plansOf(
          "MIN(ordinal)",
          store.getThreadRecords(threadId, ["messages"], filter),
        );
        assertSearches(
          plans,
          "orchestration_v2_projection_turn_items",
          new RegExp(
            ` INDEX ${MESSAGE_ORDINAL_INDEX} \\(thread_id=\\?${filter === undefined ? "" : " AND <expr>=\\?"}\\)`,
          ),
          1,
        );
        // The index is ordered by message id, so grouping needs no temporary sort.
        for (const plan of plans) assert.notInclude(plan.join(" | "), "TEMP B-TREE");
      }
    }).pipe(Effect.provide(layer)),
  );
  it.effect("a live-status item read seeks the active items, for the whole set or a subset", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const read = (statuses: ReadonlyArray<OrchestrationV2TurnItem["status"]>) =>
        plansOf(
          "FROM orchestration_v2_projection_turn_items",
          store.getThreadRecords(threadId, ["turnItems"], { turnItemStatuses: statuses }),
        );
      for (const statuses of [["pending", "running", "waiting"], ["running"]] as const) {
        assertSearches(
          yield* read(statuses),
          "orchestration_v2_projection_turn_items",
          new RegExp(` INDEX ${ACTIVE_ITEMS_INDEX} `),
          1,
        );
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a status outside the active set still returns its own rows", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const all = (yield* store.getThreadRecords(threadId, ["turnItems"])).turnItems;
      assert.isAbove(all.length, 0);
      const target = all[0]!;
      yield* store.apply({
        id: EventId.make("event:status-filter:failed"),
        type: "turn-item.updated",
        threadId,
        ...(target.runId === null ? {} : { runId: target.runId }),
        ...(target.nodeId === null ? {} : { nodeId: target.nodeId }),
        occurredAt: target.updatedAt,
        payload: { ...target, status: "failed" },
      });
      const idsWhere = (status: OrchestrationV2TurnItem["status"]) =>
        Effect.map(
          store.getThreadRecords(threadId, ["turnItems"], { turnItemStatuses: [status] }),
          (records) => records.turnItems.map((item) => item.id),
        );
      assert.deepEqual(yield* idsWhere("failed"), [target.id]);
      assert.deepEqual(
        yield* idsWhere("running"),
        all.filter((item) => item.status === "running").map((item) => item.id),
      );
      // A mix of a live and another status keeps both: the live-status literal must not apply.
      const updated = (yield* store.getThreadRecords(threadId, ["turnItems"])).turnItems;
      const mixed = yield* store.getThreadRecords(threadId, ["turnItems"], {
        turnItemStatuses: ["running", "failed"],
      });
      assert.include(
        mixed.turnItems.map((item) => item.id),
        target.id,
      );
      assert.deepEqual(
        mixed.turnItems.map((item) => item.id),
        updated
          .filter((item) => item.status === "running" || item.status === "failed")
          .map((item) => item.id),
      );
    }).pipe(Effect.provide(layer)),
  );
});

describe("the bounded history read names indexes that exist and that its plans use", () => {
  it.effect("every statement with an index hint plans through the indexes it names", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      // Hidden rows before the page, a notification inside it and work that folds, so that every
      // statement of the bounded read runs: the counts of hidden rows, the notification's
      // stand-in lookup and the grouping facts of the deferred work view.
      const { threadId, itemIds } = yield* seedThread("plans", [
        ...times(4, () => turn(2)),
        { status: "rolled_back", items: [user(), command, reply] },
        { status: "cancelled", items: [user("queued_turn"), command] },
        {
          superseded: true,
          items: [user(), { ...stopResult, firstAttempt: true }, command, reply],
        },
        { items: [user(), ...times(200, () => command), reply] },
        { items: [wake, reply] },
        ...times(30, () => turn(2)),
      ]);
      const cursor = cursorAt(threadId, itemIds.at(-1)!, itemIds.length - 1);
      const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      const record: Statement.Transformer = (statement) => {
        const compiled = statement.compile();
        if (compiled[0].includes("INDEXED BY")) statements.push(compiled);
        return Effect.succeed(statement);
      };
      yield* store
        .getThreadHistoryPage(threadId, cursor, undefined, false, "deferred")
        .pipe(Effect.provideService(Statement.CurrentTransformer, record));
      const hinted = new Set<string>();
      for (const [query, params] of statements) {
        // A hint at an index that does not exist fails here, as it does for a history page.
        const plan = (yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${query}`,
          params,
        )).map((row) => row.detail.trim());
        for (const [, index] of query.matchAll(/INDEXED BY (\w+)/g)) {
          hinted.add(index!);
          assert.isTrue(
            plan.some((detail) => detail.includes(` INDEX ${index} `)),
            `${index}: ${plan.join(" | ")}`,
          );
        }
      }
      // The statements that look runs up, count hidden rows and read the run's work.
      assert.deepEqual(
        [...hinted].sort(),
        [
          TIMELINE_INDEX,
          "orchestration_v2_projection_turn_items_run_ordinal_idx",
          "orchestration_v2_projection_turn_items_thread_run_idx",
        ].sort(),
      );
      assert.isAtLeast(statements.length, 7);
    }).pipe(Effect.provide(layer)),
  );
});

describe("the thread window seeks its retained rows", () => {
  const OPEN = {
    rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
    userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
    deferWork: true,
  } as const;
  const detailsOf = (plans: ReadonlyArray<ReadonlyArray<string>>) => plans.flat().join(" | ");

  it.effect("the tail reads conversation rows from their partial index and live rows by run", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const plans = yield* plansOf("visible_tail", store.getThreadSnapshotWindow(threadId, OPEN));
      const details = detailsOf(plans);
      const itemSearches = plans
        .flat()
        .filter((detail) => /^SEARCH item USING (COVERING )?INDEX /u.test(detail));
      assert.lengthOf(itemSearches, 2, details);
      // The literal type predicate is what lets the partial conversation index match.
      assert.match(
        itemSearches[0]!,
        new RegExp(
          `INDEX ${CONVERSATION_INDEX} \\(thread_id=\\? AND ordinal>\\? AND ordinal<\\?\\)`,
        ),
      );
      assert.match(
        itemSearches[1]!,
        /INDEX orchestration_v2_projection_turn_items_run_ordinal_idx \(run_id=\? AND ordinal>\?/,
      );
      // Neither branch walks the thread through the covering timeline index.
      assert.notInclude(details, `SEARCH item USING COVERING INDEX ${TIMELINE_INDEX}`);
      // Both seeks of the live-run branch bind the thread: the run and the item.
      for (const query of yield* statementsOf(
        "visible_tail",
        store.getThreadSnapshotWindow(threadId, OPEN),
      )) {
        assert.include(query, "live_run.thread_id = ?");
        assert.include(query, "+item.thread_id = ?");
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("the long-turn detection counts conversation rows through the conversation index", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const details = detailsOf(
        yield* plansOf("FROM long_turn", store.getThreadSnapshotWindow(threadId, OPEN)),
      );
      assert.include(
        details,
        `SEARCH item USING INDEX ${CONVERSATION_INDEX} (thread_id=? AND ordinal>? AND ordinal<?)`,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "a stale todo list does not take the live-node seed or the plans read off their index",
    () =>
      Effect.gen(function* () {
        const threadId = yield* replayedThread;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const nodes = detailsOf(
          yield* plansOf("WITH RECURSIVE retained", store.getThreadSnapshotWindow(threadId, OPEN)),
        );
        assert.include(
          nodes,
          "SEARCH live USING INDEX orchestration_v2_projection_nodes_live_idx (thread_id=?)",
        );
        const plans = detailsOf(
          yield* plansOf(
            "payload_json FROM orchestration_v2_projection_plans AS plan",
            store.getThreadSnapshotWindow(threadId, OPEN),
          ),
        );
        assert.include(
          plans,
          "SEARCH plan USING INDEX orchestration_v2_projection_plans_thread_idx (thread_id=?)",
        );
      }).pipe(Effect.provide(layer)),
  );

  it.effect("messages are looked up by key and by run, never filtered thread-wide", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const plans = yield* plansOf(
        "orchestration_v2_projection_messages AS message",
        store.getThreadSnapshotWindow(threadId, OPEN),
      );
      const details = detailsOf(plans);
      assert.include(
        details,
        "SEARCH message USING INDEX sqlite_autoindex_orchestration_v2_projection_messages_1 (message_id=?)",
      );
      assert.include(
        details,
        "SEARCH message USING INDEX orchestration_v2_projection_messages_run_idx (run_id=?)",
      );
      assert.notInclude(details, `SCAN message`);
    }).pipe(Effect.provide(layer)),
  );
});

describe("message reads order by the first ordinal of their items", () => {
  it.effect("a user-only read returns the user messages in the mixed read's order", () =>
    Effect.gen(function* () {
      const threadId = yield* replayedThread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      // Move the first assistant item before every user item: with the item order reversed
      // against createdAt, only the first ordinal can decide the message order.
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET ordinal = (SELECT MIN(ordinal) - 1 FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND type = 'user_message')
        WHERE turn_item_id = (
          SELECT turn_item_id FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND type = 'assistant_message'
          ORDER BY ordinal LIMIT 1
        )
      `;
      const mixed = (yield* store.getThreadRecords(threadId, ["messages"])).messages;
      const user = (yield* store.getThreadRecords(threadId, ["messages"], {
        messageRoles: ["user"],
      })).messages;
      assert.isAbove(user.length, 1);
      assert.equal(mixed[0]?.role, "assistant");
      assert.deepEqual(
        user.map((message) => message.id),
        mixed.filter((message) => message.role === "user").map((message) => message.id),
      );
    }).pipe(Effect.provide(layer)),
  );
});
