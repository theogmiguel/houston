import { deriveThreadWait, type ThreadWaitReason } from "@houston-app/shared/threadWaiting";

import type { EnvironmentThreadShell } from "./models.ts";

/**
 * The one waiting reason a thread shell shows: its pending request, a child's
 * rolled-up request, a limit arm or hold, subagents, a blocked thread wait, a
 * held start or remaining background work. Null when nothing waits.
 */
export function threadWaitReason(thread: EnvironmentThreadShell): ThreadWaitReason | null {
  // A sidebar fixture or a shell from an older server can omit fields; a missing input falls
  // to the next reason instead of throwing.
  const source: Partial<EnvironmentThreadShell["source"]> = thread.source ?? {};
  return deriveThreadWait({
    pendingRuntimeRequest: source.pendingRuntimeRequest,
    pendingSubagentRequest: thread.pendingSubagentRequest ?? null,
    latestRunId: source.latestRunId,
    latestRunStatus: source.status,
    latestRunStopRequested: source.latestRunStopRequested ?? null,
    lastErrorClass: thread.runtime?.lastErrorClass ?? source.lastErrorClass ?? null,
    usageLimitResetAt: thread.runtime?.usageLimitResetAt ?? source.usageLimitResetAt ?? null,
    limitRecovery: thread.limitRecovery ?? null,
    blockedOnThreadWait: thread.blockedOnThreadWait ?? null,
    pendingBackgroundTasks: (thread.pendingBackgroundTasks ?? []).map((task) => ({
      kind: task.kind,
      ...(task.awaited === undefined ? {} : { awaited: task.awaited }),
      ...(task.kind === "subagent" && task.childThreadId !== undefined
        ? { childThreadId: task.childThreadId }
        : {}),
    })),
    pendingStartHold: thread.pendingStartHold ?? null,
    providerInstanceId: thread.providerInstanceId,
  });
}
