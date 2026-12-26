import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@houston-app/contracts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { limitReleaseCommandId } from "../houston/runStart/LimitWindowRegistry.ts";
import { limitRecoveryCommand, MAX_OVERDUE_ARM_MS } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep")(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A reset that passed without auto-resume releasing the queue: start the held automatic
    // work in its queue order instead of leaving it held forever.
    const holdsForReset = preferences.snoozeLimitedThreads || preferences.holdUnlimitedThreads;
    if (holdsForReset || preferences.autoResumeLimitedThreads) {
      const heldThreadIds = yield* projections.getRecoveryThreadIds("queued-runs");
      for (const threadId of heldThreadIds) {
        const held = yield* projections.getHeldQueuedRuns(threadId);
        const due = held.filter((run) => {
          const reason = run.queueHeldReason;
          if (reason?.kind !== "usage_limit" || reason.releaseAt == null) return false;
          const overdueMs = nowMs - Date.parse(reason.releaseAt);
          if (!(overdueMs >= 0)) return false;
          if (run.startOrigin !== "user") return true;
          // A typed message also waits for the user at Stop, and is not sent long after the reset.
          return (
            (preferences.snoozeLimitedThreads || preferences.autoResumeLimitedThreads) &&
            overdueMs <= MAX_OVERDUE_ARM_MS
          );
        });
        if (due.length === 0) continue;
        const shell = yield* projections.getThreadShell(threadId);
        // Auto-resume's continuation runs first when this thread's own failure armed it.
        const autoResumeOwns =
          shell?.lastErrorClass === "usage_limit" &&
          preferences.autoResumeLimitedThreads &&
          shell.limitRecovery?.autoResume !== false;
        if (autoResumeOwns) continue;
        // With only auto-resume on, cancelling it for this thread leaves nothing to start.
        if (
          !holdsForReset &&
          shell?.lastErrorClass === "usage_limit" &&
          shell.limitRecovery?.autoResume === false
        )
          continue;
        acted = true;
        // Each release can start its run, so they go out in queue order and stop at a refusal.
        for (const run of due.toSorted(
          (left, right) =>
            (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
            left.ordinal - right.ordinal,
        )) {
          const sent = yield* threads
            .dispatch({
              type: "queued-run.release",
              commandId: limitReleaseCommandId({
                prefix: "limit-release",
                threadId,
                runId: run.id,
                occurrence: `${run.queueHeldReason?.releaseAt ?? ""}:${nowMs}`,
              }),
              threadId,
              runId: run.id,
              resetReached: true,
            })
            .pipe(
              Effect.as(true),
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.limit-recovery.release-held-failed", {
                  threadId,
                  cause,
                }).pipe(Effect.as(false)),
              ),
            );
          if (!sent) break;
        }
      }
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
