// The attention list over real projection tables: what it lists and leaves out, oldest first, the
// size cap, snooze and dismiss, and that the user's decisions survive a restart and are swept.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2DomainEvent } from "@houston-app/contracts";
import {
  HOUSTON_ATTENTION_LIMITS,
  type HoustonAttentionError,
  type HoustonAttentionItem,
} from "@houston-app/contracts/houston/attention";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as HoustonAttention from "./attention.ts";
import { insertRequest, insertRun, insertThread, resolveRequest } from "./attention.testkit.ts";

const layerWith = <E>(
  persistence: Layer.Layer<SqlClient.SqlClient, E>,
  events: Stream.Stream<OrchestrationV2DomainEvent, never> = Stream.never,
) =>
  HoustonAttention.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        persistence,
        Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: events }),
      ),
    ),
  );

const layerMemory = layerWith(Layer.fresh(SqlitePersistence.layerMemory));

const keysOf = (items: ReadonlyArray<HoustonAttentionItem>) => items.map((item) => item.key);

const snapshot = Effect.flatMap(HoustonAttention.HoustonAttention, (service) => service.snapshot);

const failure = <A>(effect: Effect.Effect<A, HoustonAttentionError>) => Effect.flip(effect);

// The tests run on a fixed clock, so "now" and every snooze time are exact.
const NOW_MS = Date.UTC(2026, 5, 1);
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const IN_ONE_HOUR = iso(NOW_MS + 60 * 60 * 1000);

const test = <E>(name: string, body: () => Effect.Effect<void, E, Scope.Scope>) =>
  it.effect(name, () => TestClock.setTime(NOW_MS).pipe(Effect.andThen(body())));

