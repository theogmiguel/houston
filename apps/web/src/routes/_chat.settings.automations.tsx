import { createFileRoute } from "@tanstack/react-router";

import { AutomationsSettings } from "../components/settings/AutomationsSettings";
import { validateAutomationsSearch } from "../components/settings/automationsSettings.logic";

function SettingsAutomationsRoute() {
  const target = Route.useSearch();
  return <AutomationsSettings {...target} />;
}

export const Route = createFileRoute("/_chat/settings/automations")({
  validateSearch: validateAutomationsSearch,
  component: SettingsAutomationsRoute,
});
