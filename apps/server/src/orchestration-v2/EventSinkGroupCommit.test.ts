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
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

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
});
