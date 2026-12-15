// The retention pass against a real file database and the real projection reads: the in-transaction
// recheck, the payload columns it must not touch, and what a client reads back.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId, TurnItemId } from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import { layerTest, ThreadOutputRetention } from "./threadOutputRetention.ts";

const AT = "2026-01-01T00:00:00.000Z";
const NOW = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");
const NOW_MS = DateTime.toEpochMillis(NOW);
const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
const daysAgo = (days: number) => iso(NOW_MS - days * 86_400_000);
const withClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  TestClock.setTime(NOW_MS).pipe(Effect.andThen(effect));

const withDatabaseFile = <A, E, R>(body: (file: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "houston-retention-" });
    return yield* body(path.join(dir, "state.sqlite"));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const openThroughSqlite = (file: string) =>
  Layer.fresh(SqlitePersistence.layerFromPath(file)).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const serviceLayer = (file: string, trimOutputAfterDays: number | null) =>
  layerTest.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        openThroughSqlite(file),
        Settings.layerTest({ storageCleanup: { trimOutputAfterDays } }),
      ),
    ),
  );

const insertThread = (input: {
  readonly id: string;
  readonly parentId?: string;
  readonly relationship?: "subagent" | "fork" | null;
  readonly settledAt?: string | null;
  readonly settledOverride?: "settled" | "active" | null;
  readonly pinnedAt?: string | null;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
        default_provider, provider_instance_id, runtime_mode, interaction_mode, created_at,
        updated_at, archived_at, deleted_at, payload_json)
      VALUES (${input.id}, 'project', ${input.id}, 'codex', 'codex', 'full-access', 'default',
        ${AT}, ${AT}, NULL, NULL,
        ${JSON.stringify({
          updatedAt: AT,
          lineage: {
            rootThreadId: input.id,
            parentThreadId: input.parentId ?? null,
            relationshipToParent: input.relationship ?? null,
          },
          settledOverride: input.settledOverride ?? null,
          settledAt: input.settledAt ?? null,
          pinnedAt: input.pinnedAt ?? null,
        })})
    `,
  );

const baseItem = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly ordinal: number;
}) => ({
  id: input.id,
  threadId: input.threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: input.ordinal,
  status: "completed",
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

const insertItem = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly ordinal: number;
  readonly type: string;
  readonly payload: unknown;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id,
        provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at,
        payload_json)
      VALUES (${input.id}, ${input.threadId}, NULL, NULL, NULL, NULL, NULL, ${input.ordinal},
        ${input.type}, 'completed', ${AT}, ${JSON.stringify(input.payload)})
    `,
  );

const command = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly ordinal: number;
  readonly output: string;
  readonly exitCode?: number;
}) =>
  insertItem({
    id: input.id,
    threadId: input.threadId,
    ordinal: input.ordinal,
    type: "command_execution",
    payload: {
      ...baseItem(input),
      type: "command_execution",
      input: "pnpm test",
      output: input.output,
      ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    },
  });

const readPayloads = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly turn_item_id: string; readonly payload_json: string }>`
    SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items
    ORDER BY turn_item_id
  `,
);