describe("the attention list", () => {
  test("lists questions, approvals and failures oldest first", () =>
    Effect.gen(function* () {
      yield* insertThread("thread:a", { title: "Alpha" });
      yield* insertThread("thread:b", { title: "Beta" });
      yield* insertThread("thread:c", { title: "Gamma" });
      yield* insertRequest({
        id: "request:late",
        threadId: "thread:a",
        kind: "user_input",
        minute: 30,
        question: "Which database?",
      });
      yield* insertRequest({
        id: "request:early",
        threadId: "thread:b",
        kind: "command",
        minute: 5,
      });
      yield* insertRun("run:c1", "thread:c", 1, "failed", 20);

      const result = yield* snapshot;
      assert.deepEqual(keysOf(result.items), [
        "approval:request:early",
        "failure:thread:c:run:c1",
        "question:request:late",
      ]);
      assert.equal(result.total, 3);
      assert.equal(result.truncated, false);
      assert.deepInclude(result.items[0], {
        kind: "approval",
        requestKind: "command",
        threadTitle: "Beta",
      });
      assert.deepInclude(result.items[2], { kind: "question", text: "Which database?" });
    }).pipe(Effect.provide(layerMemory)));

  test("marks a sub-agent's question with its root thread and whether the coordinator runs", () =>
    Effect.gen(function* () {
      yield* insertThread("root:running");
      yield* insertRun("run:r1", "root:running", 1, "running", null);
      yield* insertThread("child:one", {
        relationship: "subagent",
        parent: "root:running",
        root: "root:running",
      });
      yield* insertThread("root:idle");
      yield* insertRun("run:r2", "root:idle", 1, "completed", 3);
      yield* insertThread("child:two", {
        relationship: "subagent",
        parent: "root:idle",
        root: "root:idle",
      });
      yield* insertRequest({ id: "q1", threadId: "child:one", kind: "user_input", minute: 1 });
      yield* insertRequest({ id: "q2", threadId: "child:two", kind: "user_input", minute: 2 });
      yield* insertRequest({ id: "q3", threadId: "root:idle", kind: "user_input", minute: 3 });

      const { items } = yield* snapshot;
      assert.deepEqual(
        items.map((item) => [item.key, item.subagent]),
        [
          ["question:q1", { rootThreadId: "root:running", coordinatorRunning: true }],
          ["question:q2", { rootThreadId: "root:idle", coordinatorRunning: false }],
          ["question:q3", null],
        ],
      );
    }).pipe(Effect.provide(layerMemory)));

  test("leaves out side, settled, archived, deleted and finished work", () =>
    Effect.gen(function* () {
      yield* insertThread("kept");
      yield* insertRequest({
        id: "kept-question",
        threadId: "kept",
        kind: "user_input",
        minute: 1,
      });

      const excluded: ReadonlyArray<readonly [string, Parameters<typeof insertThread>[1]]> = [
        ["side-chat", { sideChat: true }],
        ["aside", { side: true }],
        ["workflow-step", { workflowStep: true }],
        ["settled", { settled: true }],
        ["archived", { archived: true }],
        ["deleted", { deleted: true }],
      ];
      for (const [id, thread] of excluded) {
        yield* insertThread(id, thread);
        yield* insertRequest({ id: `question-${id}`, threadId: id, kind: "user_input", minute: 2 });
        yield* insertRun(`run-${id}`, id, 1, "failed", 2);
      }

      // A sub-agent of a settled root is abandoned work.
      yield* insertThread("settled-root", { settled: true });
      yield* insertThread("orphan-child", {
        relationship: "subagent",
        parent: "settled-root",
        root: "settled-root",
      });
      yield* insertRequest({
        id: "orphan-question",
        threadId: "orphan-child",
        kind: "user_input",
        minute: 3,
      });

      // A request that was answered, a request kind that is not a decision, a sub-agent's failure,
      // a failure that a later run replaced, and a failure that resumes by itself after a limit.
      yield* insertRequest({
        id: "answered",
        threadId: "kept",
        kind: "user_input",
        minute: 4,
        status: "resolved",
      });
      yield* insertRequest({
        id: "tool-call",
        threadId: "kept",
        kind: "dynamic_tool_call",
        minute: 4,
      });
      yield* insertThread("child-failed", {
        relationship: "subagent",
        parent: "kept",
        root: "kept",
      });
      yield* insertRun("run-child-failed", "child-failed", 1, "failed", 5);
      yield* insertThread("recovered");
      yield* insertRun("run-recovered-1", "recovered", 1, "failed", 5);
      yield* insertRun("run-recovered-2", "recovered", 2, "completed", 6);
      yield* insertThread("limited", { autoResume: true });
      yield* insertRun("run-limited", "limited", 1, "failed", 5);
      yield* insertThread("still-running");
      yield* insertRun("run-still-1", "still-running", 1, "failed", 5);
      yield* insertRun("run-still-2", "still-running", 2, "running", null);

      assert.deepEqual(keysOf((yield* snapshot).items), ["question:kept-question"]);
    }).pipe(Effect.provide(layerMemory)));

  test("keeps the newest items and says how many were cut when the list passes its limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const total = HOUSTON_ATTENTION_LIMITS.items + 5;
      yield* insertThread("busy");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id,
          node_id, provider_turn_id, kind, status, created_at, resolved_at, payload_json)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${total})
        SELECT 'request:' || printf('%04d', i), 'busy', 'node:' || i, NULL, 'user_input', 'pending',
          strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' minutes'), NULL, '{}'
        FROM n
      `;
      const result = yield* snapshot;
      assert.equal(result.items.length, HOUSTON_ATTENTION_LIMITS.items);
      assert.equal(result.total, total);
      assert.equal(result.limit, HOUSTON_ATTENTION_LIMITS.items);
      assert.isTrue(result.truncated);
      assert.equal(result.items[0]?.key, "question:request:0001");
    }).pipe(Effect.provide(layerMemory)));

  test("cuts a long question to the text limit", () =>
    Effect.gen(function* () {
      yield* insertThread("wordy");
      yield* insertRequest({
        id: "long",
        threadId: "wordy",
        kind: "user_input",
        minute: 1,
        question: "x".repeat(HOUSTON_ATTENTION_LIMITS.questionTextChars + 100),
      });
      const [item] = (yield* snapshot).items;
      assert.equal(
        item?.kind === "question" ? item.text?.length : -1,
        HOUSTON_ATTENTION_LIMITS.questionTextChars,
      );
    }).pipe(Effect.provide(layerMemory)));
});

describe("snooze and dismiss", () => {
  const withService = <A, E>(
    body: (
      service: HoustonAttention.HoustonAttention["Service"],
    ) => Effect.Effect<A, E, SqlClient.SqlClient>,
  ) => Effect.flatMap(HoustonAttention.HoustonAttention, body).pipe(Effect.provide(layerMemory));

  test("hides a snoozed item until its time and refuses an unknown item or a bad time", () =>
    withService((service) =>
      Effect.gen(function* () {
        yield* insertThread("t");
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });

        const unknown = yield* failure(
          service.snooze({ key: "question:nope", until: IN_ONE_HOUR }),
        );
        assert.equal(unknown.kind, "not_found");
        assert.include(unknown.message, "question:nope");

        const past = yield* failure(
          service.snooze({ key: "question:q", until: "2020-01-01T00:00:00.000Z" }),
        );
        assert.equal(past.kind, "invalid_snooze");
        assert.include(past.message, "2020-01-01T00:00:00.000Z");
        assert.include(past.message, `${HOUSTON_ATTENTION_LIMITS.snoozeDays} days`);

        const far = yield* failure(
          service.snooze({ key: "question:q", until: "2999-01-01T00:00:00.000Z" }),
        );
        assert.equal(far.kind, "invalid_snooze");

        yield* service.snooze({ key: "question:q", until: IN_ONE_HOUR });
        assert.deepEqual((yield* service.snapshot).items, []);
      }),
    ));

  test("brings a snooze back when it ends and removes its row", () =>
    withService((service) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertThread("t");
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        yield* sql`
          INSERT INTO houston_attention_state
            (item_key, kind, subject_id, state, snoozed_until, updated_at)
          VALUES ('question:q', 'question', 'q', 'snoozed', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')
        `;
        assert.deepEqual(keysOf((yield* service.snapshot).items), ["question:q"]);
        assert.deepEqual(yield* sql`SELECT item_key FROM houston_attention_state`, []);
      }),
    ));

  test("dismisses a failure, and a new failure of the thread is a new item", () =>
    withService((service) =>
      Effect.gen(function* () {
        yield* insertThread("t");
        yield* insertRun("run:1", "t", 1, "failed", 5);
        yield* service.dismiss({ key: "failure:t:run:1" });
        assert.deepEqual((yield* service.snapshot).items, []);

        yield* insertRun("run:2", "t", 2, "failed", 9);
        assert.deepEqual(keysOf((yield* service.snapshot).items), ["failure:t:run:2"]);
      }),
    ));

  test("refuses to dismiss a question or an approval and says what to do instead", () =>
    withService((service) =>
      Effect.gen(function* () {
        yield* insertThread("t");
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        yield* insertRequest({ id: "a", threadId: "t", kind: "command", minute: 2 });
        for (const key of ["question:q", "approval:a"]) {
          const refused = yield* failure(service.dismiss({ key }));
          assert.equal(refused.kind, "not_dismissable");
          assert.include(refused.message, key);
          assert.match(refused.message, /answer it, skip it or snooze it/);
        }
        assert.deepEqual(keysOf((yield* service.snapshot).items), ["question:q", "approval:a"]);
      }),
    ));

  test("sweeps the row of an item that no longer exists", () =>
    withService((service) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertThread("t");
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        yield* service.snooze({ key: "question:q", until: IN_ONE_HOUR });
        yield* sql`
          INSERT INTO houston_attention_state
            (item_key, kind, subject_id, state, snoozed_until, updated_at)
          VALUES ('failure:gone:run:9', 'failure', 'run:9', 'dismissed', NULL, '2026-01-01T00:00:00.000Z')
        `;
        assert.equal((yield* sql`SELECT item_key FROM houston_attention_state`).length, 2);

        yield* service.snapshot;
        assert.equal((yield* sql`SELECT item_key FROM houston_attention_state`).length, 1);

        yield* resolveRequest("q");
        yield* service.snapshot;
        assert.deepEqual(yield* sql`SELECT item_key FROM houston_attention_state`, []);
      }),
    ));

  test("keeps a decision while its thread is only hidden, and sweeps it once superseded", () =>
    withService((service) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertThread("t");
        yield* insertRun("run:1", "t", 1, "failed", 5);
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        yield* service.dismiss({ key: "failure:t:run:1" });
        yield* service.snooze({ key: "question:q", until: IN_ONE_HOUR });

        yield* sql`UPDATE houston_thread_shell SET archived = 1 WHERE thread_id = 't'`;
        assert.deepEqual((yield* service.snapshot).items, []);
        assert.equal((yield* sql`SELECT item_key FROM houston_attention_state`).length, 2);

        yield* sql`UPDATE houston_thread_shell SET archived = 0 WHERE thread_id = 't'`;
        assert.deepEqual((yield* service.snapshot).items, []);

        yield* insertRun("run:2", "t", 2, "completed", 9);
        yield* resolveRequest("q");
        yield* service.snapshot;
        assert.deepEqual(yield* sql`SELECT item_key FROM houston_attention_state`, []);
      }),
    ));

  test("keeps snooze and dismiss across a restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "houston-attention-" });
      const open = layerWith(
        Layer.fresh(SqlitePersistence.layerFromPath(path.join(dir, "state.sqlite"))).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      );

      yield* Effect.gen(function* () {
        const service = yield* HoustonAttention.HoustonAttention;
        yield* insertThread("t");
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        yield* insertRun("run:1", "t", 1, "failed", 5);
        yield* insertThread("u");
        yield* insertRequest({ id: "visible", threadId: "u", kind: "user_input", minute: 2 });
        yield* service.snooze({ key: "question:q", until: IN_ONE_HOUR });
        yield* service.dismiss({ key: "failure:t:run:1" });
        assert.deepEqual(keysOf((yield* service.snapshot).items), ["question:visible"]);
      }).pipe(Effect.provide(open));

      yield* Effect.gen(function* () {
        assert.deepEqual(keysOf((yield* snapshot).items), ["question:visible"]);
      }).pipe(Effect.provide(open));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))));
});

describe("the attention stream", () => {
  test("sends the list, then a new one when an item is snoozed", () =>
    Effect.gen(function* () {
      const service = yield* HoustonAttention.HoustonAttention;
      yield* insertThread("t");
      yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });

      const seen: Array<ReadonlyArray<string>> = [];
      const first = yield* Deferred.make<void>();
      const collector = yield* service.subscribe.pipe(
        Stream.take(2),
        Stream.runForEach((value) =>
          Effect.suspend(() => {
            seen.push(keysOf(value.items));
            return seen.length === 1 ? Deferred.succeed(first, undefined) : Effect.void;
          }),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(first);
      yield* service.snooze({ key: "question:q", until: IN_ONE_HOUR });
      // A burst of changes is read once, after the debounce.
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(collector);

      assert.deepEqual(seen, [["question:q"], []]);
    }).pipe(Effect.provide(layerMemory)));

  test("sends a new list when a request event arrives and ignores an unrelated event", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const layer = layerWith(Layer.fresh(SqlitePersistence.layerMemory), Stream.fromQueue(events));
      yield* Effect.gen(function* () {
        const service = yield* HoustonAttention.HoustonAttention;
        yield* insertThread("t");
        const seen: Array<number> = [];
        const first = yield* Deferred.make<void>();
        const collector = yield* service.subscribe.pipe(
          Stream.take(2),
          Stream.runForEach((value) =>
            Effect.suspend(() => {
              seen.push(value.total);
              return seen.length === 1 ? Deferred.succeed(first, undefined) : Effect.void;
            }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(first);

        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        yield* Queue.offer(events, { type: "message.updated" } as OrchestrationV2DomainEvent);
        yield* TestClock.adjust("1 second");
        assert.deepEqual(seen, [0]);

        yield* Queue.offer(events, {
          type: "runtime-request.updated",
        } as OrchestrationV2DomainEvent);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(collector);
        assert.deepEqual(seen, [0, 1]);
      }).pipe(Effect.provide(layer));
    }));

  test("brings a snoozed item back on a live subscription when the snooze ends", () =>
    Effect.gen(function* () {
      const service = yield* HoustonAttention.HoustonAttention;
      yield* insertThread("t");
      yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });

      const seen: Array<ReadonlyArray<string>> = [];
      const first = yield* Deferred.make<void>();
      const collector = yield* service.subscribe.pipe(
        Stream.take(3),
        Stream.runForEach((value) =>
          Effect.suspend(() => {
            seen.push(keysOf(value.items));
            return seen.length === 1 ? Deferred.succeed(first, undefined) : Effect.void;
          }),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(first);
      yield* service.snooze({ key: "question:q", until: IN_ONE_HOUR });
      yield* TestClock.adjust("1 second");
      yield* TestClock.adjust("61 minutes");
      yield* Fiber.join(collector);

      assert.deepEqual(seen, [["question:q"], [], ["question:q"]]);
    }).pipe(Effect.provide(layerMemory)));

  test("keeps the subscription after a failed refresh, and sends a renamed thread's title", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const layer = layerWith(Layer.fresh(SqlitePersistence.layerMemory), Stream.fromQueue(events));
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* HoustonAttention.HoustonAttention;
        yield* insertThread("t", { title: "Before" });
        yield* insertRequest({ id: "q", threadId: "t", kind: "user_input", minute: 1 });
        const titles: Array<string> = [];
        const first = yield* Deferred.make<void>();
        const collector = yield* service.subscribe.pipe(
          Stream.take(2),
          Stream.runForEach((value) =>
            Effect.suspend(() => {
              titles.push(value.items[0]?.threadTitle ?? "");
              return titles.length === 1 ? Deferred.succeed(first, undefined) : Effect.void;
            }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(first);

        yield* sql`ALTER TABLE houston_attention_state RENAME TO houston_attention_state_away`;
        yield* Queue.offer(events, { type: "run.updated" } as OrchestrationV2DomainEvent);
        yield* TestClock.adjust("1 second");
        yield* sql`ALTER TABLE houston_attention_state_away RENAME TO houston_attention_state`;

        yield* sql`
          UPDATE orchestration_v2_projection_threads SET title = 'After' WHERE thread_id = 't'
        `;
        yield* Queue.offer(events, {
          type: "thread.metadata-updated",
        } as OrchestrationV2DomainEvent);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(collector);
        assert.deepEqual(titles, ["Before", "After"]);
      }).pipe(Effect.provide(layer));
    }));
});
