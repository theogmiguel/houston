import { useNavigate } from "@tanstack/react-router";

import { useProjects } from "../../../../state/entities";
import { useEnvironmentQuery } from "../../../../state/query";
import { serverEnvironment } from "../../../../state/server";
import type { EnvironmentPresentation } from "../../../../state/environments";
import { matchesScheduledTaskScope } from "../../scheduledTasksSettings.logic";
import { ScheduledTaskRow } from "../../ScheduledTasksSettings";
import { useSettingsScope } from "../../SettingsScopeContext";
import { SettingsRow } from "../../settingsLayout";
import { LinkRow } from "../../shell/LinkRow";
import { TabSection } from "../../shell/TabSection";

/** One machine's scheduled tasks, each with its switch. Editing opens the Automations screen. */
function MachineTaskRows({ environment }: { readonly environment: EnvironmentPresentation }) {
  const { scope } = useSettingsScope();
  const navigate = useNavigate();
  const projects = useProjects();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({
      environmentId: environment.environmentId,
      input: {},
    }),
  );
  if (tasksQuery.error) {
    return (
      <SettingsRow
        title="Could not load scheduled tasks"
        status={`${environment.label}: ${tasksQuery.error}`}
        projectVisible
      />
    );
  }
  const tasks = (tasksQuery.data?.tasks ?? []).filter((task) =>
    matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
  );
  return tasks.map((task) => (
    <ScheduledTaskRow
      key={task.id}
      environmentId={environment.environmentId}
      task={task}
      projectVisible
      summary={{
        projectName: isProjectScope
          ? null
          : (projects.find(
              (project) =>
                project.environmentId === environment.environmentId &&
                project.id === task.projectId,
            )?.title ?? null),
      }}
      onEdit={() =>
        void navigate({
          to: "/settings/automations",
          search: (previous: Record<string, unknown>) => ({
            ...previous,
            environmentId: environment.environmentId,
            taskId: task.id,
          }),
        } as never)
      }
    />
  ));
}

export function AutomationsSection() {
  const { connectedEnvironments } = useSettingsScope();
  return (
    <TabSection id="automations">
      {connectedEnvironments.map((environment) => (
        <MachineTaskRows key={environment.environmentId} environment={environment} />
      ))}
      <LinkRow label="Scheduled tasks and workflows" to="/settings/automations" projectVisible />
    </TabSection>
  );
}
