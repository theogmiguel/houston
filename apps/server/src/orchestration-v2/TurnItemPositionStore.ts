import { OrchestrationV2TurnItem, RunId, ThreadId, TurnItemId } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class TurnItemPositionStoreError extends Schema.TaggedError<TurnItemPositionStoreError>()(
  "TurnItemPositionStoreError",
  {
    threadId: ThreadId,
    turnItemId: TurnItemId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isTurnItemPositionStoreError = Schema.is(TurnItemPositionStoreError);

export interface TurnItemPositionStoreV2Shape {
  readonly allocate: (input: {
    readonly threadId: ThreadId;
    readonly turnItemId: TurnItemId;
    readonly runId: RunId | null;
    readonly runOrdinal?: number;
  }) => Effect.Effect<number, TurnItemPositionStoreError>;
  readonly normalize: (
    item: OrchestrationV2TurnItem,
    runOrdinal?: number,
  ) => Effect.Effect<OrchestrationV2TurnItem, TurnItemPositionStoreError>;
  /** Drop cached ordinals after the caller's transaction rolled back; see the layer. */
  readonly invalidate: () => Effect.Effect<void>;
}

export class TurnItemPositionStoreV2 extends Context.Service<
  TurnItemPositionStoreV2,
  TurnItemPositionStoreV2Shape
>()("@houston-app/cli/orchestration-v2/TurnItemPositionStore/TurnItemPositionStoreV2") {}

// True only on the event sink's group-commit worker fiber, whose transaction the sink
// observes (and invalidates this cache on rollback). A caller's own transaction sets
// neither this nor any rollback hook here, so allocations inside one must bypass the cache.
export const InCommitWorker = Context.Reference<boolean>(
  "@houston-app/cli/orchestration-v2/EventSink/InCommitWorker",
  { defaultValue: () => false },
);

export const layer: Layer.Layer<TurnItemPositionStoreV2, never, SqlClient.SqlClient> = Layer.effect(
  TurnItemPositionStoreV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // An item's ordinal never changes once allocated, so repeat deltas skip the lookup.
    // Bounded (oldest-first eviction) so a long-lived server does not grow it without limit.
    // A cached ordinal is only as durable as its allocation: allocations inside a caller's
    // own transaction bypass (see `allocate`); the sink invalidates on worker rollback.
    const MAX_CACHED_POSITIONS = 8192;
    const cachedOrdinals = new Map<string, number>();
    const remember = (key: string, ordinal: number) => {
      if (!cachedOrdinals.has(key) && cachedOrdinals.size >= MAX_CACHED_POSITIONS) {
        const oldest = cachedOrdinals.keys().next().value;
        if (oldest !== undefined) cachedOrdinals.delete(oldest);
      }
      cachedOrdinals.set(key, ordinal);
    };

    const allocate: TurnItemPositionStoreV2Shape["allocate"] =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(
        function* ({ threadId, turnItemId, runId, runOrdinal: suppliedRunOrdinal }) {
          const cacheKey = `${threadId}\u0000${turnItemId}`;
          // Inside a caller's transaction the cache cannot observe that transaction's
          // rollback, so an ordinal allocated (or merely served) there may outlive its
          // row. Bypass both reads and writes; the worker's own transaction is exempt
          // because the sink invalidates this cache when that transaction rolls back.
          const bypassCache =
            Option.isSome(yield* Effect.serviceOption(sql.transactionService)) &&
            !(yield* InCommitWorker);
          const rememberUnlessBypassed = (ordinal: number) => {
            if (!bypassCache) remember(cacheKey, ordinal);
          };
          const cached = bypassCache ? undefined : cachedOrdinals.get(cacheKey);
          if (cached !== undefined) return cached;
          const existing = yield* sql<{ readonly ordinal: number }>`
          SELECT ordinal
          FROM orchestration_v2_turn_item_positions
          WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId}
          LIMIT 1
        `;
          if (existing[0] !== undefined) {
            rememberUnlessBypassed(existing[0].ordinal);
            return existing[0].ordinal;
          }

          const runRows =
            runId === null
              ? []
              : yield* sql<{ readonly ordinal: number }>`
                SELECT ordinal
                FROM orchestration_v2_projection_runs
                WHERE thread_id = ${threadId} AND run_id = ${runId}
                LIMIT 1
              `;
          const runOrdinal = suppliedRunOrdinal ?? runRows[0]?.ordinal ?? null;
          const lowerBound = runOrdinal === null ? 0 : runOrdinal * 1_000_000;
          const upperBound = runOrdinal === null ? 999_999 : lowerBound + 999_999;
          yield* sql`
          INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
          SELECT
            ${threadId},
            ${turnItemId},
            COALESCE(MAX(ordinal), ${lowerBound}) + 1
          FROM orchestration_v2_turn_item_positions
          WHERE thread_id = ${threadId}
            AND ordinal >= ${lowerBound}
            AND ordinal <= ${upperBound}
          ON CONFLICT(thread_id, turn_item_id) DO NOTHING
        `;
          const rows = yield* sql<{ readonly ordinal: number }>`
          SELECT ordinal
          FROM orchestration_v2_turn_item_positions
          WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId}
          LIMIT 1
        `;
          const ordinal = rows[0]?.ordinal;
          if (ordinal === undefined) {
            return yield* new TurnItemPositionStoreError({
              threadId,
              turnItemId,
              cause: "Position allocation returned no row.",
            });
          }
          rememberUnlessBypassed(ordinal);
          return ordinal;
        },
        (effect, { threadId, turnItemId }) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isTurnItemPositionStoreError(cause)
                ? cause
                : new TurnItemPositionStoreError({ threadId, turnItemId, cause }),
            ),
          ),
      );

    return TurnItemPositionStoreV2.of({
      allocate,
      invalidate: Effect.fn("TurnItemPositionStoreV2.invalidate")(function* () {
        cachedOrdinals.clear();
      }),
      // Per-event normalization shares the enclosing orchestration span.
      normalize: Effect.fnUntraced(function* (item, runOrdinal) {
        return yield* allocate({
          threadId: item.threadId,
          turnItemId: item.id,
          runId: item.runId,
          ...(runOrdinal === undefined ? {} : { runOrdinal }),
        }).pipe(Effect.map((ordinal) => (item.ordinal === ordinal ? item : { ...item, ordinal })));
      }),
    });
  }),
);
