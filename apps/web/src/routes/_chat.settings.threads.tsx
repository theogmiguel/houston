import { createFileRoute } from "@tanstack/react-router";

import { ThreadsTab } from "../components/settings/tabs/threads/ThreadsTab";

export const Route = createFileRoute("/_chat/settings/threads")({ component: ThreadsTab });
