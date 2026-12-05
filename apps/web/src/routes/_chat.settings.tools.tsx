import { createFileRoute } from "@tanstack/react-router";

import { AgentToolsSettingsPanel } from "../components/settings/AgentToolsSettings";

export const Route = createFileRoute("/_chat/settings/tools")({
  component: AgentToolsSettingsPanel,
});
