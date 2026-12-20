/* oxlint-disable houston/no-wall-clock-in-tests -- This benchmark times the real read, not a test milestone. */
// @effect-diagnostics globalConsoleInEffect:off - the benchmark prints the measured time once.
// The attention snapshot on a database the size of a heavy install: 2,000 threads and 50,000
// runtime requests, of which a few hundred wait. The snapshot reads the pending requests and the
// failed latest runs, never the resolved requests, so its time does not follow the table size.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as HoustonAttention from "./attention.ts";

const THREADS = 2_000;
const SUBAGENTS = 200;
const REQUESTS = 50_000;
// One request in 200 waits: 250 pending, of which 60% are questions with a card.
const PENDING_EVERY = 200;
// A failed latest run on one thread in twenty.
const FAILED_EVERY = 20;
const ITEMS_PER_THREAD = 10;
// Samples are timed after one warm-up read; the median keeps one slow sample from failing the run.
const SAMPLES = 9;
const BUDGET_MS = 50;

// The sizes are inlined: a bound number is a REAL in SQLite, and `i % ?` would build ids like `thread:1.0`.
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.unsafe(`
        INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
          default_provider, provider_instance_id, runtime_mode, interaction_mode, created_at,
          updated_at, archived_at, deleted_at, payload_json)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${THREADS})
        SELECT 'thread:' || i, 'project', 'Thread ' || i, 'codex', 'codex', 'full-access', 'default',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, NULL,
          json_object('archivedAt', NULL, 'settledOverride', NULL, 'settledAt', NULL,
            'lineage', json_object(
              'relationshipToParent', CASE WHEN i > ${THREADS - SUBAGENTS} THEN 'subagent' END,
              'parentThreadId', CASE WHEN i > ${THREADS - SUBAGENTS}
                THEN 'thread:' || (i - ${THREADS - SUBAGENTS}) END,
              'rootThreadId', CASE WHEN i > ${THREADS - SUBAGENTS}
                THEN 'thread:' || (i - ${THREADS - SUBAGENTS}) ELSE 'thread:' || i END))
        FROM n
      `);
      yield* sql.unsafe(`
        INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider,
          provider_thread_id, status, requested_at, completed_at, payload_json)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${THREADS}),
          o(ordinal) AS (SELECT 1 UNION ALL SELECT 2)
        SELECT 'run:' || i || ':' || ordinal, 'thread:' || i, ordinal, 'codex', NULL,
          CASE WHEN ordinal = 1 THEN 'completed' WHEN i % ${FAILED_EVERY} = 0 THEN 'failed'
            WHEN i % ${FAILED_EVERY} = 1 THEN 'running' ELSE 'completed' END,
          '2026-01-01T00:00:00.000Z',
          CASE WHEN ordinal = 2 AND i % ${FAILED_EVERY} = 1 THEN NULL
            ELSE strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || (ordinal * 10) || ' minutes') END,
          '{"startedAt":"2026-01-01T00:00:00.000Z"}'
        FROM n CROSS JOIN o
      `);
      yield* sql.unsafe(`
        INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id,
          node_id, provider_turn_id, kind, status, created_at, resolved_at, payload_json)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${REQUESTS})
        SELECT 'request:' || i, 'thread:' || (i % ${THREADS} + 1), 'node:' || i, NULL,
          CASE WHEN i % 5 < 3 THEN 'user_input' ELSE 'command' END,
          CASE WHEN i % ${PENDING_EVERY} = 0 THEN 'pending' ELSE 'resolved' END,
          strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || i || ' seconds'),
          CASE WHEN i % ${PENDING_EVERY} = 0 THEN NULL
            ELSE strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || (i + 5) || ' seconds') END,
          '{}'
        FROM n
      `);
      yield* sql.unsafe(`
        INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id,
          node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status,
          updated_at, payload_json)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n
          WHERE i < ${THREADS * ITEMS_PER_THREAD})
        SELECT 'item:' || i, 'thread:' || (i % ${THREADS} + 1), NULL, 'item-node:' || i, NULL, NULL,
          NULL, i, 'command_execution', 'completed', '2026-01-01T00:00:00.000Z', '{}'
        FROM n
      `);
      yield* sql.unsafe(`
        INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id,
          node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status,
          updated_at, payload_json)
        SELECT 'card:' || runtime_request_id, thread_id, NULL, node_id, NULL, NULL, NULL, 0,
          'user_input_request', 'waiting', created_at,
          json_object('requestId', runtime_request_id,
            'questions', json_array(json_object('question', 'Which option for ' || thread_id || '?')))
        FROM orchestration_v2_projection_runtime_requests
        WHERE status = 'pending' AND kind = 'user_input'
      `);
    }),
  );
});

describe("the attention snapshot at scale", () => {
  it.effect(`reads ${THREADS} threads and ${REQUESTS} requests in under ${BUDGET_MS} ms`, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "houston-attention-perf-" });
      const layer = HoustonAttention.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.fresh(SqlitePersistence.layerFromPath(path.join(dir, "state.sqlite"))),
            Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      return yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* HoustonAttention.HoustonAttention;
        yield* seed;
        const counts = yield* sql<{ readonly threads: number; readonly requests: number }>`
            SELECT (SELECT COUNT(*) FROM orchestration_v2_projection_threads) AS threads,
              (SELECT COUNT(*) FROM orchestration_v2_projection_runtime_requests) AS requests
          `;
        assert.deepEqual(counts[0], { threads: THREADS, requests: REQUESTS });

        const first = yield* service.snapshot;
        const timings: Array<number> = [];
        for (let sample = 0; sample < SAMPLES; sample += 1) {
          const started = performance.now();
          yield* service.snapshot;
          timings.push(performance.now() - started);
        }
        timings.sort((left, right) => left - right);
        const median = timings[Math.floor(SAMPLES / 2)]!;
        console.info(
          `attention snapshot: ${first.total} items (${first.items.length} sent), median ${median.toFixed(1)} ms, min ${timings[0]!.toFixed(1)} ms, max ${timings[SAMPLES - 1]!.toFixed(1)} ms over ${SAMPLES} reads`,
        );

        // 250 pending requests, and the failed latest runs of the threads that are not sub-agents.
        assert.isAbove(first.total, 250);
        assert.isBelow(median, BUDGET_MS, `median snapshot ${median.toFixed(1)} ms`);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
