import { createFileRoute } from "@tanstack/react-router";

import { ThemeGallerySettings } from "../components/settings/ThemeGallerySettings";

export const Route = createFileRoute("/_chat/settings/theme")({ component: ThemeGallerySettings });
