import type {
  McpServerConfig,
  McpServerVariable,
  McpStdioTransport,
  McpHttpTransport,
} from "@houston-app/contracts";
import { parse as parseToml } from "smol-toml";

/** Mirrors the contract's rule, so the dialog names the same shape the server enforces. */
export type AgentToolsDialogKind = "json" | "url" | "command";

/** A dialog that starts from a config, edited or copied, opens on that config's own form. */
export function initialDialogKind(config: McpServerConfig | undefined): AgentToolsDialogKind {
  if (config === undefined) return "json";
  return config.transport.type === "http" ? "url" : "command";
}

export const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
export const MCP_SERVER_NAME_MAX_CHARS = 48;
const RESERVED_MCP_SERVER_NAMES: ReadonlySet<string> = new Set(["houston", "houston-direct"]);

export function validateMcpServerName(name: string): string | undefined {
  if (name.length === 0) return "A name is required.";
  if (name.length > MCP_SERVER_NAME_MAX_CHARS) {
    return `Name "${name}" is ${name.length} characters; expected at most ${MCP_SERVER_NAME_MAX_CHARS}.`;
  }
  if (!MCP_SERVER_NAME_PATTERN.test(name)) {
    return `Name "${name}" is invalid; expected lowercase letters, digits, "-" or "_", starting with a letter.`;
  }
  if (RESERVED_MCP_SERVER_NAMES.has(name)) {
    return `Name "${name}" is reserved for Houston; choose another name.`;
  }
  return undefined;
}

export interface ParsedMcpServer {
  readonly name: string;
  /** False when the pasted entry asked for the server to start switched off. */
  readonly enabled: boolean;
  readonly transport: McpStdioTransport | McpHttpTransport;
}

export type McpPasteResult =
  | { readonly ok: true; readonly servers: ReadonlyArray<ParsedMcpServer> }
  | { readonly ok: false; readonly message: string };

const failure = (message: string): McpPasteResult => ({ ok: false, message });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const stringArray = (value: unknown): string[] | undefined => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) return undefined;
  return value as string[];
};

function variablesFromArray(value: unknown): McpServerVariable[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const variables: McpServerVariable[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.name !== "string" || entry.name.length === 0) {
      return undefined;
    }
    variables.push({
      name: entry.name,
      value: typeof entry.value === "string" ? entry.value : "",
      sensitive: entry.sensitive === true,
      ...(entry.valueRedacted === true ? { valueRedacted: true } : {}),
    });
  }
  return variables;
}

/** A JSON object or TOML table of `NAME = "value"` pairs. */
function variablesFromRecord(value: unknown, sensitive: boolean): McpServerVariable[] | undefined {
  if (value === undefined) return [];
  if (!isRecord(value)) return undefined;
  const variables: McpServerVariable[] = [];
  for (const [name, raw] of Object.entries(value)) {
    const text =
      typeof raw === "string"
        ? raw
        : typeof raw === "number" || typeof raw === "boolean"
          ? String(raw)
          : undefined;
    if (text === undefined) return undefined;
    variables.push({ name, value: text, sensitive });
  }
  return variables;
}

