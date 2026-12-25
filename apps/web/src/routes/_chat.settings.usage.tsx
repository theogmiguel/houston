import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/settings/usage")({
  beforeLoad: ({ location }) => {
    throw redirect({ to: "/usage", hash: location.hash, replace: true });
  },
});
