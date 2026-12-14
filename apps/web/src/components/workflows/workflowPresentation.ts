import type { WorkflowRun, WorkflowStep, WorkflowWaitKind } from "@houston-app/contracts";

import type { ThreadStatusKind } from "../ui/thread-state-glyph";

/** The status mark a run draws: the app's one status vocabulary, never a new glyph. */
export function runStatusKind(run: WorkflowRun): ThreadStatusKind {
  switch (run.status) {
    case "running":
      return "running";
    case "waiting":
      return run.progress?.step?.kind === "ask" ? "input" : "waiting";
    case "paused":
      return "needs";
    case "completed":
      return "ready";
    default:
      return "closed";
  }
}

export function stepStatusKind(step: WorkflowStep): ThreadStatusKind {
  if (step.status === "failed") return "failed";
  if (step.status === "completed") return "ready";
  switch (step.kind) {
    case "ask":
      return "input";
    case "wait":
    case "sleep":
    case "queue":
      return "waiting";
    default:
      return "running";
  }
}

/** One lowercase word for a run's state; a retired run says so before anything else. */
export function runStatusWord(run: WorkflowRun): string {
  if (run.retired) return "retired";
  if (run.status === "waiting") return run.progress?.step?.kind === "ask" ? "asking" : "waiting";
  return run.status;
}

export function runIsEnded(run: WorkflowRun): boolean {
  return (
    run.status === "completed" ||
    run.status === "cancelled" ||
    run.status === "stopped" ||
    run.status === "skipped"
  );
}

/** `148k` for 148 000: budgets read as a share, so one significant unit is enough. */
export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(count);
}

/** `1h 48m` or `18m`, for a countdown. */
export function formatCountdown(targetIso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.round((Date.parse(targetIso) - nowMs) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}

/** What a step is, in the words a person uses: a wait says what it waits on. */
export function describeStepKind(step: Pick<WorkflowStep, "kind" | "waitKind">): string {
  if (step.kind !== "wait" && !(step.kind === "step" && step.waitKind !== undefined)) {
    return step.kind;
  }
  return step.waitKind === undefined ? "wait" : `wait · ${describeWaitKind(step.waitKind)}`;
}

function describeWaitKind(kind: WorkflowWaitKind): string {
  switch (kind) {
    case "pullRequest":
      return "pull request";
    case "fs":
      return "file";
    case "mergeQueue":
      return "merge queue";
    case "signal":
      return "signal";
    case "workflow":
      return "workflow";
    default:
      return kind;
  }
}

/** Permission strings as a sentence; an unknown string reads raw and `computed` assumes the most. */
export function describePermission(permission: string): string {
  switch (permission) {
    case "threads:send":
      return "Send messages to threads it did not start";
    case "threads:interrupt":
      return "Interrupt threads it did not start";
    case "mergeQueue:enqueue":
      return "Put pull requests in the merge queue";
    case "computed":
      return "Not spelled out in the file: assume the most";
    default:
      if (permission === "starts:computed") return "Start workflows it does not name";
      if (permission.startsWith("starts:")) return `Start the workflow ${permission.slice(7)}`;
      return permission;
  }
}

export function describeRuntimeMode(mode: string): string {
  switch (mode) {
    case "read-only":
      return "Agents run read-only";
    case "approval-required":
      return "Agents ask before acting";
    case "auto-accept-edits":
      return "Agents edit without asking";
    case "auto":
      return "Agents act without asking";
    case "full-access":
      return "Agents run with full access";
    case "computed":
      return "Mode chosen at run time: assume full access";
    default:
      return mode;
  }
}

/** What leaves the machine, in words: the file's text can only say these. */
export function describeOffMachine(item: string): string {
  switch (item) {
    case "webhook":
      return "Serves a web address anything can post to";
    case "github:write":
      return "Comments on, creates or changes GitHub issues and pull requests";
    case "mergeQueue":
      return "Puts pull requests in line to land";
    case "computed":
      return "Not spelled out in the file: assume it reaches outside";
    default:
      return item;
  }
}
