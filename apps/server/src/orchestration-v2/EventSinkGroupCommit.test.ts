// Group commit: writes queued while a batch commits share one transaction, fan-out
// happens only after that commit, and a crash after fan-out loses nothing.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RawEventId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
} from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scheduler from "effect/Scheduler";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerDatabase = SqlitePersistence.layerMemory;
const layerStores = Layer.mergeAll(
  layerDatabase,
  EventStore.layer.pipe(Layer.provideMerge(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provideMerge(layerDatabase)),
);
const layerTest = EventSink.layer.pipe(Layer.provideMerge(layerStores));

const providerInstanceId = ProviderInstanceId.make("claudeAgent");
const driver = ProviderDriverKind.make("claudeAgent");

const assistantItem = (
  now: DateTime.Utc,
  threadId: ThreadId,
  itemId: TurnItemId,
  text: string,
): OrchestrationV2TurnItem => ({
  id: itemId,
  type: "assistant_message",
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "running",
  title: null,
  messageId: MessageId.make(`message:${itemId}`),
  text,
  streaming: true,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});

const delta = (
  now: DateTime.Utc,
  threadId: ThreadId,
  itemId: TurnItemId,
  label: string,
  index: number,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${threadId}:${label}:${index}`),
  type: "turn-item.updated",
  threadId,
  driver,
  providerInstanceId,
  rawEventId: RawEventId.make(`raw:${threadId}:${label}:${index}`),
  occurredAt: now,
  payload: assistantItem(now, threadId, itemId, `${label} ${index}`),
});

const toolEvent = (
  now: DateTime.Utc,
  threadId: ThreadId,
  itemId: TurnItemId,
  index: number,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${threadId}:tool:${index}`),
  type: "turn-item.updated",
  threadId,
  driver,
  providerInstanceId,
  rawEventId: RawEventId.make(`raw:${threadId}:tool:${index}`),
  occurredAt: now,
  payload: {
    id: itemId,
    type: "command_execution",
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: "run tests",
    input: "vp test run",
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } satisfies OrchestrationV2TurnItem,
});

const collect = (
  sink: EventSink.EventSinkV2Shape,
  count: number,
): Effect.Effect<Array<OrchestrationV2StoredEvent>, EventSink.EventSinkV2Error> =>
  sink.stream({}).pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.map((chunk) => Array.from(chunk) as Array<OrchestrationV2StoredEvent>),
  );

// A writer's path to Queue.offer is synchronous effects ending at its deferred await,
// so scheduler turns alone run it there; no clock wait is needed to let it enqueue.
const letForkedWritersRun = Effect.gen(function* () {
  for (let attempt = 0; attempt < 10; attempt++) yield* Effect.yieldNow;
});

// Hold the first transaction on a latch so later writes queue behind its batch.
const blockingSql = (
  sql: SqlClient.SqlClient,
  entered: Deferred.Deferred<void>,
  latch: Deferred.Deferred<void>,
): SqlClient.SqlClient => {
  let firstTransaction = true;
  const blockingWithTransaction: typeof sql.withTransaction = (effect) => {
    if (!firstTransaction) return sql.withTransaction(effect);
    firstTransaction = false;
    return Effect.gen(function* () {
      yield* Deferred.succeed(entered, undefined);
      yield* Deferred.await(latch);
      return yield* sql.withTransaction(effect);
    });
  };
  const proxy = new Proxy(sql, {
    get: (target, key, receiver) =>
      key === "withTransaction" ? blockingWithTransaction : Reflect.get(target, key, receiver),
  });
  return proxy as SqlClient.SqlClient;
};

const isEventSinkWriteError = Schema.is(EventSink.EventSinkWriteError);

const sinkLayerWithSql = (
  sql: SqlClient.SqlClient,
  events: EventStore.EventStoreV2Shape,
  projections: ProjectionStore.ProjectionStoreV2Shape,
) =>
  Layer.fresh(EventSink.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(SqlClient.SqlClient, sql),
        Layer.succeed(EventStore.EventStoreV2, events),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
      ),
    ),
  );

