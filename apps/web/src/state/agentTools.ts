import { WS_METHODS } from "@houston-app/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@houston-app/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/**
 * The MCP servers and skills a project's sessions get, resolved by the server.
 * Skills come from each provider's own scan, so a project's folder is read too.
 * `tools.list` is client-guarded, so it is a command rather than a query atom.
 */
export const agentToolsList = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:agent-tools:list",
  tag: WS_METHODS.toolsList,
});

/** Each enabled server's live state. A probe spawns a child or opens a socket, so it is cached. */
export const agentToolsStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:agent-tools:status",
  tag: WS_METHODS.houstonAgentToolsStatus,
  staleTimeMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

export const agentToolsProbe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:agent-tools:probe",
  tag: WS_METHODS.houstonAgentToolsProbe,
});

/** Servers each provider loads from its own config; names only, never values. */
export const agentToolsDiscoverNative = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:agent-tools:discover-native",
  tag: WS_METHODS.houstonAgentToolsDiscoverNative,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
});

export const agentToolsRules = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:agent-tools:rules",
  tag: WS_METHODS.houstonAgentToolsRules,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
});

export const agentToolsPlugins = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:agent-tools:plugins",
  tag: WS_METHODS.houstonAgentToolsPlugins,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
});
