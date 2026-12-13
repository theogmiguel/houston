import type {
  OrchestrationV2LimitRecovery,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2ShellThreadStatus,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@houston-app/contracts";
import type {
  MessageDeliveryQueueHoldReason,
  MessageDeliveryQueueHoldReasonKind,
} from "@houston-app/contracts/houston/messageDelivery";
import * as DateTime from "effect/DateTime";

import { backgroundWorkHoldsCompletion } from "./orchestrationV2PendingBackgroundWork.ts";

/**
 * Why a thread is not simply idle, as data: the highest-priority reason one
 * derivation finds. Sentences are formatted by the client that shows them, so
 * they can follow its timestamp setting.
 */
export type ThreadWaitReasonKind =
  | "question"
  | "approval"
  | "sign_in"
  | "stopping"
  | "usage_limit"
  | "usage_limited"
  | "subagents"
  | "other_thread"
  | "queued"
  | "background";

export interface ThreadWaitReason {
  readonly kind: ThreadWaitReasonKind;
  /** When the reason started, for a reason that shows its age. */
  readonly since?: string;
  /** When a limit is expected to reset; null when the provider reported none. */
  readonly resetAt?: string | null;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly count?: number;
  readonly childThreadIds?: ReadonlyArray<ThreadId>;
  /** The queue hold behind a `queued` reason. */
  readonly holdKind?: MessageDeliveryQueueHoldReasonKind;
}

/**
 * The shell fields one waiting reason reads. Every field is optional so a shell
 * from an older server, or a missing one, falls to the next reason.
 */
export interface ThreadWaitInput {
  readonly pendingRuntimeRequest?:
    | Pick<OrchestrationV2PendingRuntimeRequestSummary, "kind" | "createdAt">
    | null
    | undefined;
  /** A child's pending request rolled up by the client: a side chat's question, or an approval. */
  readonly pendingSubagentRequest?: "approval" | "user_input" | null;
  readonly latestRunId?: RunId | null | undefined;
  readonly latestRunStatus?: OrchestrationV2ShellThreadStatus | null | undefined;
  readonly latestRunStopRequested?: boolean | null;
  readonly lastErrorClass?: OrchestrationV2ProviderFailureClass | null;
  readonly usageLimitResetAt?: string | null;
  readonly limitRecovery?: Pick<
    OrchestrationV2LimitRecovery,
    "runId" | "resetAt" | "autoResume"
  > | null;
  readonly blockedOnThreadWait?: boolean | null;
  readonly pendingBackgroundTasks?: ReadonlyArray<{
    readonly kind: OrchestrationV2PendingBackgroundTask["kind"];
    readonly childThreadId?: ThreadId;
    /** Commands and monitors hold only when the agent waits on them. */
    readonly awaited?: true;
  }>;
  /** The hold on the first queued run, from the thread shell. */
  readonly pendingStartHold?: MessageDeliveryQueueHoldReason | null;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
}

function isoOrUndefined(value: unknown): string | undefined {
  if (typeof value === "string") {
    return Number.isNaN(Date.parse(value)) ? undefined : value;
  }
  try {
    return DateTime.isDateTime(value) ? DateTime.formatIso(value) : undefined;
  } catch {
    return undefined;
  }
}

function questionWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const request = input.pendingRuntimeRequest;
  if (request?.kind === "user_input") {
    const since = isoOrUndefined(request.createdAt);
    return { kind: "question", ...(since === undefined ? {} : { since }) };
  }
  if (input.pendingSubagentRequest === "user_input") return { kind: "question" };
  return null;
}

/**
 * Every runtime request kind that is an approval. The status pill and the waiting line share
 * this rule so they cannot diverge; an unknown kind from a newer server is not an approval,
 * so the line falls to the next reason.
 */
const APPROVAL_REQUEST_KINDS: ReadonlySet<string> = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
  "dynamic_tool_call",
]);

export function isApprovalRequestKind(kind: string): boolean {
  return APPROVAL_REQUEST_KINDS.has(kind);
}

function approvalWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const request = input.pendingRuntimeRequest;
  if (request !== null && request !== undefined && isApprovalRequestKind(request.kind)) {
    const since = isoOrUndefined(request.createdAt);
    return { kind: "approval", ...(since === undefined ? {} : { since }) };
  }
  if (input.pendingSubagentRequest === "approval") return { kind: "approval" };
  return null;
}

// A stop request stays on the latest run after it ends, so it says "Stopping" only while
// that run can still be stopped.
const LIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2ShellThreadStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

function stoppingWait(input: ThreadWaitInput): ThreadWaitReason | null {
  if (input.latestRunStopRequested !== true) return null;
  const status = input.latestRunStatus;
  return status !== null && status !== undefined && LIVE_RUN_STATUSES.has(status)
    ? { kind: "stopping" }
    : null;
}

function limitWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const providerInstanceId = input.providerInstanceId;
  const instance = providerInstanceId === undefined ? {} : { providerInstanceId };
  const hold = input.pendingStartHold ?? null;
  // Same failure rule as the limit arm: the latest run failed on a usage limit.
  if (input.latestRunStatus === "failed" && input.lastErrorClass === "usage_limit") {
    const recovery = input.limitRecovery;
    const resetAt = isoOrUndefined(recovery?.resetAt);
    if (
      recovery?.autoResume === true &&
      resetAt !== undefined &&
      input.latestRunId != null &&
      recovery.runId === input.latestRunId
    ) {
      return { kind: "usage_limit", resetAt, ...instance };
    }
    const reported = isoOrUndefined(input.usageLimitResetAt);
    return { kind: "usage_limited", resetAt: reported ?? null, ...instance };
  }
  if (hold?.kind === "usage_limit") {
    return {
      kind: "queued",
      holdKind: hold.kind,
      resetAt: isoOrUndefined(hold.releaseAt) ?? null,
      ...(hold.providerInstanceId === undefined
        ? instance
        : { providerInstanceId: hold.providerInstanceId }),
    };
  }
  return null;
}

function subagentWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const tasks = (input.pendingBackgroundTasks ?? []).filter((task) => task.kind === "subagent");
  if (tasks.length === 0) return null;
  const childThreadIds = [
    ...new Set(
      tasks.flatMap((task): ReadonlyArray<ThreadId> =>
        task.childThreadId == null ? [] : [task.childThreadId],
      ),
    ),
  ];
  return {
    kind: "subagents",
    count: tasks.length,
    ...(childThreadIds.length === 0 ? {} : { childThreadIds }),
  };
}

function otherThreadWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const hasSubagentTask = (input.pendingBackgroundTasks ?? []).some(
    (task) => task.kind === "subagent",
  );
  return input.blockedOnThreadWait === true && !hasSubagentTask ? { kind: "other_thread" } : null;
}

function startHoldWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const hold = input.pendingStartHold;
  if (hold == null || hold.kind === "usage_limit") return null;
  return {
    kind: "queued",
    holdKind: hold.kind,
    ...(hold.releaseAt === undefined ? {} : { resetAt: hold.releaseAt }),
    ...(hold.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: hold.providerInstanceId }),
  };
}

function backgroundWait(input: ThreadWaitInput): ThreadWaitReason | null {
  const tasks = (input.pendingBackgroundTasks ?? []).filter((task) =>
    backgroundWorkHoldsCompletion([task]),
  );
  return tasks.length === 0 ? null : { kind: "background", count: tasks.length };
}

/**
 * The one waiting reason a thread shows, or null when nothing waits. The order
 * is what needs the owner now before what waits alone: question, approval,
 * sign-in, stopping, usage limit, subagents / another thread, load, context
 * compaction, background work. A start hold ranks by its hold kind.
 */
export function deriveThreadWait(input: ThreadWaitInput): ThreadWaitReason | null {
  return (
    questionWait(input) ??
    approvalWait(input) ??
    stoppingWait(input) ??
    limitWait(input) ??
    subagentWait(input) ??
    otherThreadWait(input) ??
    startHoldWait(input) ??
    backgroundWait(input)
  );
}
