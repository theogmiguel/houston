import type { PullRequestCheck, PullRequestState } from "@houston-app/contracts";

import type { resolvePullRequestPrimaryControl } from "./pullRequestDetail.logic";

export type PullRequestNextStepKind =
  | "merged"
  | "closed"
  | "conflicts"
  | "stale-checks"
  | "approval-needed"
  | "failing"
  | "changes-requested"
  | "draft"
  | "queued"
  | "running"
  | "ready"
  | "open";

/** Where the pull request stands, in the order a reader has to deal with it. */
export function pullRequestNextStep(input: {
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly conflicting: boolean;
  readonly checksStale: boolean;
  readonly approvalsRequired: number;
  readonly checks: ReadonlyArray<Pick<PullRequestCheck, "status">>;
  readonly changesRequested: boolean;
  readonly queued: boolean;
  readonly primaryAction: ReturnType<typeof resolvePullRequestPrimaryControl> | null;
}): PullRequestNextStepKind {
  if (input.state === "merged") return "merged";
  if (input.state === "closed") return "closed";
  if (input.conflicting) return "conflicts";
  if (input.checksStale) return "stale-checks";
  if (input.approvalsRequired > 0) return "approval-needed";
  if (input.checks.some((check) => check.status === "failure" || check.status === "cancelled")) {
    return "failing";
  }
  if (input.changesRequested) return "changes-requested";
  if (input.isDraft) return "draft";
  if (input.queued) return "queued";
  if (input.checks.some((check) => check.status === "pending")) return "running";
  return input.primaryAction === "merge" ? "ready" : "open";
}

/** How long a check ran, or null where the host does not time it. */
export function pullRequestCheckDuration(
  check: Pick<PullRequestCheck, "startedAt" | "completedAt">,
): string | null {
  if (check.startedAt === undefined || check.completedAt === undefined) return null;
  const seconds = Math.round(
    (new Date(check.completedAt).getTime() - new Date(check.startedAt).getTime()) / 1000,
  );
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