const readThreadPayload = (threadId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `,
  ).pipe(Effect.map((rows) => rows[0]!.payload_json));

describe("the retention pass in a file database", () => {
  it.effect("a pin landing between the scan and the batch keeps the output", () =>
    withDatabaseFile((file) =>
      withClock(
        Effect.gen(function* () {
          yield* insertThread({
            id: "root",
            settledAt: daysAgo(60),
            settledOverride: "settled",
          });
          yield* command({ id: "item", threadId: "root", ordinal: 1, output: "x".repeat(20_000) });
          const service = yield* ThreadOutputRetention;
          const before = yield* readPayloads;
          const client = yield* SqlClient.SqlClient;
          const pin = client`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.pinnedAt', ${AT})
            WHERE thread_id = 'root'
          `.pipe(Effect.orDie, Effect.provideService(SqlClient.SqlClient, client));
          assert.deepEqual(yield* service.runNow(pin), { itemsTrimmed: 0, bytesSaved: 0 });
          assert.deepEqual(yield* readPayloads, before);
          // Unpinning does not trim it in the same pass, and the next pass does.
          yield* Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.pinnedAt', json('null'))
            WHERE thread_id = 'root'
          `,
          );
          assert.strictEqual((yield* service.runNow()).itemsTrimmed, 1);
        }),
      ).pipe(Effect.provide(serviceLayer(file, 30))),
    ),
  );

  it.effect("an owner pinned between the scan and the child's batch keeps the child's output", () =>
    withDatabaseFile((file) =>
      withClock(
        Effect.gen(function* () {
          yield* insertThread({
            id: "owner",
            settledAt: daysAgo(60),
            settledOverride: "settled",
          });
          yield* insertThread({
            id: "child",
            parentId: "owner",
            relationship: "subagent",
            settledAt: daysAgo(50),
          });
          yield* command({
            id: "child-item",
            threadId: "child",
            ordinal: 1,
            output: "x".repeat(20_000),
          });
          const service = yield* ThreadOutputRetention;
          const client = yield* SqlClient.SqlClient;
          const pin = client`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.pinnedAt', ${AT})
            WHERE thread_id = 'owner'
          `.pipe(Effect.orDie, Effect.provideService(SqlClient.SqlClient, client));
          assert.deepEqual(yield* service.runNow(pin), { itemsTrimmed: 0, bytesSaved: 0 });
          const scanned = yield* client<{ readonly thread_id: string }>`
            SELECT thread_id FROM houston_thread_output_retention_scanned WHERE thread_id = 'child'
          `;
          assert.lengthOf(scanned, 0);
          const payload = yield* client<{ readonly payload_json: string }>`
            SELECT payload_json FROM orchestration_v2_projection_turn_items
            WHERE turn_item_id = 'child-item'
          `;
          assert.notInclude(payload[0]!.payload_json, "outputTrimmed");
        }),
      ).pipe(Effect.provide(serviceLayer(file, 30))),
    ),
  );

  it.effect("leaves every other payload column byte-identical", () =>
    withDatabaseFile((file) =>
      withClock(
        Effect.gen(function* () {
          yield* insertThread({
            id: "root",
            settledAt: daysAgo(60),
            settledOverride: "settled",
          });
          const item = (ordinal: number) =>
            baseItem({ id: `item-${ordinal}`, threadId: "root", ordinal });
          yield* command({
            id: "item-1",
            threadId: "root",
            ordinal: 1,
            output: "x".repeat(20_000),
          });
          yield* insertItem({
            id: "item-2",
            threadId: "root",
            ordinal: 2,
            type: "file_change",
            payload: {
              ...item(2),
              type: "file_change",
              fileName: "src/a.ts",
              diffStr: `+${"a".repeat(20_000)}`,
            },
          });
          yield* insertItem({
            id: "item-3",
            threadId: "root",
            ordinal: 3,
            type: "compaction",
            payload: { ...item(3), type: "compaction", driver: null, summary: "s".repeat(20_000) },
          });
          yield* insertItem({
            id: "item-4",
            threadId: "root",
            ordinal: 4,
            type: "handoff",
            payload: {
              ...item(4),
              type: "handoff",
              contextHandoffId: "handoff",
              fromProviderThreadIds: [],
              toProviderThreadId: "provider",
              fromProviderInstanceIds: [],
              toProviderInstanceId: "codex",
              strategy: "manual_context",
              summary: "h".repeat(20_000),
            },
          });
          yield* insertItem({
            id: "item-5",
            threadId: "root",
            ordinal: 5,
            type: "assistant_message",
            payload: {
              ...item(5),
              type: "assistant_message",
              messageId: "message-5",
              text: "m".repeat(20_000),
              streaming: false,
            },
          });
          const threadBefore = yield* readThreadPayload("root");
          const before = new Map(
            (yield* readPayloads).map((row) => [row.turn_item_id, row.payload_json]),
          );
          yield* Effect.flatMap(ThreadOutputRetention, (service) => service.runNow());
          const after = new Map(
            (yield* readPayloads).map((row) => [row.turn_item_id, row.payload_json]),
          );
          assert.notStrictEqual(after.get("item-1"), before.get("item-1"));
          for (const id of ["item-2", "item-3", "item-4", "item-5"]) {
            assert.strictEqual(after.get(id), before.get(id), id);
          }
          assert.strictEqual(yield* readThreadPayload("root"), threadBefore);
        }),
      ).pipe(Effect.provide(serviceLayer(file, 30))),
    ),
  );

  it.effect("getTurnItem returns the trimmed body and marker without outputOmitted", () =>
    withDatabaseFile((file) =>
      withClock(
        Effect.gen(function* () {
          yield* insertThread({
            id: "root",
            settledAt: daysAgo(60),
            settledOverride: "settled",
          });
          yield* command({ id: "item", threadId: "root", ordinal: 1, output: "x".repeat(20_000) });
          yield* Effect.flatMap(ThreadOutputRetention, (service) => service.runNow());
          yield* Effect.gen(function* () {
            const store = yield* ProjectionStore.ProjectionStoreV2;
            const item = yield* store.getTurnItem({
              threadId: ThreadId.make("root"),
              itemId: TurnItemId.make("item"),
            });
            assert.strictEqual(item?.type, "command_execution");
            if (item?.type !== "command_execution") return;
            assert.include(item.output ?? "", "[output trimmed:");
            assert.strictEqual(item.outputTrimmed?.originalBytes, 20_000);
            assert.strictEqual(
              item.outputTrimmed === undefined
                ? null
                : DateTime.formatIso(item.outputTrimmed.trimmedAt),
              iso(NOW_MS),
            );
            assert.isUndefined(item.outputOmitted);
          }).pipe(
            Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(openThroughSqlite(file)))),
          );
        }),
      ).pipe(Effect.provide(serviceLayer(file, 30))),
    ),
  );
});
