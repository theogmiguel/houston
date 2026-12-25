import type { EnvironmentId, ScheduledTaskId } from "@houston-app/contracts";

import { validateWorkflowsSettingsSearch } from "../workflows/workflowsSettings.logic";
import { validateScheduledTasksSearch } from "./scheduledTasksSettings.logic";

/** What the Automations page opens from its address: a scheduled task, a workflow file, a run. */
export interface AutomationsSearch {
  readonly environmentId?: EnvironmentId;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly workflowFile?: string;
  readonly workflowRun?: string;
}

export function validateAutomationsSearch(raw: Record<string, unknown>): AutomationsSearch {
  return { ...validateScheduledTasksSearch(raw), ...validateWorkflowsSettingsSearch(raw) };
}
