import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/** The `target.options` key of `delegate_task` that names the claude.ai connectors a child keeps. */
export const DELEGATED_CONNECTORS_OPTION_ID = "connectors";

/** Claude Code names a claude.ai connector's MCP server `claude.ai <Connector name>`. */
export const CLAUDE_AI_CONNECTOR_SERVER_PREFIX = "claude.ai ";

/** `connectors: "all"` keeps every connector the account has. */
export const DELEGATED_CONNECTORS_ALL = "all";

/** A list travels as one option value, so a name cannot hold the separator. */
const CONNECTOR_LIST_SEPARATOR = ",";

export const ConnectorName = TrimmedNonEmptyString.check(
  Schema.makeFilter((name) =>
    name.includes(CONNECTOR_LIST_SEPARATOR)
      ? `A connector name cannot contain "${CONNECTOR_LIST_SEPARATOR}"; got ${JSON.stringify(name)}. Pass one list entry per connector.`
      : true,
  ),
);

/** The connectors a delegated Claude child keeps; absent on a thread means the setting decides. */
export const OrchestrationV2DelegatedConnectors = Schema.Union([
  Schema.Literal(DELEGATED_CONNECTORS_ALL),
  Schema.Struct({
    /** Connector names the task asked for, as the account lists them. */
    keep: Schema.Array(TrimmedNonEmptyString),
    /** Every other connector the account had when the task was delegated, as MCP server names. */
    denied: Schema.Array(TrimmedNonEmptyString),
  }),
]);
export type OrchestrationV2DelegatedConnectors = typeof OrchestrationV2DelegatedConnectors.Type;

export const encodeConnectorsOptionValue = (names: ReadonlyArray<string>): string =>
  names.join(CONNECTOR_LIST_SEPARATOR);

/** The requested connectors: `"all"`, or the names (empty when the value names none). */
export function parseConnectorsOptionValue(
  value: string | boolean,
): typeof DELEGATED_CONNECTORS_ALL | ReadonlyArray<string> | undefined {
  if (typeof value === "boolean") return undefined;
  const names = value
    .split(CONNECTOR_LIST_SEPARATOR)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (names.length === 1 && names[0]!.toLowerCase() === DELEGATED_CONNECTORS_ALL) {
    return DELEGATED_CONNECTORS_ALL;
  }
  return names;
}

/** `claude.ai Slack` and `Slack` name the same connector; case does not matter. */
export const connectorDisplayName = (serverName: string): string =>
  serverName.startsWith(CLAUDE_AI_CONNECTOR_SERVER_PREFIX)
    ? serverName.slice(CLAUDE_AI_CONNECTOR_SERVER_PREFIX.length)
    : serverName;

export const connectorMatchKey = (name: string): string =>
  connectorDisplayName(name.trim()).toLowerCase();
