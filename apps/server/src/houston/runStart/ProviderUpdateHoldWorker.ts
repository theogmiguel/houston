import { CommandId } from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import { ProviderUpdateGate } from "./ProviderUpdateGate.ts";

/**
 * Starts every run held for a provider update once that provider's install has ended. The
 * scheduler ticks every few seconds, so a held message waits only that long after the install.
 */
export const makeWorker = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const gate = yield* ProviderUpdateGate;

  return Effect.fn("ProviderUpdateHoldWorker.sweep")(function* () {
    const threadIds = yield* projections.getRecoveryThreadIds("queued-runs");
    for (const threadId of threadIds) {
      const runs = yield* projections.getHeldQueuedRuns(threadId);
      for (const run of runs) {
        const reason = run.queueHeldReason;
        if (reason?.kind !== "provider_update") continue;
        const instanceId = reason.providerInstanceId ?? run.providerInstanceId;
        if (yield* gate.isUpdating(instanceId)) continue;
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        yield* threads
          .dispatch({
            type: "queued-run.start",
            commandId: CommandId.make(`provider-update-release:${run.id}:${nowMs}`),
            threadId,
            runId: run.id,
          })
          .pipe(Effect.ignoreCause({ log: true }));
      }
    }
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeWorker;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("provider-update-hold", sweep());
  }),
);