// A Codex table starts with "[" like a JSON array, so its header tells them apart.
const CODEX_TABLE_HEADER = /^\[\s*mcp_servers/i;
const HTTP_URL = /^https?:\/\/\S+$/i;

function entryToServer(name: string, raw: unknown, source: string): ParsedMcpServer | string {
  if (!isRecord(raw)) {
    return `${source} server "${name}" is not an object; expected command/args or url, with optional env and headers.`;
  }
  const command = raw.command;
  const url = raw.url;
  if (typeof command === "string" && command.length > 0) {
    if (typeof url === "string" && url.length > 0) {
      return `${source} server "${name}" has both a command and a url; expected exactly one.`;
    }
    const args = stringArray(raw.args);
    if (args === undefined) {
      return `${source} server "${name}" has args that are not strings; expected an array of strings.`;
    }
    // A pasted env block often carries API keys, so its values start out as secrets.
    const env = variablesFromArray(raw.env) ?? variablesFromRecord(raw.env, true);
    if (env === undefined) {
      return `${source} server "${name}" has env that is neither an object of strings nor a list of { name, value } entries.`;
    }
    return {
      name,
      enabled: raw.disabled === true ? false : raw.enabled !== false,
      transport: { type: "stdio", command, args, env },
    };
  }
  if (typeof url === "string" && url.length > 0) {
    if (!HTTP_URL.test(url)) {
      return `${source} server "${name}" has url "${url}"; expected an http(s) URL.`;
    }
    const headerRecords = [raw.headers, raw.http_headers].filter(isRecord);
    const headers =
      headerRecords.length > 0
        ? variablesFromRecord(Object.assign({}, ...headerRecords), true)
        : variablesFromArray(raw.headers);
    if (headers === undefined) {
      return `${source} server "${name}" has headers that are neither an object of strings nor a list of { name, value } entries.`;
    }
    return {
      name,
      enabled: raw.disabled === true ? false : raw.enabled !== false,
      transport: { type: "http", url, headers },
    };
  }
  return `${source} server "${name}" has neither a command nor a url; expected command/args or a url.`;
}

function serversFromRecord(
  record: Record<string, unknown>,
  source: string,
): ParsedMcpServer[] | string {
  const servers: ParsedMcpServer[] = [];
  for (const [name, raw] of Object.entries(record)) {
    const invalid = validateMcpServerName(name);
    if (invalid !== undefined) return `${source}: ${invalid}`;
    const server = entryToServer(name, raw, source);
    if (typeof server === "string") return server;
    servers.push(server);
  }
  return servers;
}

function readConfigObject(parsed: unknown, source: string): ParsedMcpServer[] | string {
  if (!isRecord(parsed)) {
    return `${source} is not an object; expected { "mcpServers": { … } }, one server entry, or a [mcp_servers.<name>] table.`;
  }
  const container = parsed.mcpServers ?? parsed.mcp_servers;
  if (container !== undefined) {
    if (!isRecord(container)) {
      return `${source} has "mcpServers" that is not an object; expected an object keyed by server name.`;
    }
    return serversFromRecord(container, source);
  }
  if (typeof parsed.name === "string") {
    const invalid = validateMcpServerName(parsed.name);
    if (invalid !== undefined) return `${source}: ${invalid}`;
    const server = entryToServer(parsed.name, parsed, source);
    return typeof server === "string" ? server : [server];
  }
  return `${source} has no "mcpServers" entry and no "name"; expected { "mcpServers": { "github": { … } } } or one entry with a "name".`;
}

/** Accepts a Claude `.mcp.json`, a `{ "mcpServers": … }` snippet, a bare entry or a Codex TOML table. */
export function parseMcpServerConfig(text: string): McpPasteResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return failure("Paste a config first.");
  const looksLikeToml = CODEX_TABLE_HEADER.test(trimmed);
  if (!looksLikeToml && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (cause) {
      const detail =
        cause instanceof Error && cause.message.length > 0 ? ` (${cause.message})` : "";
      return failure(`The pasted config is not valid JSON${detail}; expected a JSON object.`);
    }
    const servers = readConfigObject(parsed, "The pasted config");
    return typeof servers === "string" ? failure(servers) : { ok: true, servers };
  }
  let parsed: unknown;
  try {
    parsed = parseToml(trimmed);
  } catch (cause) {
    const detail = cause instanceof Error && cause.message.length > 0 ? ` (${cause.message})` : "";
    return failure(
      `The pasted config is neither JSON nor a Codex TOML table${detail}; expected { "mcpServers": { … } } or [mcp_servers.<name>].`,
    );
  }
  const servers = readConfigObject(parsed, "The pasted TOML");
  if (typeof servers === "string") return failure(servers);
  return servers.length === 0
    ? failure('The pasted TOML has no "[mcp_servers.<name>]" table; expected at least one server.')
    : { ok: true, servers };
}

/** Every pasted server as a config, keeping the server-order the user pasted. */
export function configsFromPaste(
  servers: ReadonlyArray<ParsedMcpServer>,
): ReadonlyArray<{ readonly name: string; readonly config: McpServerConfig }> {
  return servers.map((server) => ({
    name: server.name,
    config: { enabled: server.enabled, transport: server.transport },
  }));
}
