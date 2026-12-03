import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  ExecutionEnvironmentDescriptor,
  McpServerName,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  SecretRef,
  ServerSettings,
  ServerSettingsPatch,
  TrimmedNonEmptyString,
} from "@houston-app/contracts";
import {
  PEER_LINK_CLIENT_PAIRING_TOOL,
  PeerLinkClientPairingToolInput,
  PeerLinkClientPairingToolResult,
} from "@houston-app/contracts/houston/peerLinkPairing";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { HoustonReadOnlyThreads } from "../../../houston/sideThreads.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreferenceFields = {
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    EnvironmentAuth.EnvironmentAuth,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
  ],
};
const EnvironmentReadTool = Tool.make("houston_environment_read", {
  ...shared,
  description:
    "Read this server's identity and preferences. Providers and models: `orchestrator_capabilities`.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const EnvironmentPreferencesTool = Tool.make("houston_environment_preferences_update", {
  ...shared,
  description:
    "Update environment-wide preferences. Live full-access or default caller thread only. Omitted fields are unchanged; `customInstructions: ''` clears it.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    enableProviderUpdateChecks: ServerSettingsPatch.fields.enableProviderUpdateChecks,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
  }),
  success: Schema.Struct(PreferenceFields),
}).annotate(Tool.Destructive, true);
const PeerLinkClientPairingTool = Tool.make(PEER_LINK_CLIENT_PAIRING_TOOL, {
  ...shared,
  description:
    "Mint a one-time pairing credential for a client of the environment that links here, restricted to the scopes that client already holds. Full-access link sessions only.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...PeerLinkClientPairingToolInput.fields,
  }),
  success: PeerLinkClientPairingToolResult,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessLinkedSession);

// A secret is never a plain value: settings.json holds plain values as written.
const McpValueRead = Schema.Union([Schema.String, Schema.Struct({ stored: Schema.Boolean })]);
const McpValueWrite = Schema.Union([
  Schema.String,
  Schema.Struct({ secretRef: SecretRef, prefix: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ stored: Schema.Literal(true) }),
]);
const mcpServerFields = <Value extends Schema.Top>(value: Value) =>
  Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean),
    command: Schema.optionalKey(TrimmedNonEmptyString),
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    env: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
    url: Schema.optionalKey(TrimmedNonEmptyString),
    headers: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
  });
const mcpShared = {
  ...shared,
  dependencies: [
    ...shared.dependencies,
    SecretRequests.SecretRequests,
    Project.ProjectService,
    HoustonReadOnlyThreads,
  ],
};
const McpServersReadTool = Tool.make("houston_mcp_servers_read", {
  ...mcpShared,
  description:
    "List the MCP servers this environment gives agents, or with `projectId` that project's own entries. A secret shows as `{ stored }`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    servers: Schema.Record(McpServerName, mcpServerFields(McpValueRead)),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const McpServerUpdateTool = Tool.make("houston_mcp_server_update", {
  ...mcpShared,
  description:
    "Add, replace or remove (`server: null`) an MCP server this environment gives agents. Live full-access or default caller only. `command` (+ `args`, `env`) or `url` (+ `headers`). Values are saved as written, so a secret is `${ENV_VAR}`, `{ secretRef, prefix? }` from `request_secret`, or `{ stored: true }` to keep one. With `projectId`, that project only; there `{ enabled }` alone switches the environment's server.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    name: McpServerName,
    server: Schema.NullOr(mcpServerFields(McpValueWrite)),
  }),
  success: Schema.Struct({
    servers: Schema.Record(McpServerName, mcpServerFields(McpValueRead)),
  }),
}).annotate(Tool.Destructive, true);

export const EnvironmentToolkit = Toolkit.make(
  EnvironmentReadTool,
  EnvironmentPreferencesTool,
  PeerLinkClientPairingTool,
  McpServersReadTool,
  McpServerUpdateTool,
);
