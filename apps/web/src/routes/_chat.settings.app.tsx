import { createFileRoute } from "@tanstack/react-router";

import { AppTab } from "../components/settings/tabs/app/AppTab";

export const Route = createFileRoute("/_chat/settings/app")({ component: AppTab });
