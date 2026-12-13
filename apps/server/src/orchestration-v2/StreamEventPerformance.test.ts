// Micro-benchmark: one message.updated delta through the real event store, projection
// and wire encode. K = HOUSTON_PERF_EVENTS (default 200) so the default suite stays cheap;
// set HOUSTON_PERF_EVENTS=2000 for a baseline run.
/* oxlint-disable houston/no-wall-clock-in-tests -- This benchmark times real store and projection work, not a test milestone. */
// @effect-diagnostics globalConsoleInEffect:off - the benchmark prints one machine-readable PERF line.

import {
  EventId,
  MessageId,
  OrchestrationV2RpcSchemas,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@houston-app/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { projectDomainEventForWire } from "./WireProjection.ts";

const K = Math.max(1, Number(process.env.HOUSTON_PERF_EVENTS ?? 200));
const DELTA_CHARS = 40;
const THREAD_ID = ThreadId.make("thread:stream-event-perf");
const encodeThreadStreamItem = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2RpcSchemas.subscribeThread.output),
);

const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(layerTestDatabase),
);
const layerTestEventSink = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase)),
);
const layerTest = Layer.mergeAll(layerTestDatabase, layerTestStores, layerTestEventSink);

const countTransactions = () => {
  const state = { transactions: 0 };
  const tracer = Tracer.make({
    span(options) {
      if (options.name === "sql.transaction") state.transactions += 1;
      return new Tracer.NativeSpan(options);
    },
  });
  return { state, tracer };
};

const now = () => performance.now();
const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

const layer = it.layer(layerTest);

layer("stream event performance", (it) => {
  it.effect(`feeds ${K} message.updated deltas through store, projection and wire`, () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const occurredAt = yield* DateTime.now;

      yield* sink.write({
        events: [
          {
            id: EventId.make("event:stream-event-perf:thread-created"),
            type: "thread.created",
            threadId: THREAD_ID,
            occurredAt,
            payload: {
              id: THREAD_ID,
              projectId: ProjectId.make("project:stream-event-perf"),
              title: "Stream event performance",
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4",
              },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: THREAD_ID,
              },
              forkedFrom: null,
              createdBy: "user",
              creationSource: "server",
              createdAt: occurredAt,
              updatedAt: occurredAt,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          },
        ],
      });

      const storeSamples: number[] = [];
      const wireSamples: number[] = [];
      let text = "";
      const { state, tracer } = countTransactions();

      for (let index = 0; index < K; index += 1) {
        text += `word${index} `.padEnd(DELTA_CHARS, "x").slice(0, DELTA_CHARS);
        const event: OrchestrationV2DomainEvent = {
          id: EventId.make(`event:stream-event-perf:${index}`),
          type: "message.updated",
          threadId: THREAD_ID,
          occurredAt,
          payload: {
            id: MessageId.make("message:stream-event-perf"),
            threadId: THREAD_ID,
            runId: null,
            nodeId: null,
            createdBy: "agent",
            creationSource: "server",
            role: "assistant",
            text,
            attachments: [],
            streaming: true,
            createdAt: occurredAt,
            updatedAt: occurredAt,
          },
        };

        const storeStart = now();
        yield* sink.write({ events: [event] }).pipe(Effect.withTracer(tracer));
        storeSamples.push(now() - storeStart);

        const wireStart = now();
        const projected = projectDomainEventForWire(event);
        encodeThreadStreamItem({
          kind: "event",
          sequence: index + 1,
          event: projected,
        });
        wireSamples.push(now() - wireStart);
      }

      const total = storeSamples.reduce((sum, value) => sum + value, 0);
      const wireTotal = wireSamples.reduce((sum, value) => sum + value, 0);
      const storeUsPerEvent = (total * 1000) / K;
      const wireUsPerEvent = (wireTotal * 1000) / K;
      const transactionsPerEvent = state.transactions / K;
      const sortedStore = [...storeSamples].sort((a, b) => a - b);
      const storeP95Us = sortedStore[Math.min(K - 1, Math.floor(K * 0.95))]! * 1000;

      assert.equal(storeSamples.length, K);
      console.log(
        `PERF stream-event events=${K} store_us_per_event=${storeUsPerEvent.toFixed(1)} ` +
          `store_us_median=${(median(storeSamples) * 1000).toFixed(1)} ` +
          `store_us_p95=${storeP95Us.toFixed(1)} ` +
          `wire_us_per_event=${wireUsPerEvent.toFixed(1)} tx_per_event=${transactionsPerEvent.toFixed(2)} ` +
          `payload_bytes=${Buffer.byteLength(text, "utf8")}`,
      );
    }).pipe(Effect.orDie),
  );
});
