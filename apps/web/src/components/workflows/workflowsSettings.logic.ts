import type {
  HoustonWorkflowFileApproval,
  WorkflowRun,
  WorkflowSummary,
} from "@houston-app/contracts";

export interface WorkflowsSettingsSearch {
  /** A workflow file to open for review, as a link from Needs you gives it. */
  readonly workflowFile?: string;
  /** A run to open over the page, such as one of a file's recent runs. */
  readonly workflowRun?: string;
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export function validateWorkflowsSettingsSearch(
  search: Record<string, unknown>,
): WorkflowsSettingsSearch {
  const workflowFile = nonEmpty(search.workflowFile);
  const workflowRun = nonEmpty(search.workflowRun);
  return {
    ...(workflowFile === undefined ? {} : { workflowFile }),
    ...(workflowRun === undefined ? {} : { workflowRun }),
  };
}

export type WorkflowFileState = HoustonWorkflowFileApproval["state"];

export const WORKFLOW_FILE_STATE_LABEL: Readonly<Record<WorkflowFileState, string>> = {
  approved: "Approved",
  changed: "Changed, needs review",
  pending: "Not approved",
  revoked: "Approval revoked",
};

export type FileBadgeVariant = "success" | "warning" | "outline" | "error";

/**
 * What a file's badge says. A switched-off file runs nothing, so a green "Approved" would be
 * wrong for it; a file with no approval on record says so whatever its switch is.
 */
export function fileBadge(file: { readonly state: WorkflowFileState; readonly enabled: boolean }): {
  readonly label: string;
  readonly variant: FileBadgeVariant;
} {
  if (file.state === "pending") return { label: "Not approved", variant: "outline" };
  if (file.state === "revoked") return { label: "Approval revoked", variant: "error" };
  if (!file.enabled) return { label: "Off", variant: "outline" };
  return file.state === "changed"
    ? { label: WORKFLOW_FILE_STATE_LABEL.changed, variant: "warning" }
    : { label: WORKFLOW_FILE_STATE_LABEL.approved, variant: "success" };
}

/** Whether an approval is on record: its version can run, so it can be revoked and switched. */
export function hasApproval(state: WorkflowFileState): boolean {
  return state === "approved" || state === "changed";
}

/** The line under a file's name: what starts it, and what a change means for what runs. */
export function fileDescription(
  file: { readonly state: WorkflowFileState; readonly enabled: boolean },
  triggers: ReadonlyArray<string>,
): string {
  const started = triggers.length === 0 ? "Started by hand or by an agent." : triggers.join(" · ");
  if (file.state === "changed") {
    const sentence = started.endsWith(".") ? started : `${started}.`;
    return file.enabled
      ? `${sentence} The version you approved keeps running until you review the change.`
      : `${sentence} Changed since you approved it.`;
  }
  return started;
}

/** The runs of the workflows a file defines, newest first, and at most `limit` of them. */
export function recentRunsOfFile(
  definedWorkflows: ReadonlyArray<string>,
  runs: ReadonlyArray<WorkflowRun>,
  limit: number,
): ReadonlyArray<WorkflowRun> {
  const names = new Set(definedWorkflows.map((entry) => entry.split("@")[0]));
  return runs
    .filter((run) => names.has(run.workflow))
    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit);
}

/** The triggers of the workflows a file defines, in words; a file only started by hand has none. */
export function fileTriggers(
  definedWorkflows: ReadonlyArray<string>,
  summaries: ReadonlyArray<WorkflowSummary>,
): ReadonlyArray<string> {
  const names = new Set(definedWorkflows.map((entry) => entry.split("@")[0]));
  return [...new Set(summaries.filter((s) => names.has(s.name)).flatMap((s) => s.triggers))];
}

/** Whether the file's current text is what a person still has to decide on. */
export function needsReview(state: WorkflowFileState): boolean {
  return state !== "approved";
}
