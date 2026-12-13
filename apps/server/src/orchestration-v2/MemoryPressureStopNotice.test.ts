import { assert, describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@houston-app/contracts";
import type { OrchestrationV2Run } from "@houston-app/contracts";
import * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { PressureStopReporter } from "../process/memoryPressureWatch.ts";
import * as EventSink from "./EventSink.ts";
import * as MemoryPressureStopNotice from "./MemoryPressureStopNotice.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

type WriteInput = Parameters<EventSink.EventSinkV2["Service"]["write"]>[0];

const layer = (options: {
  readonly writes: Array<WriteInput>;
  readonly running: { value: boolean };
}) =>
  MemoryPressureStopNotice.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getRunningTurnContext: () =>
            Effect.sync(() =>
              options.running.value
                ? {
                    run: {} as OrchestrationV2Run,
                    providerThread: undefined,
                    providerTurn: undefined,
                  }
                : { run: undefined, providerThread: undefined, providerTurn: undefined },
            ),
          getNextTurnItemOrdinal: () => Effect.succeed(7),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: (write) =>
            Effect.sync(() => {
              options.writes.push(write);
              return [];
            }),
        }),
        IdAllocator.layer,
      ),
    ),
  );

describe("MemoryPressureStopNotice", () => {
  it.effect("reports a thread's running turn", () => {
    const running = { value: false };
    return Effect.gen(function* () {
      const reporter = yield* PressureStopReporter;
      const threadId = ThreadId.make("thread:one");
      expect(yield* reporter.runningTurn(threadId)).toBe(false);
      running.value = true;
      expect(yield* reporter.runningTurn(threadId)).toBe(true);
    }).pipe(Effect.provide(layer({ writes: [], running })));
  });

  it.effect("posts the stop as a warning system notice in the thread", () => {
    const writes: Array<WriteInput> = [];
    return Effect.gen(function* () {
      const reporter = yield* PressureStopReporter;
      yield* reporter.postNotice({
        threadId: "thread:one",
        stop: {
          unit: "houston-agent-1.scope",
          measurePercent: 42,
          thresholdPercent: 10,
        },
      });
      assert.lengthOf(writes, 1);
      const event = writes[0]?.events[0];
      assert.equal(event?.type, "turn-item.updated");
      if (event?.type !== "turn-item.updated") return;
      assert.equal(event.threadId, "thread:one");
      assert.equal(event.payload.type, "system_notice");
      assert.equal(event.payload.ordinal, 7);
      assert.equal(event.payload.runId, null);
      assert.equal(
        event.payload.type === "system_notice" ? event.payload.message : undefined,
        "Stopped for machine memory pressure: memory pressure was 42% for 60 s (threshold 10%).",
      );
      assert.equal(
        event.payload.type === "system_notice" ? event.payload.level : undefined,
        "warning",
      );
      assert.isTrue(event.payload.id.startsWith("turn-item:memory-pressure:"));
    }).pipe(Effect.provide(layer({ writes, running: { value: false } })));
  });
});
