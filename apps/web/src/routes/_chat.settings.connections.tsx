import { createFileRoute } from "@tanstack/react-router";

import { ConnectionsTab } from "../components/settings/tabs/connections/ConnectionsTab";

export const Route = createFileRoute("/_chat/settings/connections")({ component: ConnectionsTab });
