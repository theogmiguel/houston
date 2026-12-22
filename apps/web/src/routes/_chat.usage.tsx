import { createFileRoute } from "@tanstack/react-router";

import { AppRouteModal } from "../components/AppRouteModal";
import { UsagePage } from "../components/usage/UsagePage";

function UsageRoute() {
  return (
    <AppRouteModal label="Usage" fullscreen>
      <UsagePage />
    </AppRouteModal>
  );
}

export const Route = createFileRoute("/_chat/usage")({
  component: UsageRoute,
});
