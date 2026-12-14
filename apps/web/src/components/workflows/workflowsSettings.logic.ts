import type { HoustonWorkflowFileApproval, WorkflowSummary } from "@houston-app/contracts";

export interface WorkflowsSettingsSearch {
  /** A workflow file to open for review, as a link from Needs you gives it. */
  readonly workflowFile?: string;
}

export function validateWorkflowsSettingsSearch(
  search: Record<string, unknown>,
): WorkflowsSettingsSearch {
  return typeof search.workflowFile === "string" && search.workflowFile.length > 0
    ? { workflowFile: search.workflowFile }
    : {};
}

export type WorkflowFileState = HoustonWorkflowFileApproval["state"];

export const WORKFLOW_FILE_STATE_LABEL: Readonly<Record<WorkflowFileState, string>> = {
  approved: "Approved",
  changed: "Changed, needs review",
  pending: "Not approved",
  revoked: "Approval revoked",
};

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
