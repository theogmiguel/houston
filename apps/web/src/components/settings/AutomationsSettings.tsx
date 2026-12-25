import { SettingsPageContainer } from "./settingsLayout";
import { ScheduledTasksSection } from "./ScheduledTasksSettings";
import type { AutomationsSearch } from "./automationsSettings.logic";
import { WorkflowsSection } from "../workflows/WorkflowsSettings";

/**
 * Settings → Automations: what runs on its own, as two sections. Scheduled tasks start a prompt in
 * a thread on a schedule; workflows are approved scripts that start on their triggers or from an
 * agent.
 */
export function AutomationsSettings({
  environmentId,
  taskId,
  workflowFile,
  workflowRun,
}: AutomationsSearch) {
  return (
    <SettingsPageContainer>
      <ScheduledTasksSection
        {...(environmentId === undefined ? {} : { environmentId })}
        taskId={taskId}
      />
      <WorkflowsSection
        {...(workflowFile === undefined ? {} : { workflowFile })}
        {...(workflowRun === undefined ? {} : { workflowRun })}
      />
    </SettingsPageContainer>
  );
}
