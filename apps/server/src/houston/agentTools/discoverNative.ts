import type {
  HoustonAgentToolsDiscoverNativeInput,
  HoustonAgentToolsDiscoverNativeResult,
  HoustonAgentToolsLimit,
  HoustonAgentToolsNotice,
  HoustonNativeMcpProvider,
  HoustonNativeMcpServer,
  HoustonNativeMcpTransport,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { parse as parseToml } from "smol-toml";

import {
  type AgentToolsEnvironment,
  MAX_CONFIG_BYTES,
  MAX_NATIVE_SERVERS,
  decodeJsonUnknown,
  isRecord,
  nonEmpty,
  readBoundedFile,
  recordKeys,
  resolveCodexHome,
  stringArray,
} from "./support.ts";

interface NativeServerDraft {
  readonly name: string;
  readonly transport: HoustonNativeMcpTransport;
  readonly envVarNames: string[];
  readonly headerNames: string[];
}

interface DraftResult {
  readonly drafts: NativeServerDraft[];
  readonly errors: string[];
}

function transportFor(raw: Record<string, unknown>): HoustonNativeMcpTransport | undefined {
  const command = nonEmpty(raw.command);
  if (command !== undefined) {
    return { kind: "stdio", command, args: stringArray(raw.args) };
  }
  const url = nonEmpty(raw.url);
  return url === undefined ? undefined : { kind: "http", url };
}

function headerNamesFor(raw: Record<string, unknown>): string[] {
  return [...new Set([...recordKeys(raw.headers), ...recordKeys(raw.http_headers)])];
}

/** Reads a `{ mcpServers: { <name>: { command | url, env, headers } } }` object. */
export function mcpServersFromRecord(record: unknown, source: string): DraftResult {
  if (!isRecord(record)) {
    return { drafts: [], errors: [`${source} does not contain a JSON object to read.`] };
  }
  const servers = record.mcpServers;
  if (servers === undefined) return { drafts: [], errors: [] };
  if (!isRecord(servers)) {
    return {
      drafts: [],
      errors: [
        `${source} has an "mcpServers" entry that is not an object; expected an object keyed by server name.`,
      ],
    };
  }
  const drafts: NativeServerDraft[] = [];
  const errors: string[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!isRecord(raw)) {
      errors.push(
        `${source} has an MCP server "${name}" that is not an object; expected command/args or url, with optional env and headers.`,
      );
      continue;
    }
    const transport = transportFor(raw);
    if (transport === undefined) {
      errors.push(
        `${source} has an MCP server "${name}" with neither a command nor a url; expected a stdio command or an http url.`,
      );
      continue;
    }
    drafts.push({
      name,
      transport,
      envVarNames: recordKeys(raw.env),
      headerNames: headerNamesFor(raw),
    });
  }
  return { drafts, errors };
}

/** Reads Codex's `[mcp_servers.*]` tables; a disabled server is not loaded, so it is skipped. */
export function mcpServersFromCodexConfig(record: unknown, source: string): DraftResult {
  if (!isRecord(record)) {
    return { drafts: [], errors: [`${source} is not a TOML table; expected [mcp_servers.*].`] };
  }
  const servers = record.mcp_servers;
  if (servers === undefined) return { drafts: [], errors: [] };
  if (!isRecord(servers)) {
    return {
      drafts: [],
      errors: [
        `${source} has an "mcp_servers" value that is not a table; expected [mcp_servers.*] tables.`,
      ],
    };
  }
  const drafts: NativeServerDraft[] = [];
  const errors: string[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!isRecord(raw)) {
      errors.push(
        `${source} has an MCP server "${name}" that is not a table; expected command/args or url, with optional env and http_headers.`,
      );
      continue;
    }
    if (raw.enabled === false) continue;
    const transport = transportFor(raw);
    if (transport === undefined) {
      errors.push(
        `${source} has an MCP server "${name}" with neither a command nor a url; expected a stdio command or an http url.`,
      );
      continue;
    }
    drafts.push({
      name,
      transport,
      envVarNames: recordKeys(raw.env),
      headerNames: headerNamesFor(raw),
    });
  }
  return { drafts, errors };
}

function limitNotice(limit: string, actual: string, message: string): HoustonAgentToolsLimit {
  return { limit, actual, message };
}

function tooLargeNotice(source: string, sizeBytes: number): HoustonAgentToolsLimit {
  return limitNotice(
    "config-file-bytes",
    `${sizeBytes} bytes`,
    `${source} is ${sizeBytes} bytes; Houston reads at most ${MAX_CONFIG_BYTES} bytes from a provider config.`,
  );
}

