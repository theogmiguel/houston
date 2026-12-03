import { WS_METHODS } from "@houston-app/contracts";
import { createEnvironmentRpcCommand } from "@houston-app/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

// One flow per server: a second click joins the first instead of starting another.
const concurrentPerServer = {
  mode: "singleFlight" as const,
  key: ({ environmentId, input }: { environmentId: string; input: { server: string } }) =>
    JSON.stringify([environmentId, input.server]),
};

export const startMcpOAuthSignIn = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:mcp-oauth:sign-in",
  tag: WS_METHODS.houstonMcpOAuthSignIn,
  concurrency: concurrentPerServer,
});

export const completeMcpOAuthSignIn = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:mcp-oauth:complete",
  tag: WS_METHODS.houstonMcpOAuthCompleteSignIn,
  concurrency: concurrentPerServer,
});

export const readMcpOAuthStatus = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:mcp-oauth:status",
  tag: WS_METHODS.houstonMcpOAuthStatus,
});

export const signOutMcpOAuth = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:mcp-oauth:sign-out",
  tag: WS_METHODS.houstonMcpOAuthSignOut,
  concurrency: concurrentPerServer,
});
