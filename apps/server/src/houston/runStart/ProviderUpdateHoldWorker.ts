import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import { ProviderUpdateGate } from "./ProviderUpdateGate.ts";

/**
 * Releases the runs held for a provider update once that provider's install has ended. The
 * orchestrator clears only this hold and starts the queue through normal admission, so a limit,
 * Stop or load hold on the same run still applies. The scheduler ticks every few seconds, so a
 * held message waits only that long after the install.
 */
export const makeWorker = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const gate = yield* ProviderUpdateGate;

  return Effect.fn("ProviderUpdateHoldWorker.sweep")(function* () {
    const threadIds = yield* projections.getRecoveryThreadIds("queued-runs");
    for (const threadId of threadIds) {
      const runs = yield* projections.getHeldQueuedRuns(threadId);
      const releasable = yield* Effect.filter(
        runs.filter((run) => run.queueHeldReason?.kind === "provider_update"),
        (run) => gate.isUpdating(run.providerInstanceId).pipe(Effect.map((updating) => !updating)),
      );
      if (releasable.length === 0) continue;
      yield* orchestrator
        .releaseProviderUpdateHolds(threadId)
        .pipe(Effect.ignoreCause({ log: true }));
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
