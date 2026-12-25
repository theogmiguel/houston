import type {
  HoustonWorkflowOffMachine,
  WorkflowRun,
  WorkflowStep,
  WorkflowWaitKind,
} from "@houston-app/contracts";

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

const OFF_MACHINE_WORDS: Record<HoustonWorkflowOffMachine, string> = {
  webhook: "Serves a web address anything can post to",
  "github:write": "Comments on, creates or changes GitHub issues and pull requests",
  mergeQueue: "Puts pull requests in line to land",
  network: "Opens network connections to other machines",
  processes: "Starts other programs on this machine",
  computed: "Not spelled out in the file: assume it reaches outside",
};

const isOffMachine = (item: string): item is HoustonWorkflowOffMachine =>
  Object.hasOwn(OFF_MACHINE_WORDS, item);

/**
 * What leaves the machine, in words: the file's text can only say these. A value a newer server
 * adds is shown as it is spelled.
 */
export function describeOffMachine(item: string): string {
  return isOffMachine(item) ? OFF_MACHINE_WORDS[item] : item;
}

/** One row of the Needs-you list is one machine's need: the same file and hash can wait on two. */
export function workflowNeedRowKey(environmentId: string, needKey: string): string {
  return `${environmentId}\u0000${needKey}`;
}

/** A failure's own message when it has one; a tagged error prints its tag before it otherwise. */
export function failureMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message } = error;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(error);
}

const REQUEST_GONE = /No approval of .* is waiting|replaced by a newer|was withdrawn/;
const FILE_MOVED_ON = /changed since it was asked for|is now [0-9a-f]+, not the/;

/**
 * What a person reads when approving fails. A request that is gone, replaced or outdated is the
 * agent's to ask again; the server's own wording for it points at a terminal command.
 */
export function approvalFailureText(message: string): string {
  if (REQUEST_GONE.test(message)) {
    return "This request expired, was replaced or was withdrawn. Ask the agent to request the approval again.";
  }
  if (FILE_MOVED_ON.test(message)) {
    return "The file changed since the agent asked. Ask it to request the approval again.";
  }
  return message;
}

/** Why the approve and deny buttons are off for a session without the terminal scope. */
export const NO_APPROVE_SCOPE_REASON =
  "This session cannot approve or deny workflows: that needs terminal access, which it does not have. Use the Houston app on the machine itself.";
