import {
  CLAUDE_AI_CONNECTOR_SERVER_PREFIX,
  DELEGATED_CONNECTORS_ALL,
  connectorDisplayName,
  connectorMatchKey,
  type OrchestrationV2DelegatedConnectors,
} from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { mcpSignInServerName } from "./mcpSignInNotice.ts";

/**
 * A claude.ai account has a few dozen connectors at most; the cap keeps a misbehaving
 * session from growing the list a delegation error prints.
 */
export const MAX_KNOWN_CLAUDE_CONNECTORS = 100;

/**
 * The claude.ai connectors a Claude session reported at start. Claude Code lists them only
 * from a session that loaded them, and listing costs a network round trip, so `delegate_task`
 * checks names against what the latest such session saw.
 */
export class ClaudeConnectorCatalog extends Context.Service<
  ClaudeConnectorCatalog,
  {
    /**
     * Records the MCP server names a session listed at start, with the connectors it was launched
     * without: a child that keeps only some connectors lists only those, and the account still
     * has the ones it was denied.
     */
    readonly observe: (
      serverNames: ReadonlyArray<string>,
      deniedServerNames?: ReadonlyArray<string>,
    ) => Effect.Effect<void>;
    /** The connector MCP server names, sorted; empty until a session has reported them. */
    readonly servers: Effect.Effect<ReadonlyArray<string>>;
  }
>()("@houston-app/cli/houston/claudeConnectors/ClaudeConnectorCatalog") {}

export const makeClaudeConnectorCatalog = Effect.gen(function* () {
  const known = yield* Ref.make<ReadonlyArray<string>>([]);
  return ClaudeConnectorCatalog.of({
    observe: Effect.fn("ClaudeConnectorCatalog.observe")(function* (
      serverNames,
      deniedServerNames = [],
    ) {
      const listed = serverNames.filter((name) =>
        name.startsWith(CLAUDE_AI_CONNECTOR_SERVER_PREFIX),
      );
      // A child that started with connectors off lists none, which says nothing about the account.
      if (listed.length === 0) return;
      const connectors = [
        ...new Set(
          [...listed, ...deniedServerNames].filter(
            (name) =>
              name.startsWith(CLAUDE_AI_CONNECTOR_SERVER_PREFIX) &&
              mcpSignInServerName(name) !== undefined,
          ),
        ),
      ]
        .toSorted()
        .slice(0, MAX_KNOWN_CLAUDE_CONNECTORS);
      if (connectors.length > 0) yield* Ref.set(known, connectors);
    }),
    servers: Ref.get(known),
  });
});

export const claudeConnectorCatalogLayer = Layer.effect(
  ClaudeConnectorCatalog,
  makeClaudeConnectorCatalog,
);

export type DelegatedConnectorsPlan =
  | { readonly _tag: "Planned"; readonly connectors: OrchestrationV2DelegatedConnectors }
  | { readonly _tag: "Refused"; readonly message: string };

const quoted = (names: ReadonlyArray<string>) => names.map((name) => `"${name}"`).join(", ");

/**
 * Resolves the connectors a task asked to keep against the account's connectors. A name
 * matches with or without the `claude.ai ` prefix, in any case.
 */
export function planDelegatedConnectors(
  requested: typeof DELEGATED_CONNECTORS_ALL | ReadonlyArray<string>,
  knownServers: ReadonlyArray<string>,
): DelegatedConnectorsPlan {
  if (requested === DELEGATED_CONNECTORS_ALL) {
    return { _tag: "Planned", connectors: DELEGATED_CONNECTORS_ALL };
  }
  if (requested.length === 0) {
    return {
      _tag: "Refused",
      message:
        'target.options.connectors names no connector. Pass a list such as ["Slack"], "all" to keep every connector, or omit it to start the child without connectors.',
    };
  }
  if (knownServers.length === 0) {
    return {
      _tag: "Refused",
      message: `Cannot check connectors ${quoted(requested)}: no Claude session has listed this account's claude.ai connectors since the server started. Pass connectors: "all", omit connectors, or retry after a Claude thread has started in this app.`,
    };
  }
  const byKey = new Map(knownServers.map((server) => [connectorMatchKey(server), server]));
  const unknown = requested.filter((name) => !byKey.has(connectorMatchKey(name)));
  if (unknown.length > 0) {
    return {
      _tag: "Refused",
      message: `Unknown connector ${quoted(unknown)}. Valid connectors: ${quoted(knownServers.map(connectorDisplayName))}.`,
    };
  }
  const keptServers = new Set(requested.map((name) => byKey.get(connectorMatchKey(name))!));
  return {
    _tag: "Planned",
    connectors: {
      keep: [...keptServers].map(connectorDisplayName),
      denied: knownServers.filter((server) => !keptServers.has(server)),
    },
  };
}
