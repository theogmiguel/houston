import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** A remote MCP server Houston signs in to and proxies for agents. */
export interface McpUpstreamServer {
  readonly url: string;
}

/**
 * The settings model is built in parallel, so this stays the only thing this module knows
 * about it: where a server's remote URL lives, keyed by owner (`environment` or
 * `project:<projectId>`) and server name.
 */
export class McpUpstreamServers extends Context.Service<
  McpUpstreamServers,
  {
    readonly resolve: (
      owner: string,
      server: string,
    ) => Effect.Effect<McpUpstreamServer | undefined>;
  }
>()("@houston-app/cli/houston/mcpOAuth/servers/McpUpstreamServers") {}

/** Until the settings model is wired, no server is configured anywhere. */
export const layerNone = Layer.succeed(
  McpUpstreamServers,
  McpUpstreamServers.of({
    // @effect-diagnostics-next-line effectSucceedWithVoid:off -- the resolver's miss is `undefined`.
    resolve: Effect.fn("McpUpstreamServers.resolve")(() => Effect.succeed(undefined)),
  }),
);