const readJsonSource = Effect.fn("AgentTools.readNativeJsonSource")(function* (
  environment: AgentToolsEnvironment,
  source: string,
  errors: HoustonAgentToolsNotice[],
  limits: HoustonAgentToolsLimit[],
): Effect.fn.Return<unknown | undefined> {
  const read = yield* readBoundedFile(environment, source);
  if (read.kind === "too-large") {
    limits.push(tooLargeNotice(source, read.sizeBytes));
    return undefined;
  }
  if (read.kind !== "text") return undefined;
  const parsed = Option.getOrUndefined(decodeJsonUnknown(read.text));
  if (parsed === undefined) {
    errors.push({
      source,
      message: `${source} is not valid JSON; expected an object, usually with an mcpServers object.`,
    });
    return undefined;
  }
  return parsed;
});

/**
 * Reads the MCP servers Claude, Codex and Cursor load from their own configuration. It never
 * writes those files and never returns an environment or header value.
 */
export const discoverNativeMcpServers = Effect.fn("AgentTools.discoverNativeMcpServers")(function* (
  environment: AgentToolsEnvironment,
  input: HoustonAgentToolsDiscoverNativeInput,
): Effect.fn.Return<HoustonAgentToolsDiscoverNativeResult> {
  const { path } = environment;
  const errors: HoustonAgentToolsNotice[] = [];
  const limits: HoustonAgentToolsLimit[] = [];
  const collected: HoustonNativeMcpServer[] = [];
  const cwdInput = nonEmpty(input.cwd);
  const cwd = cwdInput === undefined ? undefined : path.resolve(cwdInput);

  const add = (provider: HoustonNativeMcpProvider, source: string, result: DraftResult) => {
    for (const message of result.errors) errors.push({ source, message });
    for (const draft of result.drafts) {
      collected.push({
        provider,
        name: draft.name,
        transport: draft.transport,
        sourcePath: source,
        envVarNames: draft.envVarNames,
        headerNames: draft.headerNames,
      });
    }
  };

  const readJson = (source: string) => readJsonSource(environment, source, errors, limits);

  // Claude: the user config's top-level servers and the entry for this project, plus .mcp.json.
  const claudeConfigPath = path.join(environment.home, ".claude.json");
  const claudeConfig = yield* readJson(claudeConfigPath);
  if (claudeConfig !== undefined) {
    add("claudeAgent", claudeConfigPath, mcpServersFromRecord(claudeConfig, claudeConfigPath));
    if (isRecord(claudeConfig) && cwd !== undefined && isRecord(claudeConfig.projects)) {
      const projects = claudeConfig.projects;
      const direct = projects[cwd];
      const match =
        direct === undefined
          ? Object.entries(projects).find(
              ([projectPath]) =>
                path.resolve(projectPath) === cwd ||
                (environment.platform === "win32" &&
                  path.resolve(projectPath).toLowerCase() === cwd.toLowerCase()),
            )?.[1]
          : direct;
      if (isRecord(match)) {
        add("claudeAgent", claudeConfigPath, mcpServersFromRecord(match, claudeConfigPath));
      }
    }
  }
  if (cwd !== undefined) {
    const projectMcpPath = path.join(cwd, ".mcp.json");
    const projectMcp = yield* readJson(projectMcpPath);
    if (projectMcp !== undefined) {
      add("claudeAgent", projectMcpPath, mcpServersFromRecord(projectMcp, projectMcpPath));
    }
  }

  // Codex: ~/.codex/config.toml (or CODEX_HOME) [mcp_servers.*].
  const codexConfigPath = path.join(resolveCodexHome(environment), "config.toml");
  const codexRead = yield* readBoundedFile(environment, codexConfigPath);
  if (codexRead.kind === "too-large") {
    limits.push(tooLargeNotice(codexConfigPath, codexRead.sizeBytes));
  } else if (codexRead.kind === "text") {
    const parsed = yield* Effect.try(() => parseToml(codexRead.text) as unknown).pipe(
      Effect.option,
    );
    if (Option.isNone(parsed)) {
      errors.push({
        source: codexConfigPath,
        message: `${codexConfigPath} is not valid TOML; expected an optional [mcp_servers.*] table.`,
      });
    } else {
      add("codex", codexConfigPath, mcpServersFromCodexConfig(parsed.value, codexConfigPath));
    }
  }

  // Cursor: the user's mcp.json and the project's.
  const cursorPaths = [path.join(environment.home, ".cursor", "mcp.json")];
  if (cwd !== undefined) cursorPaths.push(path.join(cwd, ".cursor", "mcp.json"));
  for (const cursorPath of cursorPaths) {
    const cursorConfig = yield* readJson(cursorPath);
    if (cursorConfig !== undefined) {
      add("cursor", cursorPath, mcpServersFromRecord(cursorConfig, cursorPath));
    }
  }

  if (collected.length > MAX_NATIVE_SERVERS) {
    limits.push(
      limitNotice(
        "native-server-entries",
        `${collected.length} entries`,
        `Provider configs define ${collected.length} MCP servers; Houston shows at most ${MAX_NATIVE_SERVERS} entries.`,
      ),
    );
  }

  return {
    servers: collected.slice(0, MAX_NATIVE_SERVERS),
    errors,
    limits,
  };
});
