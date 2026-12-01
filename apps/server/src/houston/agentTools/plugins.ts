import type {
  HoustonAgentToolsLimit,
  HoustonAgentToolsNotice,
  HoustonAgentToolsPluginsResult,
  HoustonAgentToolsProvider,
  HoustonInstalledPlugin,
  HoustonPluginContributions,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { parse as parseToml } from "smol-toml";

import {
  type AgentToolsEnvironment,
  MAX_CONFIG_BYTES,
  MAX_PLUGINS,
  MAX_PLUGIN_SCAN_ENTRIES,
  decodeJsonUnknown,
  expandHome,
  isRecord,
  nonEmpty,
  readBoundedFile,
  resolveCodexHome,
} from "./support.ts";

const CLAUDE_MANIFESTS = [".claude-plugin/plugin.json", "plugin.json"];
const CODEX_MANIFESTS = [
  ".codex-plugin/plugin.json",
  "plugin.json",
  ".claude-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
];

const PROVIDER_DISPLAY_NAMES: ReadonlyArray<[HoustonAgentToolsProvider, string]> = [
  ["claudeAgent", "Claude"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
  ["cursor", "Cursor"],
  ["grok", "Grok"],
  ["fx", "fx"],
  ["kiro", "Kiro"],
  ["muse", "Muse Code"],
  ["pi", "Pi"],
  ["opencode", "OpenCode"],
  ["acpRegistry", "ACP Registry"],
];

const readJsonSource = Effect.fn("AgentTools.readJsonSource")(function* (
  environment: AgentToolsEnvironment,
  source: string,
  expected: string,
  errors: HoustonAgentToolsNotice[],
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<unknown | undefined> {
  const read = yield* readBoundedFile(environment, source);
  if (read.kind === "too-large") {
    limits.push({
      limit: "config-file-bytes",
      actual: `${read.sizeBytes} bytes`,
      message: `${source} is ${read.sizeBytes} bytes; Houston reads at most ${MAX_CONFIG_BYTES} bytes.`,
    });
    return undefined;
  }
  if (read.kind !== "text") return undefined;
  const parsed = Option.getOrUndefined(decodeJsonUnknown(read.text));
  if (parsed === undefined) {
    errors.push({ source, message: `${source} is not valid JSON; expected ${expected}.` });
    return undefined;
  }
  return parsed;
});

const countDirectoryEntries = Effect.fn("AgentTools.countDirectoryEntries")(function* (
  environment: AgentToolsEnvironment,
  directory: string,
  limit: number,
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<number | undefined> {
  const exists = yield* environment.fs.stat(directory).pipe(Effect.option);
  if (Option.isNone(exists) || exists.value.type !== "Directory") return undefined;
  const entries = yield* environment.fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  if (entries.length > limit) {
    limits.push({
      limit: "plugin-scan-entries",
      actual: `${entries.length} entries in ${directory}`,
      message: `${directory} holds ${entries.length} entries; Houston counts at most ${limit}.`,
    });
  }
  return Math.min(entries.length, limit);
});

function declaredCount(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  return isRecord(value) ? Object.keys(value).length : undefined;
}

const contributionCounts = Effect.fn("AgentTools.contributionCounts")(function* (
  environment: AgentToolsEnvironment,
  pluginRoot: string,
  manifest: Record<string, unknown> | undefined,
  chosen: {
    readonly skills?: number;
    readonly mcpServers?: number;
    readonly commands?: number;
    readonly agents?: number;
  },
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<HoustonPluginContributions | undefined> {
  const contributions: {
    skills?: number;
    mcpServers?: number;
    commands?: number;
    agents?: number;
  } = {};
  const set = (key: keyof typeof contributions, value: number | undefined) => {
    if (value !== undefined) contributions[key] = value;
  };

  set("skills", chosen.skills ?? declaredCount(manifest?.skills));
  if (contributions.skills === undefined) {
    set(
      "skills",
      yield* countDirectoryEntries(
        environment,
        environment.path.join(pluginRoot, "skills"),
        MAX_PLUGIN_SCAN_ENTRIES,
        limits,
      ),
    );
  }

  set("mcpServers", chosen.mcpServers ?? declaredCount(manifest?.mcpServers));
  if (contributions.mcpServers === undefined) {
    const mcp = yield* readJsonSource(
      environment,
      environment.path.join(pluginRoot, "mcp.json"),
      "an object with an mcpServers object",
      [],
      [],
    );
    if (isRecord(mcp)) {
      set("mcpServers", declaredCount(mcp.mcpServers) ?? Object.keys(mcp).length);
    }
  }

  set("commands", chosen.commands ?? declaredCount(manifest?.commands));
  if (contributions.commands === undefined) {
    set(
      "commands",
      yield* countDirectoryEntries(
        environment,
        environment.path.join(pluginRoot, "commands"),
        MAX_PLUGIN_SCAN_ENTRIES,
        limits,
      ),
    );
  }

  set("agents", chosen.agents ?? declaredCount(manifest?.agents));
  if (contributions.agents === undefined) {
    set(
      "agents",
      yield* countDirectoryEntries(
        environment,
        environment.path.join(pluginRoot, "agents"),
        MAX_PLUGIN_SCAN_ENTRIES,
        limits,
      ),
    );
  }

  return Object.keys(contributions).length === 0 ? undefined : contributions;
});

const readPluginManifest = Effect.fn("AgentTools.readPluginManifest")(function* (
  environment: AgentToolsEnvironment,
  pluginRoot: string,
  candidates: ReadonlyArray<string>,
  errors: HoustonAgentToolsNotice[],
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<Record<string, unknown> | undefined> {
  for (const candidate of candidates) {
    const source = environment.path.join(pluginRoot, candidate);
    const read = yield* readBoundedFile(environment, source);
    if (read.kind === "too-large") {
      limits.push({
        limit: "config-file-bytes",
        actual: `${read.sizeBytes} bytes`,
        message: `${source} is ${read.sizeBytes} bytes; Houston reads at most ${MAX_CONFIG_BYTES} bytes.`,
      });
      return undefined;
    }
    if (read.kind !== "text") continue;
    const parsed = Option.getOrUndefined(decodeJsonUnknown(read.text));
    if (parsed === undefined) {
      errors.push({
        source,
        message: `${source} is not valid JSON; expected a plugin manifest object.`,
      });
      return undefined;
    }
    if (!isRecord(parsed)) {
      errors.push({
        source,
        message: `${source} is not a JSON object; expected a plugin manifest object.`,
      });
      return undefined;
    }
    return parsed;
  }
  return undefined;
});

function firstInstallRoot(home: string, value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!isRecord(entry)) continue;
      const installPath = nonEmpty(entry.installPath);
      if (installPath !== undefined) return expandHome(home, installPath);
    }
    return undefined;
  }
  if (isRecord(value)) {
    const installPath = nonEmpty(value.installPath);
    if (installPath !== undefined) return expandHome(home, installPath);
  }
  return undefined;
}

const readClaudePlugins = Effect.fn("AgentTools.readClaudePlugins")(function* (
  environment: AgentToolsEnvironment,
  errors: HoustonAgentToolsNotice[],
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<HoustonInstalledPlugin[]> {
  const { path } = environment;
  const settingsPath = path.join(environment.home, ".claude", "settings.json");
  const settings = yield* readJsonSource(
    environment,
    settingsPath,
    "an object with an enabledPlugins object",
    errors,
    limits,
  );
  const enabledPlugins =
    isRecord(settings) && isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};

  const installedPath = path.join(environment.home, ".claude", "plugins", "installed_plugins.json");
  const installed = yield* readJsonSource(
    environment,
    installedPath,
    "an object with a plugins object keyed by plugin id",
    errors,
    limits,
  );
  if (installed === undefined) return [];

  const records =
    isRecord(installed) && isRecord(installed.plugins) ? installed.plugins : installed;
  if (!isRecord(records)) {
    errors.push({
      source: installedPath,
      message: `${installedPath} has no plugin records; expected a plugins object keyed by plugin id.`,
    });
    return [];
  }

  const plugins: HoustonInstalledPlugin[] = [];
  for (const [id, value] of Object.entries(records)) {
    const root = firstInstallRoot(environment.home, value);
    if (root === undefined) continue;
    const manifest = yield* readPluginManifest(environment, root, CLAUDE_MANIFESTS, errors, limits);
    const name = nonEmpty(manifest?.name) ?? id.split("@")[0] ?? id;
    const contributions = yield* contributionCounts(environment, root, manifest, {}, limits);
    plugins.push({
      provider: "claudeAgent",
      id,
      name,
      enabled: enabledPlugins[id] === true,
      ...(contributions === undefined ? {} : { contributions }),
    });
  }
  return plugins;
});

function codexPluginEnabled(
  pluginsTable: Record<string, unknown>,
  id: string,
  name: string,
): boolean {
  const entry = pluginsTable[id] ?? pluginsTable[name] ?? pluginsTable[id.split("@")[0] ?? id];
  if (isRecord(entry) && typeof entry.enabled === "boolean") return entry.enabled;
  return true;
}

const readCodexPlugins = Effect.fn("AgentTools.readCodexPlugins")(function* (
  environment: AgentToolsEnvironment,
  errors: HoustonAgentToolsNotice[],
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<HoustonInstalledPlugin[]> {
  const { path } = environment;
  const home = resolveCodexHome(environment);
  const configPath = path.join(home, "config.toml");
  const configRead = yield* readBoundedFile(environment, configPath);
  let pluginsTable: Record<string, unknown> = {};
  if (configRead.kind === "too-large") {
    limits.push({
      limit: "config-file-bytes",
      actual: `${configRead.sizeBytes} bytes`,
      message: `${configPath} is ${configRead.sizeBytes} bytes; Houston reads at most ${MAX_CONFIG_BYTES} bytes.`,
    });
  } else if (configRead.kind === "text") {
    const parsed = yield* Effect.try(() => parseToml(configRead.text) as unknown).pipe(
      Effect.option,
    );
    if (Option.isNone(parsed)) {
      errors.push({
        source: configPath,
        message: `${configPath} is not valid TOML; expected optional [plugins.*] tables.`,
      });
    } else if (isRecord(parsed.value)) {
      pluginsTable = isRecord(parsed.value.plugins) ? parsed.value.plugins : {};
    }
  }

  // Codex keeps installed bundles in plugins/cache/<marketplace>/<plugin>/<version>/ and reads
  // enabled state from config.toml. Reading that cache is the read-only option; the app-server's
  // plugin/installed would need a live Codex process just for this list.
  const cacheRoot = path.join(home, "plugins", "cache");
  const marketplaces = yield* environment.fs
    .readDirectory(cacheRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

  const plugins: HoustonInstalledPlugin[] = [];
  const seen = new Set<string>();
  for (const marketplace of [...marketplaces].sort()) {
    if (plugins.length >= MAX_PLUGINS) break;
    const marketplaceRoot = path.join(cacheRoot, marketplace);
    const pluginNames = yield* environment.fs
      .readDirectory(marketplaceRoot)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const pluginName of [...pluginNames].sort()) {
      if (plugins.length >= MAX_PLUGINS) break;
      const pluginRoot = path.join(marketplaceRoot, pluginName);
      const versions = yield* environment.fs
        .readDirectory(pluginRoot)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const version = [...versions].sort().at(-1);
      if (version === undefined) continue;
      const id = `${pluginName}@${marketplace}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const root = path.join(pluginRoot, version);
      const manifest = yield* readPluginManifest(
        environment,
        root,
        CODEX_MANIFESTS,
        errors,
        limits,
      );
      const name = nonEmpty(manifest?.name) ?? pluginName;
      const contributions = yield* contributionCounts(environment, root, manifest, {}, limits);
      plugins.push({
        provider: "codex",
        id,
        name,
        enabled: codexPluginEnabled(pluginsTable, id, pluginName),
        ...(contributions === undefined ? {} : { contributions }),
      });
    }
  }
  return plugins;
});

/**
 * The read-only plugin list. Claude and Codex keep plugin records on disk; every other shipped
 * provider is named as unsupported rather than silently omitted.
 */
export const listInstalledPlugins = Effect.fn("AgentTools.listInstalledPlugins")(function* (
  environment: AgentToolsEnvironment,
): Effect.fn.Return<HoustonAgentToolsPluginsResult> {
  const errors: HoustonAgentToolsNotice[] = [];
  const limits: HoustonAgentToolsLimit[] = [];

  const collected = [
    ...(yield* readClaudePlugins(environment, errors, limits)),
    ...(yield* readCodexPlugins(environment, errors, limits)),
  ];

  if (collected.length > MAX_PLUGINS) {
    limits.push({
      limit: "installed-plugins",
      actual: `${collected.length} plugins`,
      message: `Installed plugins exceed ${MAX_PLUGINS}; Houston shows the first ${MAX_PLUGINS}.`,
    });
  }

  const supported = new Set<HoustonAgentToolsProvider>(["claudeAgent", "codex"]);
  const unsupportedProviders = PROVIDER_DISPLAY_NAMES.filter(
    ([provider]) => !supported.has(provider),
  ).map(([, displayName]) => displayName);

  return {
    plugins: collected.slice(0, MAX_PLUGINS),
    unsupportedProviders,
    errors,
    limits,
  };
});
