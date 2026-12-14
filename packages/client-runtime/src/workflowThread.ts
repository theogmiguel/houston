import type {
  HoustonWorkflowApprovalRequest,
  HoustonWorkflowApprovals,
  HoustonWorkflowFileApproval,
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunsSnapshot,
  WorkflowStep,
} from "@houston-app/contracts";

import { agentStatusesSummary } from "./state/subagentRuntime.ts";

/** An approval request an agent made from this thread, still waiting on a person. */
export interface ThreadWorkflowApproval {
  readonly kind: "approval";
  readonly id: string;
  /** When the agent asked: where the card sits among the thread's rows. */
  readonly createdAt: string;
  readonly approval: HoustonWorkflowFileApproval;
  readonly request: HoustonWorkflowApprovalRequest;
}

/** A run the thread's agent started, drawn as a child of the thread. */
export interface ThreadWorkflowRun {
  readonly kind: "run";
  readonly id: string;
  readonly createdAt: string;
  readonly run: WorkflowRun;
}

export type ThreadWorkflowItem = ThreadWorkflowApproval | ThreadWorkflowRun;

/**
 * Every request a person can still confirm: one that is past `expiresAt` is gone from the server's
 * point of view too, so it is not offered here while the next list is on its way.
 */
export function openApprovalRequests(
  approvals: HoustonWorkflowApprovals | null,
  nowMs: number,
): ReadonlyArray<{
  readonly approval: HoustonWorkflowFileApproval;
  readonly request: HoustonWorkflowApprovalRequest;
}> {
  if (approvals === null) return [];
  return approvals.files.flatMap((approval) => {
    const request = approval.pendingRequest;
    return request !== null && Date.parse(request.expiresAt) > nowMs ? [{ approval, request }] : [];
  });
}

/** The requests and runs that belong in one thread's timeline, in the order they happened. */
export function threadWorkflowItems(input: {
  readonly threadId: string;
  readonly approvals: HoustonWorkflowApprovals | null;
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly nowMs: number;
}): ReadonlyArray<ThreadWorkflowItem> {
  const approvals = openApprovalRequests(input.approvals, input.nowMs)
    .filter(({ request }) => request.requestedBy === input.threadId)
    .map(({ approval, request }): ThreadWorkflowItem => ({
      kind: "approval",
      id: `workflow-approval:${approval.name}:${request.hash}`,
      createdAt: request.requestedAt,
      approval,
      request,
    }));
  const runs = input.runs
    .filter((run) => run.originThreadId === input.threadId)
    .map((run): ThreadWorkflowItem => ({
      kind: "run",
      id: `workflow-run:${run.runId}`,
      createdAt: run.startedAt,
      run,
    }));
  return [...approvals, ...runs].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
}

/** How a run's agents stand, such as "3 agents · 1 working · 2 done"; null before any agent starts. */
export function workflowRunAgentsSummary(
  steps: ReadonlyArray<Pick<WorkflowStep, "kind" | "status">>,
): string | null {
  return agentStatusesSummary(
    steps
      .filter((step) => step.kind === "agent")
      .map((step) =>
        step.status === "running" ? "running" : step.status === "failed" ? "failed" : "completed",
      ),
  );
}

/** A run that waits on a person: an open question, or a run a failing step paused. */
export type WorkflowNeed =
  | {
      readonly kind: "approval";
      readonly key: string;
      readonly approval: HoustonWorkflowFileApproval;
      readonly request: HoustonWorkflowApprovalRequest;
      readonly threadId: string | null;
    }
  | {
      readonly kind: "question";
      readonly key: string;
      readonly question: WorkflowQuestion;
      readonly run: WorkflowRun | null;
      readonly threadId: string | null;
    }
  | {
      readonly kind: "paused";
      readonly key: string;
      readonly run: WorkflowRun;
      readonly threadId: string | null;
    };

/**
 * What workflows wait on a person for, oldest first: approval requests, questions runs asked, and
 * runs a failing step paused. `threadId` is the thread whose agent started it, where it opens.
 */
export function deriveWorkflowNeeds(input: {
  readonly approvals: HoustonWorkflowApprovals | null;
  readonly snapshot: Pick<WorkflowRunsSnapshot, "runs" | "questions"> | null;
  readonly nowMs: number;
}): ReadonlyArray<WorkflowNeed> {
  const runs = new Map((input.snapshot?.runs ?? []).map((run) => [run.runId, run] as const));
  const dated: Array<{ readonly at: string; readonly need: WorkflowNeed }> = [];
  for (const { approval, request } of openApprovalRequests(input.approvals, input.nowMs)) {
    dated.push({
      at: request.requestedAt,
      need: {
        kind: "approval",
        key: `approval:${approval.name}:${request.hash}`,
        approval,
        request,
        threadId: request.requestedBy,
      },
    });
  }
  for (const question of input.snapshot?.questions ?? []) {
    const run = runs.get(question.runId) ?? null;
    dated.push({
      at: question.askedAt,
      need: {
        kind: "question",
        key: `question:${question.runId}:${question.name}`,
        question,
        run,
        threadId: run?.originThreadId ?? null,
      },
    });
  }
  for (const run of runs.values()) {
    if (run.status !== "paused") continue;
    dated.push({
      at: run.updatedAt,
      need: {
        kind: "paused",
        key: `paused:${run.runId}`,
        run,
        threadId: run.originThreadId ?? null,
      },
    });
  }
  return [...dated].sort((a, b) => a.at.localeCompare(b.at)).map((entry) => entry.need);
}

const HTTP_URL = /^https?:\/\//;

/** Workflow text is written by whoever wrote the file, so a card never draws more of it than this. */
export const WORKFLOW_QUESTION_TEXT_MAX = 240;

export interface WorkflowQuestionChoice {
  readonly id: string;
  readonly description: string | null;
  /** The answer is refused without a reason, so the card asks for one first. */
  readonly requireReason: boolean;
}

/** What `ask` was given, as a card draws it: anything missing or of another shape is left out. */
export interface WorkflowQuestionView {
  readonly title: string;
  readonly choices: ReadonlyArray<WorkflowQuestionChoice>;
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
}

const bounded = (text: string): string =>
  text.length <= WORKFLOW_QUESTION_TEXT_MAX
    ? text
    : `${text.slice(0, WORKFLOW_QUESTION_TEXT_MAX - 1)}…`;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export function readWorkflowQuestion(question: WorkflowQuestion): WorkflowQuestionView {
  const request = record(question.request) ?? {};
  const details = new Map(
    (Array.isArray(request.choiceDetails) ? request.choiceDetails : []).flatMap((entry) => {
      const detail = record(entry);
      return typeof detail?.value === "string" ? [[detail.value, detail] as const] : [];
    }),
  );
  const choices = (Array.isArray(request.choices) ? request.choices : []).flatMap(
    (choice): WorkflowQuestionChoice[] => {
      if (typeof choice !== "string") return [];
      const detail = details.get(choice);
      return [
        {
          id: choice,
          description: typeof detail?.description === "string" ? bounded(detail.description) : null,
          requireReason: detail?.requireReason === true,
        },
      ];
    },
  );
  const links = (Array.isArray(request.links) ? request.links : []).flatMap((entry) => {
    const link = record(entry);
    return typeof link?.label === "string" &&
      typeof link.url === "string" &&
      HTTP_URL.test(link.url)
      ? [{ label: bounded(link.label), url: link.url }]
      : [];
  });
  return {
    title: bounded(typeof request.title === "string" ? request.title : question.name),
    choices,
    links,
  };
}
