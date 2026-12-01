import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString, TrimmedString } from "../baseSchemas.ts";

/** Every provider Houston ships, keyed by its driver kind, so the page can name one it cannot serve. */
export const HoustonAgentToolsProvider = Schema.Literals([
  "claudeAgent",
  "codex",
  "antigravity",
  "cursor",
  "grok",
  "fx",
  "kiro",
  "muse",
  "pi",
  "opencode",
  "acpRegistry",
]);
export type HoustonAgentToolsProvider = typeof HoustonAgentToolsProvider.Type;

/** A read that could not be served: the source is named so the page can point at it. */
export const HoustonAgentToolsNotice = Schema.Struct({
  source: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
});
export type HoustonAgentToolsNotice = typeof HoustonAgentToolsNotice.Type;

/** A bound that stopped a read; the reply names the limit, the actual value and what was asked. */
export const HoustonAgentToolsLimit = Schema.Struct({
  limit: TrimmedNonEmptyString,
  actual: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
});
export type HoustonAgentToolsLimit = typeof HoustonAgentToolsLimit.Type;

/** The providers whose own configuration Houston can read for MCP servers. */
export const HoustonNativeMcpProvider = Schema.Literals(["claudeAgent", "codex", "cursor"]);
export type HoustonNativeMcpProvider = typeof HoustonNativeMcpProvider.Type;

export const HoustonNativeMcpTransport = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("stdio"),
    command: TrimmedNonEmptyString,
    args: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("http"),
    url: TrimmedNonEmptyString,
  }),
]);
export type HoustonNativeMcpTransport = typeof HoustonNativeMcpTransport.Type;

/**
 * One server a provider loads from its own configuration. Environment variables and headers are
 * only ever named, never valued: those files hold credentials Houston must not return.
 */
export const HoustonNativeMcpServer = Schema.Struct({
  provider: HoustonNativeMcpProvider,
  name: TrimmedNonEmptyString,
  transport: HoustonNativeMcpTransport,
  sourcePath: TrimmedNonEmptyString,
  envVarNames: Schema.Array(TrimmedNonEmptyString),
  headerNames: Schema.Array(TrimmedNonEmptyString),
});
export type HoustonNativeMcpServer = typeof HoustonNativeMcpServer.Type;

export const HoustonAgentToolsDiscoverNativeInput = Schema.Struct({
  /** The project whose own configuration is read, in addition to the user's. */
  cwd: Schema.optional(TrimmedString),
});
export type HoustonAgentToolsDiscoverNativeInput = typeof HoustonAgentToolsDiscoverNativeInput.Type;

export const HoustonAgentToolsDiscoverNativeResult = Schema.Struct({
  servers: Schema.Array(HoustonNativeMcpServer),
  errors: Schema.Array(HoustonAgentToolsNotice),
  limits: Schema.Array(HoustonAgentToolsLimit),
});
export type HoustonAgentToolsDiscoverNativeResult =
  typeof HoustonAgentToolsDiscoverNativeResult.Type;

export const HoustonRuleFileScope = Schema.Literals(["user", "project"]);
export type HoustonRuleFileScope = typeof HoustonRuleFileScope.Type;

/** What one instruction file looks like on disk. Contents are never returned. */
export const HoustonRuleFile = Schema.Struct({
  scope: HoustonRuleFileScope,
  path: TrimmedNonEmptyString,
  exists: Schema.Boolean,
  /** Bytes on disk when the file exists; null otherwise. */
  sizeBytes: Schema.NullOr(Schema.Number),
});
export type HoustonRuleFile = typeof HoustonRuleFile.Type;

export const HoustonProviderRuleFiles = Schema.Struct({
  provider: HoustonAgentToolsProvider,
  files: Schema.Array(HoustonRuleFile),
  /** Set when Houston knows the provider reads no instruction file of its own. */
  note: Schema.optional(TrimmedNonEmptyString),
});
export type HoustonProviderRuleFiles = typeof HoustonProviderRuleFiles.Type;

export const HoustonAgentToolsRulesInput = Schema.Struct({
  cwd: Schema.optional(TrimmedString),
});
export type HoustonAgentToolsRulesInput = typeof HoustonAgentToolsRulesInput.Type;

export const HoustonAgentToolsRulesResult = Schema.Struct({
  providers: Schema.Array(HoustonProviderRuleFiles),
  errors: Schema.Array(HoustonAgentToolsNotice),
  limits: Schema.Array(HoustonAgentToolsLimit),
});
export type HoustonAgentToolsRulesResult = typeof HoustonAgentToolsRulesResult.Type;

/** Counts of what a plugin adds, when the plugin's manifest or folders make that cheap. */
export const HoustonPluginContributions = Schema.Struct({
  skills: Schema.optional(Schema.Number),
  mcpServers: Schema.optional(Schema.Number),
  commands: Schema.optional(Schema.Number),
  agents: Schema.optional(Schema.Number),
});
export type HoustonPluginContributions = typeof HoustonPluginContributions.Type;

export const HoustonInstalledPlugin = Schema.Struct({
  provider: HoustonAgentToolsProvider,
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** Null when the provider records no on/off state Houston can read. */
  enabled: Schema.NullOr(Schema.Boolean),
  contributions: Schema.optional(HoustonPluginContributions),
});
export type HoustonInstalledPlugin = typeof HoustonInstalledPlugin.Type;

export const HoustonAgentToolsPluginsInput = Schema.Struct({});
export type HoustonAgentToolsPluginsInput = typeof HoustonAgentToolsPluginsInput.Type;

export const HoustonAgentToolsPluginsResult = Schema.Struct({
  plugins: Schema.Array(HoustonInstalledPlugin),
  /** Providers Houston ships that have no plugin store to read, named by display name. */
  unsupportedProviders: Schema.Array(TrimmedNonEmptyString),
  errors: Schema.Array(HoustonAgentToolsNotice),
  limits: Schema.Array(HoustonAgentToolsLimit),
});
export type HoustonAgentToolsPluginsResult = typeof HoustonAgentToolsPluginsResult.Type;