describe("EventSink group commit", () => {
  it.effect("delta, delta, tool event, delta stays in that order", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:order");
      const itemId = TurnItemId.make("turn-item:order");
      yield* sink.write({ events: [delta(now, threadId, itemId, "d", 1)] });
      yield* sink.write({ events: [delta(now, threadId, itemId, "d", 2)] });
      yield* sink.write({
        events: [toolEvent(now, threadId, TurnItemId.make("turn-item:tool"), 3)],
      });
      yield* sink.write({ events: [delta(now, threadId, itemId, "d", 4)] });

      const persisted = yield* collect(sink, 4);
      assert.deepStrictEqual(
        persisted.map((stored) => stored.event.id),
        [
          EventId.make(`event:${threadId}:d:1`),
          EventId.make(`event:${threadId}:d:2`),
          EventId.make(`event:${threadId}:tool:3`),
          EventId.make(`event:${threadId}:d:4`),
        ],
      );
      const item = yield* projections.getTurnItem({ threadId, itemId });
      assert(item?.type === "assistant_message");
      assert.strictEqual(item.text, "d 4");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("a rolled-back write does not leave a cached position ordinal behind", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:rollback");
      const itemId = TurnItemId.make("turn-item:rollback");
      const good = delta(now, threadId, itemId, "good", 1);
      const poison = {
        ...good,
        payload: { ...good.payload, status: "bogus" },
      } as unknown as OrchestrationV2DomainEvent;

      const failed = yield* Effect.exit(sink.write({ events: [poison] }));
      assert(Exit.isFailure(failed));

      const [stored] = yield* sink.write({ events: [good] });
      const rows = yield* sql<{ readonly ordinal: number }>`
        SELECT ordinal
        FROM orchestration_v2_turn_item_positions
        WHERE thread_id = ${threadId} AND turn_item_id = ${itemId}
      `;
      assert.lengthOf(rows, 1);
      assert(stored?.event.type === "turn-item.updated");
      if (stored) assert.strictEqual(stored.event.payload.ordinal, rows[0]!.ordinal);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("a write inside a caller's transaction joins it instead of queueing", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:nested");
      const itemId = TurnItemId.make("turn-item:nested");

      // The legacy importer wraps sink writes in its own transaction; the write must run
      // as a savepoint on this fiber, not queue behind the lock this transaction holds.
      yield* sql.withTransaction(sink.write({ events: [delta(now, threadId, itemId, "n", 1)] }));
      assert.lengthOf(yield* collect(sink, 1), 1);

      const rolledBack = yield* Effect.exit(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sink.write({ events: [delta(now, threadId, itemId, "n", 2)] });
            return yield* Effect.die("roll the outer transaction back");
          }),
        ),
      );
      assert(Exit.isFailure(rolledBack));
      const persisted = yield* collect(sink, 1);
      assert.deepStrictEqual(
        persisted.map((stored) => stored.event.id),
        [EventId.make(`event:${threadId}:n:1`)],
      );
      assert.strictEqual(yield* sink.latestSequence(), persisted[0]!.sequence);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("concurrent writers share transactions instead of one commit per write", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      let txCount = 0;
      const countingWithTransaction: typeof sql.withTransaction = (effect) =>
        Effect.sync(() => {
          txCount += 1;
        }).pipe(Effect.andThen(sql.withTransaction(effect)));
      const countingSql = new Proxy(sql, {
        get: (target, key, receiver) =>
          key === "withTransaction" ? countingWithTransaction : Reflect.get(target, key, receiver),
      });
      const sinkLayer = Layer.fresh(EventSink.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(SqlClient.SqlClient, countingSql),
            Layer.succeed(EventStore.EventStoreV2, events),
            Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
          ),
        ),
      );
      const writers = Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        yield* Effect.forEach(
          [0, 1, 2, 3],
          (lane) =>
            Effect.gen(function* () {
              const threadId = ThreadId.make(`thread:group:${lane}`);
              const itemId = TurnItemId.make(`turn-item:group:${lane}`);
              for (let index = 0; index < 15; index++) {
                yield* sink.write({ events: [delta(now, threadId, itemId, "g", index)] });
              }
            }),
          { concurrency: "unbounded" },
        );
        const persisted = yield* collect(sink, 60);
        assert.lengthOf(persisted, 60);
      });
      yield* writers.pipe(Effect.provide(sinkLayer));
      assert(txCount < 60, `expected grouped transactions, saw ${txCount} for 60 writes`);
    }).pipe(Effect.provide(layerStores)),
  );

  it.effect("interleaved deltas survive a crash after fan-out", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectory({ prefix: "s2-group-commit-" });
        const makeSinkLayer = () => {
          const databaseLayer = SqlitePersistence.layerFromPath(`${dir}/s2.sqlite`).pipe(
            Layer.provide(NodeServices.layer),
          );
          const storesLayer = Layer.mergeAll(
            databaseLayer,
            EventStore.layer.pipe(Layer.provideMerge(databaseLayer)),
            ProjectionStore.layer.pipe(Layer.provideMerge(databaseLayer)),
          );
          return Layer.fresh(EventSink.layer).pipe(Layer.provideMerge(storesLayer));
        };

        const perThread = 25;
        const wrote = Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const subscriber = yield* sink
            .stream({})
            .pipe(Stream.take(perThread * 2), Stream.runCollect, Effect.forkChild);
          yield* Effect.forEach(
            ["a", "b"],
            (lane) =>
              Effect.gen(function* () {
                const threadId = ThreadId.make(`thread:crash:${lane}`);
                const itemId = TurnItemId.make(`turn-item:crash:${lane}`);
                for (let index = 0; index < perThread; index++) {
                  yield* sink.write({ events: [delta(now, threadId, itemId, lane, index)] });
                }
              }),
            { concurrency: "unbounded" },
          );
          const fannedOut: Array<OrchestrationV2StoredEvent> = Array.from(
            yield* Fiber.join(subscriber),
          );
          assert.lengthOf(fannedOut, perThread * 2);
          return fannedOut.map((stored) => stored.event.id);
        });

        // First lifetime: fan-out happens only for committed batches.
        const fannedOutIds = yield* Effect.scoped(wrote.pipe(Effect.provide(makeSinkLayer())));

        // Crash point: the first layer (and its worker) is gone; reopen the same file.
        const persistedIds = yield* Effect.scoped(
          Effect.gen(function* () {
            const sink = yield* EventSink.EventSinkV2;
            const persisted = yield* collect(sink, perThread * 2);
            return persisted.map((stored) => stored.event.id);
          }).pipe(Effect.provide(makeSinkLayer())),
        );
        assert.deepStrictEqual(persistedIds, fannedOutIds);

        for (const lane of ["a", "b"]) {
          const threadEvents = persistedIds.filter((id) =>
            String(id).startsWith(`event:thread:crash:${lane}:`),
          );
          assert.deepStrictEqual(
            threadEvents,
            Array.from({ length: perThread }, (_, index) =>
              EventId.make(`event:thread:crash:${lane}:${lane}:${index}`),
            ),
          );
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("a write offered after the commit worker exits fails fast instead of hanging", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sinkScope = yield* Scope.make();
      const sinkContext = yield* Layer.buildWithScope(
        sinkLayerWithSql(sql, events, projections),
        sinkScope,
      );
      const sink = Context.get(sinkContext, EventSink.EventSinkV2);

      // Shutdown has closed the sink scope; a caller that still holds the service
      // (and is not itself interrupted) issues one more write.
      yield* Scope.close(sinkScope, Exit.void);
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:late-write");
      const itemId = TurnItemId.make("turn-item:late-write");
      const late = yield* sink
        .write({ events: [delta(now, threadId, itemId, "late", 1)] })
        .pipe(Effect.forkChild);
      // Await the fiber itself (the milestone), bounded so a hang fails instead of
      // stalling the suite: the timeout is the guard, not the wait.
      const awaited = yield* TestClock.withLive(
        Fiber.await(late).pipe(Effect.timeout("5 seconds"), Effect.exit),
      );
      assert(
        Exit.isSuccess(awaited),
        "a write offered after the commit worker exited hangs instead of failing",
      );
      const exit = awaited.value;
      assert(Exit.isFailure(exit), `the late write must fail, got ${String(exit)}`);
      const error = Cause.squash(exit.cause);
      assert(isEventSinkWriteError(error), `expected EventSinkWriteError, got ${String(error)}`);
      assert(
        String(error.cause).includes("shut down"),
        `the error must name the shutdown cause, got ${String(error.cause)}`,
      );
      yield* Fiber.interrupt(late).pipe(Effect.ignore);

      // The queue stays shut down: a further write fails the same way, promptly.
      const second = yield* Effect.exit(
        sink.write({ events: [delta(now, threadId, itemId, "late", 2)] }),
      );
      assert(Exit.isFailure(second), "a second late write must fail instead of hanging");
      const secondError = Cause.squash(second.cause);
      assert(isEventSinkWriteError(secondError));
      assert(String(secondError.cause).includes("shut down"));
    }).pipe(Effect.provide(layerStores)),
  );

  it.effect("writes queued behind an in-flight batch commit when the sink scope closes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const entered = yield* Deferred.make<void>();
      const latch = yield* Deferred.make<void>();
      const sinkScope = yield* Scope.make();
      const sinkContext = yield* Layer.buildWithScope(
        sinkLayerWithSql(blockingSql(sql, entered, latch), events, projections),
        sinkScope,
      );
      const sink = Context.get(sinkContext, EventSink.EventSinkV2);

      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:scope-close");
      const itemId = TurnItemId.make("turn-item:scope-close");
      const writer0 = yield* sink
        .write({ events: [delta(now, threadId, itemId, "w", 0)] })
        .pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      const writerScope = yield* Scope.make();
      const queued = yield* Effect.forEach(
        [1, 2, 3, 4],
        (index) =>
          sink
            .write({ events: [delta(now, threadId, itemId, "w", index)] })
            .pipe(Effect.forkIn(writerScope)),
        { concurrency: "unbounded" },
      );
      yield* letForkedWritersRun;

      const closing = yield* Scope.close(sinkScope, Exit.void).pipe(Effect.forkChild);
      yield* Deferred.succeed(latch, undefined);
      yield* Fiber.join(closing);

      assert(Exit.isSuccess(yield* Fiber.await(writer0)), "writer 0 must commit");
      for (const [index, fiber] of queued.entries()) {
        const exit = fiber.pollUnsafe();
        assert(exit !== undefined, `queued writer ${index + 1} is stranded after scope close`);
        assert(
          Exit.isSuccess(exit),
          `queued writer ${index + 1} must commit, not fail: ${String(exit)}`,
        );
      }
      yield* Effect.forEach(queued, (fiber) => Fiber.interrupt(fiber).pipe(Effect.ignore));
      yield* Scope.close(writerScope, Exit.void);

      // The worker that drained the queue has exited and shut the queue down: a further
      // write through the same sink fails fast instead of hanging.
      const late = yield* Effect.exit(
        sink.write({ events: [delta(now, threadId, itemId, "w", 5)] }),
      );
      assert(Exit.isFailure(late), "a write after the drained worker exited must fail, not hang");
      const lateError = Cause.squash(late.cause);
      assert(isEventSinkWriteError(lateError));
      assert(String(lateError.cause).includes("shut down"));
    }).pipe(Effect.provide(layerStores)),
  );

  it.effect("a rolled-back caller transaction leaves no stale cached ordinal", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:nested-rollback");
      const itemId = TurnItemId.make("turn-item:nested-rollback");

      const rolledBack = yield* Effect.exit(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sink.write({ events: [delta(now, threadId, itemId, "n", 1)] });
            return yield* Effect.die("roll the outer transaction back");
          }),
        ),
      );
      assert(Exit.isFailure(rolledBack));

      // Same item, written outside the transaction that rolled back. If the rolled-back
      // allocation were still cached, this write would persist ordinal N with no row.
      const [stored] = yield* sink.write({ events: [delta(now, threadId, itemId, "n", 2)] });
      const rows = yield* sql<{ readonly ordinal: number }>`
        SELECT ordinal FROM orchestration_v2_turn_item_positions
        WHERE thread_id = ${threadId} AND turn_item_id = ${itemId}
      `;
      assert(stored?.event.type === "turn-item.updated");
      assert.lengthOf(rows, 1, "the position row must exist after the outer rollback");
      if (rows[0] && stored?.event.type === "turn-item.updated") {
        assert.strictEqual(stored.event.payload.ordinal, rows[0].ordinal);
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("a multi-item group failure retries per item without loss or reorder", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const entered = yield* Deferred.make<void>();
      const latch = yield* Deferred.make<void>();
      const sinkLayer = sinkLayerWithSql(blockingSql(sql, entered, latch), events, projections);

      const writers = Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadA = ThreadId.make("thread:group-fail-a");
        const itemA = TurnItemId.make("turn-item:group-fail-a");
        const threadB = ThreadId.make("thread:group-fail-b");
        const itemB = TurnItemId.make("turn-item:group-fail-b");
        const good0 = delta(now, threadA, itemA, "g", 1);
        const poison = {
          ...good0,
          id: EventId.make(`event:${threadA}:poison`),
          payload: { ...good0.payload, status: "bogus" },
        } as unknown as OrchestrationV2DomainEvent;
        const good2 = delta(now, threadB, itemB, "g", 2);

        const subscriber = yield* sink
          .stream({})
          .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
        const good0Fiber = yield* sink.write({ events: [good0] }).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const poisonFiber = yield* sink.write({ events: [poison] }).pipe(Effect.forkChild);
        const good2Fiber = yield* sink.write({ events: [good2] }).pipe(Effect.forkChild);
        yield* letForkedWritersRun;
        yield* Deferred.succeed(latch, undefined);

        const good0Exit = yield* Fiber.await(good0Fiber);
        const poisonExit = yield* Fiber.await(poisonFiber);
        const good2Exit = yield* Fiber.await(good2Fiber);
        assert(Exit.isSuccess(good0Exit), "the first good write must survive the group failure");
        assert(Exit.isFailure(poisonExit), "the poison write must fail");
        assert(Exit.isSuccess(good2Exit), "the second good write must survive the group failure");
        assert(
          isEventSinkWriteError(Cause.squash(poisonExit.cause)),
          `the poison write must fail typed, got ${String(poisonExit)}`,
        );

        const published = Array.from(yield* Fiber.join(subscriber));
        assert.deepStrictEqual(
          published.map((stored) => stored.event.id),
          [good0.id, good2.id],
          "fan-out must keep the good writes in order, with the poison dropped",
        );
        assert(
          published[0]!.sequence < published[1]!.sequence,
          "persisted sequences must stay in publish order",
        );

        // Cache consistency: the rolled-back group allocated itemA's ordinal; the fallback
        // retry re-inserted the row, and a follow-up delta must match it, not a stale cache.
        const [stored] = yield* sink.write({ events: [delta(now, threadA, itemA, "g", 3)] });
        const rowsA = yield* sql<{ readonly ordinal: number }>`
          SELECT ordinal FROM orchestration_v2_turn_item_positions
          WHERE thread_id = ${threadA} AND turn_item_id = ${itemA}
        `;
        const rowsB = yield* sql<{ readonly ordinal: number }>`
          SELECT ordinal FROM orchestration_v2_turn_item_positions
          WHERE thread_id = ${threadB} AND turn_item_id = ${itemB}
        `;
        assert.lengthOf(rowsA, 1, "itemA's position row must exist after the fallback commit");
        assert.lengthOf(rowsB, 1, "itemB's position row must exist after the fallback commit");
        assert(stored?.event.type === "turn-item.updated");
        if (stored?.event.type === "turn-item.updated") {
          assert.strictEqual(stored.event.payload.ordinal, rowsA[0]!.ordinal);
        }
      });
      yield* writers.pipe(Effect.provide(sinkLayer));
    }).pipe(Effect.provide(layerStores)),
  );

  it.effect("followers behind an inline leader batch together and publish after it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      let txCount = 0;
      const transactionFiberIds: Array<number> = [];
      const countingWithTransaction: typeof sql.withTransaction = (effect) =>
        Effect.gen(function* () {
          const fiberId = yield* Effect.fiberId;
          yield* Effect.sync(() => {
            txCount += 1;
            transactionFiberIds.push(fiberId);
          });
          return yield* sql.withTransaction(effect);
        });
      const countingSql = new Proxy(sql, {
        get: (target, key, receiver) =>
          key === "withTransaction" ? countingWithTransaction : Reflect.get(target, key, receiver),
      });
      const entered = yield* Deferred.make<void>();
      const latch = yield* Deferred.make<void>();
      const sinkLayer = sinkLayerWithSql(
        blockingSql(countingSql as SqlClient.SqlClient, entered, latch),
        events,
        projections,
      );

      const writers = Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:inline-leader");
        const itemId = TurnItemId.make("turn-item:inline-leader");
        const subscriber = yield* sink
          .stream({})
          .pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
        // The first writer is the inline leader; its transaction is latched before it begins.
        const leader = yield* sink
          .write({ events: [delta(now, threadId, itemId, "d", 1)] })
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const follower1 = yield* sink
          .write({ events: [delta(now, threadId, itemId, "d", 2)] })
          .pipe(Effect.forkChild);
        const follower2 = yield* sink
          .write({ events: [delta(now, threadId, itemId, "d", 3)] })
          .pipe(Effect.forkChild);
        yield* letForkedWritersRun;
        assert(
          follower1.pollUnsafe() === undefined && follower2.pollUnsafe() === undefined,
          "followers must wait behind the latched leader, not commit around it",
        );
        yield* Deferred.succeed(latch, undefined);

        for (const [name, fiber] of [
          ["leader", leader],
          ["follower 1", follower1],
          ["follower 2", follower2],
        ] as const) {
          assert(Exit.isSuccess(yield* Fiber.await(fiber)), `${name} must commit`);
        }
        const published = Array.from(yield* Fiber.join(subscriber));
        assert.deepStrictEqual(
          published.map((stored) => stored.event.id),
          [1, 2, 3].map((index) => EventId.make(`event:${threadId}:d:${index}`)),
          "fan-out must keep the leader ahead of its batched followers",
        );
        // The property the inline path changes: without it the leader's transaction
        // runs on the commit worker's fiber, as the followers' batch does.
        assert.strictEqual(
          transactionFiberIds[0],
          leader.id,
          "the leader's transaction must run on the leader's own fiber, not the worker's",
        );
        assert.notStrictEqual(
          transactionFiberIds[1],
          leader.id,
          "the followers' batch transaction must run on the worker fiber, not the leader's",
        );
      });
      yield* writers.pipe(Effect.provide(sinkLayer));
      assert.strictEqual(
        txCount,
        2,
        "the leader commits alone; both followers share one batch transaction",
      );
    }).pipe(Effect.provide(layerStores)),
  );

  it.effect(
    "a writer arriving as the inline slot frees cannot overtake the worker's taken batch",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* EventStore.EventStoreV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        let txCount = 0;
        const countingWithTransaction: typeof sql.withTransaction = (effect) =>
          Effect.sync(() => {
            txCount += 1;
          }).pipe(Effect.andThen(sql.withTransaction(effect)));
        const countingSql = new Proxy(sql, {
          get: (target, key, receiver) =>
            key === "withTransaction"
              ? countingWithTransaction
              : Reflect.get(target, key, receiver),
        });
        const entered = yield* Deferred.make<void>();
        const latch = yield* Deferred.make<void>();
        const sinkScope = yield* Scope.make();
        // One-shot scheduler yield for the worker (highest fiber id seen at build;
        // writers forked later use the default scheduler): at its second op after
        // the slot await it yields before the claim sync, opening the window.
        const scheduler = new Scheduler.MixedScheduler();
        const delegateShouldYield = scheduler.shouldYield.bind(scheduler);
        const seenFiberIds = new Set<number>();
        let slotWindowArmed = false;
        let slotWindowYieldSpent = false;
        scheduler.shouldYield = (fiber) => {
          seenFiberIds.add(fiber.id);
          if (
            slotWindowArmed &&
            !slotWindowYieldSpent &&
            fiber.id === Math.max(...seenFiberIds) &&
            fiber.currentOpCount >= 2
          ) {
            slotWindowYieldSpent = true;
            return true;
          }
          return delegateShouldYield(fiber);
        };
        const sinkContext = yield* Layer.buildWithScope(
          sinkLayerWithSql(
            blockingSql(countingSql as SqlClient.SqlClient, entered, latch),
            events,
            projections,
          ),
          sinkScope,
        ).pipe(Effect.provideService(Scheduler.Scheduler, scheduler));
        const sink = Context.get(sinkContext, EventSink.EventSinkV2);

        const writers = Effect.gen(function* () {
          const now = yield* DateTime.now;
          const threadId = ThreadId.make("thread:inline-overtake");
          const itemId = TurnItemId.make("turn-item:inline-overtake");
          const subscriber = yield* sink
            .stream({})
            .pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
          // Both writes run back to back on this fiber: the second claim is attempted
          // while the woken worker is parked at its scheduler yield, through sync steps.
          const leaderAndLateWriter = yield* Effect.gen(function* () {
            yield* sink.write({ events: [delta(now, threadId, itemId, "d", 1)] });
            yield* sink.write({ events: [delta(now, threadId, itemId, "d", 3)] });
          }).pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const taken = yield* sink
            .write({ events: [delta(now, threadId, itemId, "d", 2)] })
            .pipe(Effect.forkChild);
          // Scheduler turns run the taken write to its offer and the worker to its
          // slot wait; both then park on unlatchable-to-them deferreds.
          yield* letForkedWritersRun;
          assert(
            taken.pollUnsafe() === undefined,
            "the taken write must wait behind the latched leader, not commit around it",
          );
          slotWindowArmed = true;
          yield* Deferred.succeed(latch, undefined);

          assert(
            Exit.isSuccess(yield* Fiber.await(leaderAndLateWriter)),
            "the leader and the late writer must commit",
          );
          assert(Exit.isSuccess(yield* Fiber.await(taken)), "the taken write must commit");
          const published = Array.from(yield* Fiber.join(subscriber));
          assert.deepStrictEqual(
            published.map((stored) => stored.event.id),
            [1, 2, 3].map((index) => EventId.make(`event:${threadId}:d:${index}`)),
            "fan-out must keep the taken write ahead of a writer arriving as the slot frees",
          );
        });
        yield* writers.pipe(Effect.ensuring(Scope.close(sinkScope, Exit.void)));
        assert.strictEqual(
          txCount,
          2,
          "the taken write and the late writer must share the worker's batch transaction",
        );
      }).pipe(Effect.provide(layerStores)),
  );

  it.effect(
    "a write stranded in pendingCommits when the commit worker dies fails typed instead of hanging",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* EventStore.EventStoreV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const entered = yield* Deferred.make<void>();
        const latch = yield* Deferred.make<void>();
        let transactionCalls = 0;
        // Call 1 is the latched leader; call 2 (the worker batch) throws synchronously,
        // escaping Effect.exit, killing the worker and stranding its pending item.
        const defectingWithTransaction: typeof sql.withTransaction = (effect) => {
          transactionCalls += 1;
          if (transactionCalls > 1) {
            throw new Error("simulated defective SqlClient: withTransaction exploded");
          }
          return Effect.gen(function* () {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(latch);
            return yield* sql.withTransaction(effect);
          });
        };
        const defectingSql = new Proxy(sql, {
          get: (target, key, receiver) =>
            key === "withTransaction"
              ? defectingWithTransaction
              : Reflect.get(target, key, receiver),
        });
        const sinkLayer = sinkLayerWithSql(
          defectingSql as SqlClient.SqlClient,
          events,
          projections,
        );

        const writers = Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          const now = yield* DateTime.now;
          const threadId = ThreadId.make("thread:stranded-write");
          const itemId = TurnItemId.make("turn-item:stranded-write");
          const leader = yield* sink
            .write({ events: [delta(now, threadId, itemId, "d", 1)] })
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const stranded = yield* sink
            .write({ events: [delta(now, threadId, itemId, "d", 2)] })
            .pipe(Effect.forkChild);
          // Scheduler turns run the stranded write to its registration and offer,
          // and the worker to taking it and waiting out the leader's slot.
          yield* letForkedWritersRun;
          assert(
            stranded.pollUnsafe() === undefined,
            "the stranded write must wait behind the latched leader",
          );
          yield* Deferred.succeed(latch, undefined);
          assert(Exit.isSuccess(yield* Fiber.await(leader)), "the leader must commit");

          // Await the fiber itself, bounded so a hang fails instead of stalling:
          // the timeout is the guard, not the wait.
          const awaited = yield* TestClock.withLive(
            Fiber.await(stranded).pipe(Effect.timeout("5 seconds"), Effect.exit),
          );
          assert(
            Exit.isSuccess(awaited),
            "a write stranded by the dying worker hangs instead of failing",
          );
          assert(
            Exit.isFailure(awaited.value),
            `the stranded write must fail, got ${String(awaited.value)}`,
          );
          const error = Cause.squash(awaited.value.cause);
          assert(
            isEventSinkWriteError(error),
            `expected EventSinkWriteError, got ${String(error)}`,
          );
          assert(
            String(error.cause).includes("shut down"),
            `the error must name the shutdown cause, got ${String(error.cause)}`,
          );
        });
        yield* writers.pipe(Effect.provide(sinkLayer));
      }).pipe(Effect.provide(layerStores)),
  );
});
