import {
  agentMemoryPressureStopMessage,
  type AgentMemoryPressureStop,
} from "@houston-app/shared/AgentScope";
import { ThreadId, TurnItemId } from "@houston-app/contracts";
import * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { PressureStopReporter } from "../process/memoryPressureWatch.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Answers whether a pressure candidate's thread is running, and posts the stop as a
 * `system_notice` in its timeline. The notice is written even when the thread had no running
 * turn, because otherwise an idle victim ends without anything explaining why.
 */
export const layer = Layer.effect(
  PressureStopReporter,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;

    const runningTurn = Effect.fn("MemoryPressureStopNotice.runningTurn")(function* (
      threadId: string,
    ) {
      return yield* projections.getRunningTurnContext(ThreadId.make(threadId)).pipe(
        Effect.map((context) => context.run !== undefined),
        // An unreadable thread counts as running: only a known idle scope is preferred.
        Effect.orElseSucceed(() => true),
      );
    });

    const postNotice = Effect.fn("MemoryPressureStopNotice.postNotice")(function* (input: {
      readonly threadId: string;
      readonly stop: AgentMemoryPressureStop;
    }) {
      yield* Effect.gen(function* () {
        const threadId = ThreadId.make(input.threadId);
        const message = agentMemoryPressureStopMessage(input.stop);
        const [ordinal, now, eventId] = yield* Effect.all([
          projections.getNextTurnItemOrdinal(threadId),
          DateTime.now,
          ids.allocate.event({ threadId }),
        ]);
        yield* eventSink.write({
          events: [
            {
              id: eventId,
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`turn-item:memory-pressure:${eventId}`),
                threadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal,
                type: "system_notice",
                status: "completed",
                title: message,
                message,
                level: "warning",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not post the memory-pressure stop notice", {
            threadId: input.threadId,
            error: String(error),
          }),
        ),
      );
    });

    return PressureStopReporter.of({ runningTurn, postNotice });
  }),
);
