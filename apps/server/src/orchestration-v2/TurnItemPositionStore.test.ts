import { assert, it } from "@effect/vitest";
import { RunId, ThreadId, TurnItemId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const layerTest = TurnItemPositionStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect("reuses an item's position without attempting another allocation insert", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const positions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const input = {
      threadId: ThreadId.make("thread:position-reuse"),
      turnItemId: TurnItemId.make("item:streaming"),
      runId: null,
    };
    const first = yield* positions.allocate(input);
    assert.equal(first, 1);

    // BEFORE INSERT runs even when ON CONFLICT would discard the allocation.
    yield* sql`
      CREATE TEMP TRIGGER reject_redundant_position_insert
      BEFORE INSERT ON orchestration_v2_turn_item_positions
      WHEN EXISTS (
        SELECT 1 FROM orchestration_v2_turn_item_positions
        WHERE thread_id = NEW.thread_id AND turn_item_id = NEW.turn_item_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'Existing item positions must be reused');
      END
    `;

    const next = yield* positions.allocate({
      ...input,
      turnItemId: TurnItemId.make("item:next"),
    });
    assert.equal(next, first + 1);
    assert.equal(yield* positions.allocate(input), first);
    assert.equal(
      yield* positions.allocate({
        ...input,
        runId: RunId.make("run:moved"),
        runOrdinal: 2,
      }),
      first,
    );
    assert.equal(
      yield* positions.allocate({ ...input, threadId: ThreadId.make("thread:other") }),
      1,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("serves repeat allocations from cache until invalidated", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const positions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const input = {
      threadId: ThreadId.make("thread:position-cache"),
      turnItemId: TurnItemId.make("item:cached"),
      runId: null,
    };
    assert.equal(yield* positions.allocate(input), 1);

    // With the row gone, a cached allocate still answers without touching the table;
    // an uncached one would attempt the insert the trigger below rejects.
    yield* sql`
      DELETE FROM orchestration_v2_turn_item_positions
      WHERE thread_id = ${input.threadId} AND turn_item_id = ${input.turnItemId}
    `;
    yield* sql`
      CREATE TEMP TRIGGER reject_position_insert
      BEFORE INSERT ON orchestration_v2_turn_item_positions
      BEGIN
        SELECT RAISE(ABORT, 'Cached allocations must not insert');
      END
    `;
    assert.equal(yield* positions.allocate(input), 1);

    yield* positions.invalidate();
    const failed = yield* Effect.exit(positions.allocate(input));
    assert(Exit.isFailure(failed));

    yield* sql`DROP TRIGGER reject_position_insert`;
    assert.equal(yield* positions.allocate(input), 1);
  }).pipe(Effect.provide(layerTest)),
);
