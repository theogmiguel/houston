import type { LaunchAutoPullOutcome, WorktreeSetupSnapshot } from "@houston-app/contracts";

export interface PullOutcomeText {
  /** The card header for the outcome. */
  readonly header: string;
  /** The pull row's trailing detail. */
  readonly detail: string;
}

const PULL_OUTCOME_TEXT: Readonly<Record<LaunchAutoPullOutcome, PullOutcomeText>> = {
  pulled: { header: "Checkout updated", detail: "Merged the latest changes" },
  "up-to-date": { header: "Checkout up to date", detail: "Already up to date" },
  "skipped:disabled": { header: "Checkout not updated", detail: "Automatic pull is off" },
  "skipped:not-a-repository": { header: "Checkout not updated", detail: "Not a Git repository" },
  "skipped:not-on-default-branch": {
    header: "Checkout not updated",
    detail: "Not on the default branch",
  },
  "skipped:no-upstream": { header: "Checkout not updated", detail: "No upstream branch" },
  "skipped:working-tree-changes": {
    header: "Checkout not updated",
    detail: "Uncommitted changes",
  },
  "skipped:local-commits-ahead": {
    header: "Checkout not updated",
    detail: "Local commits ahead",
  },
  failed: { header: "Checkout not updated", detail: "The update failed" },
  "timed-out": { header: "Checkout not updated", detail: "The update timed out" },
};

export const PULL_RUNNING_HEADER = "Updating checkout…";
export const PULL_CANCELLED_HEADER = "Checkout update cancelled";

/** One mapping from the wire outcome to the text the card renders with `t()`. */
export function pullOutcomeText(outcome: LaunchAutoPullOutcome): PullOutcomeText {
  return PULL_OUTCOME_TEXT[outcome];
}

/** The pull row's detail key, or null while it has no outcome yet. */
export function pullStageDetailText(detail: string | null): string | null {
  return detail !== null && detail in PULL_OUTCOME_TEXT
    ? PULL_OUTCOME_TEXT[detail as LaunchAutoPullOutcome].detail
    : null;
}

/** The card header for a snapshot carrying a pull stage, or null for a worktree setup. */
export function pullSetupHeader(snapshot: WorktreeSetupSnapshot): string | null {
  const stage = snapshot.stages.find((candidate) => candidate.id === "pull");
  if (!stage) return null;
  switch (stage.status) {
    case "running":
    case "pending":
      return PULL_RUNNING_HEADER;
    case "done":
      return stage.detail === "up-to-date" ? "Checkout up to date" : "Checkout updated";
    case "skipped":
      return PULL_CANCELLED_HEADER;
    case "warning":
    case "failed":
      return "Checkout not updated";
  }
}

export function hasPullStage(snapshot: WorktreeSetupSnapshot | null): boolean {
  return snapshot?.stages.some((stage) => stage.id === "pull") ?? false;
}

/**
 * The snapshot held across a gap in the live stream. A newer snapshot wins unless the held one
 * is further along; a null (the server's retention ended) drops only a held pull snapshot, so a
 * worktree setup keeps its existing hold.
 */
export function resolveHeldWorktreeSetup(input: {
  readonly held: WorktreeSetupSnapshot | null;
  readonly latest: WorktreeSetupSnapshot | null | undefined;
  readonly routeChanged: boolean;
}): WorktreeSetupSnapshot | null {
  if (input.routeChanged) return null;
  if (input.latest) {
    return input.held?.threadId === input.latest.threadId &&
      input.held.sequence > input.latest.sequence
      ? input.held
      : input.latest;
  }
  if (input.latest === null && hasPullStage(input.held)) return null;
  return input.held;
}

export function resolveVisibleWorktreeSetup(input: {
  live: WorktreeSetupSnapshot | null;
  recorded: WorktreeSetupSnapshot | null;
  turnStarted: boolean;
  followUpSent: boolean;
}): WorktreeSetupSnapshot | null {
  const snapshot =
    input.live && (!input.recorded || input.live.sequence >= input.recorded.sequence)
      ? input.live
      : input.recorded;
  if (!snapshot) return null;
  if (snapshot.phase === "running") return snapshot;
  if (input.followUpSent) return null;
  if (snapshot.phase !== "done") return snapshot;
  if (!input.turnStarted) return snapshot;
  // A launch pull is kept after the turn starts until a follow-up or the server's retention ends.
  if (hasPullStage(snapshot)) return snapshot;
  return snapshot.stages.some((stage) => stage.status === "failed") ? snapshot : null;
}

export function worktreeSetupAgentStarted(snapshot: WorktreeSetupSnapshot): boolean {
  return snapshot.stages.some((stage) => stage.id === "agent" && stage.status === "done");
}
