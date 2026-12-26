import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  RunId,
} from "@houston-app/contracts";
import { latestRootProviderFailure } from "@houston-app/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

/** The fields of a thread shell the limit-recovery decision reads. */
export interface LimitRecoveryThreadState {
  readonly id: ProjectionStore.ProjectionLimitRecoveryCandidate["id"];
  readonly usageLimitResetAt?: string | null | undefined;
  readonly archivedAt: ProjectionStore.ProjectionLimitRecoveryCandidate["archivedAt"];
  readonly settledOverride: ProjectionStore.ProjectionLimitRecoveryCandidate["settledOverride"];
  readonly pendingRuntimeRequest: ProjectionStore.ProjectionLimitRecoveryCandidate["pendingRuntimeRequest"];
  readonly updatedAt: ProjectionStore.ProjectionLimitRecoveryCandidate["updatedAt"];
  readonly limitRecovery?:
    | ProjectionStore.ProjectionLimitRecoveryCandidate["limitRecovery"]
    | undefined;
  readonly snoozedUntil?:
    | ProjectionStore.ProjectionLimitRecoveryCandidate["snoozedUntil"]
    | undefined;
}

/** One candidate from a thread shell and its latest executed run, shared by every reader. */
export function limitRecoveryCandidate(
  thread: LimitRecoveryThreadState,
  latestRun: { readonly id: RunId; readonly completedAt: DateTime.Utc | null },
): ProjectionStore.ProjectionLimitRecoveryCandidate {
  return {
    id: thread.id,
    status: "failed",
    lastErrorClass: "usage_limit",
    latestRunId: latestRun.id,
    usageLimitResetAt: thread.usageLimitResetAt ?? null,
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    pendingRuntimeRequest: thread.pendingRuntimeRequest,
    latestRunCompletedAt: latestRun.completedAt,
    updatedAt: thread.updatedAt,
    limitRecovery: thread.limitRecovery ?? null,
    snoozedUntil: thread.snoozedUntil ?? null,
  };
}

/** The wait a child is in: S1's auto-settle recheck decision, shared with the
 * delegated finalizer, task_status and task_cancel. A pending runtime request
 * does not end it; it is answered and the child resumes after it. */
export function limitRecoveryWait(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  stopReached: boolean,
): { readonly resetAt: string } | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled"
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const recovery = thread.limitRecovery;
  if (recovery?.runId === thread.latestRunId && recovery.resetAt === thread.usageLimitResetAt) {
    return recovery.autoResume ? { resetAt: thread.usageLimitResetAt } : null;
  }
  // A pending request must not hide the arm the worker would issue, so ask the
  // command with that one field cleared.
  const arm = limitRecoveryCommand(
    { ...thread, pendingRuntimeRequest: null },
    autoResume,
    nowMs,
    false,
  );
  return arm?.type === "thread.metadata.update" && arm.limitRecovery?.autoResume && !stopReached
    ? { resetAt: thread.usageLimitResetAt }
    : null;
}

/** The wait a thread's latest executed run is in when that run failed: non-null while Houston
 * will resume it, shared by every reader of a child's or a scheduled task's result. */
export function failedRunLimitWait(
  thread: LimitRecoveryThreadState &
    Pick<OrchestrationV2ThreadShell, "providerInstanceId" | "lastErrorClass">,
  run: OrchestrationV2Run,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  autoResume: boolean,
  nowMs: number,
): { readonly resetAt: string } | null {
  if (run.providerInstanceId !== thread.providerInstanceId) return null;
  const failure = latestRootProviderFailure(run, turnItems);
  if (failure?.class !== "usage_limit" || thread.lastErrorClass !== "usage_limit") return null;
  return limitRecoveryWait(
    limitRecoveryCandidate(thread, run),
    autoResume,
    nowMs,
    turnItems.some((item) => item.type === "run_interrupt_request"),
  );
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
    startOrigin: "automatic",
  };
}
