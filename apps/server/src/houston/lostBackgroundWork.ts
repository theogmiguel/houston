import {
  CommandId,
  type EventId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2RestartCancelledBackgroundWork,
  type OrchestrationV2Run,
  type ProviderThreadId,
  type ThreadId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import type * as EventSink from "../orchestration-v2/EventSink.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  cancelledRosterTaskWork,
  isAwaitedWork,
  latestStartedRun,
  mergeRestartCancelledBackgroundWork,
} from "../orchestration-v2/RestartBackgroundNote.ts";

/** Records work a released provider process took with it on the latest started run, and queues
 * one wake for that run if the agent awaited the work. Restart recovery moves the record to the
 * run before it when that run is a prompt recovery holds; with no earlier run it stays. */
export const writeLostBackgroundWork = Effect.fn("houston.writeLostBackgroundWork")(function* (
  deps: {
    readonly readRuns: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, ProjectionStore.ProjectionStoreV2Error>;
    readonly eventSink: EventSink.EventSinkV2Shape;
    readonly allocateEventId: Effect.Effect<EventId, IdAllocator.IdAllocatorV2AllocationError>;
  },
  input: {
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId;
    readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
    /** Lost work already described, for agents whose work is turn items rather than tasks. */
    readonly work?: ReadonlyArray<OrchestrationV2RestartCancelledBackgroundWork>;
    /** Why the work is lost: a process exit, or Houston releasing an idle session. */
    readonly cause: NonNullable<OrchestrationV2RestartCancelledBackgroundWork["cause"]>;
    /** The release time: a run requested later belongs to a message the user sent afterwards. */
    readonly notAfter?: DateTime.Utc;
    /** Queue the awaited-work wake. A run nothing will resume records its loss without waking. */
    readonly queueWake?: boolean;
  },
) {
  const reported = [...input.tasks.map(cancelledRosterTaskWork), ...(input.work ?? [])];
  if (reported.length === 0) return;
  const runs = yield* deps.readRuns(input.threadId);
  const notAfter = input.notAfter;
  const run = latestStartedRun(
    notAfter === undefined
      ? runs
      : runs.filter((candidate) => DateTime.isLessThanOrEqualTo(candidate.requestedAt, notAfter)),
    input.providerThreadId,
  );
  if (run === undefined) return;
  const recorded = run.restartCancelledBackgroundWork ?? [];
  const recordedIds = new Set(recorded.map((work) => work.id));
  const lost = reported
    .map((work) => ({ ...work, cause: input.cause }))
    .filter((work) => !recordedIds.has(work.id));
  if (lost.length === 0) return;
  // One wake per user message: a continuation of a run already released for idleness must not
  // wake again, even though its own release is recorded.
  const source =
    run.restartContinuationOfRunId === undefined
      ? undefined
      : runs.find((candidate) => candidate.id === run.restartContinuationOfRunId);
  const releasedBefore =
    source?.restartCancelledBackgroundWork?.some((work) => work.cause === "idle_release") === true;
  // On an idle release, a run that is still starting or running already has a live turn; a
  // continuation for it would race the work it is doing. A process exit keeps the earlier
  // behaviour: its run can still read running before finalization is projected.
  const runActive =
    input.cause === "idle_release" &&
    (run.status === "preparing" || run.status === "starting" || run.status === "running");
  const now = yield* DateTime.now;
  yield* deps.eventSink.writeWithEffects({
    events: [
      {
        id: yield* deps.allocateEventId,
        type: "run.background-work-cancelled",
        threadId: input.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: {
          runId: run.id,
          restartCancelledBackgroundWork: mergeRestartCancelledBackgroundWork(recorded, lost),
        },
      },
    ],
    // Unawaited work waits for the next user message; queueing nothing keeps the shared id free.
    effects:
      lost.some(isAwaitedWork) && input.queueWake !== false && !releasedBefore && !runActive
        ? [
            {
              id: `effect:restart-continuation:${run.id}`,
              commandId: CommandId.make(`command:provider-exit-continuation:${run.id}`),
              threadId: input.threadId,
              request: { type: "provider-runtime.continue", sourceRunId: run.id },
            },
          ]
        : [],
  });
});
