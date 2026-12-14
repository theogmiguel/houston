import { createFileRoute } from "@tanstack/react-router";

import { validateWorkflowsSettingsSearch } from "../components/workflows/workflowsSettings.logic";
import { WorkflowsSettings } from "../components/workflows/WorkflowsSettings";

function SettingsWorkflowsRoute() {
  const target = Route.useSearch();
  return <WorkflowsSettings {...target} />;
}

export const Route = createFileRoute("/_chat/settings/workflows")({
  validateSearch: validateWorkflowsSettingsSearch,
  component: SettingsWorkflowsRoute,
});
