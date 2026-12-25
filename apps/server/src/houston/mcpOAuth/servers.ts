import type {
  McpServerTransport,
  ProjectId,
  ServerSettings,
  ServerSettingsError,
} from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { resolveProjectSettings } from "@houston-app/shared/projectSettings";
import * as ServerSettingsModule from "../../serverSettings.ts";

/** A remote MCP server Houston signs in to and proxies for agents. */
export interface McpUpstreamServer {
  readonly url: string;
  /**
   * Whether agents may reach the server through the proxy: it is on and Houston manages its
   * sign-in. Sign-in itself ignores this; absent means the resolver cannot tell, so refuse.
   */
  readonly proxyable?: boolean;
}

/** Where Houston's MCP server proxies a signed-in remote server; kept here so session wiring need not load the proxy. */
export const MCP_UPSTREAM_PREFIX = "/mcp/upstream/";
export const MCP_UPSTREAM_ENVIRONMENT_OWNER = "environment";
export const MCP_UPSTREAM_PROJECT_OWNER_PREFIX = "project:";

/**
 * The settings that own a server: `project:<projectId>` when the project overrides its
 * transport, otherwise the machine's `environment`. A project entry without a transport only
 * switches an inherited server, so it stays the environment's.
 */
export function mcpServerOwner(
  settings: ServerSettings,
  projectId: ProjectId | null,
  server: string,
): string {
  if (projectId === null) return MCP_UPSTREAM_ENVIRONMENT_OWNER;
  const override = settings.projectSettingsOverrides[projectId]?.mcpServers?.[server];
  return override?.transport === undefined
    ? MCP_UPSTREAM_ENVIRONMENT_OWNER
    : `${MCP_UPSTREAM_PROJECT_OWNER_PREFIX}${projectId}`;
}

/** A remote server's owner and name, the key every stored sign-in is filed under. */
export interface McpUpstreamServerKey {
  readonly owner: string;
  readonly server: string;
}

/** The URL of an http transport; a stdio server has none to proxy. */
export function mcpUpstreamUrl(transport: McpServerTransport | undefined): string | undefined {
  return transport?.type === "http" ? transport.url : undefined;
}

/** `project:<id>` back to its id, or undefined for the environment or an unknown owner. */
export function mcpProjectOwnerId(owner: string): string | undefined {
  return owner.startsWith(MCP_UPSTREAM_PROJECT_OWNER_PREFIX)
    ? owner.slice(MCP_UPSTREAM_PROJECT_OWNER_PREFIX.length)
    : undefined;
}

/**
 * The settings model is the only thing this module knows about it: where a server's remote URL
 * lives, keyed by owner (`environment` or `project:<projectId>`) and server name. A project
 * owner reads only that project's overrides; an inherited server keeps the environment owner.
 */
export class McpUpstreamServers extends Context.Service<
  McpUpstreamServers,
  {
    /**
     * `projectId` is the calling thread's project: an environment-owned server is proxyable
     * only when it is still on after that project's overrides, as session wiring decides.
     */
    readonly resolve: (
      owner: string,
      server: string,
      projectId?: ProjectId | null,
    ) => Effect.Effect<McpUpstreamServer | undefined>;
    /**
     * Every remote server Houston may contact and a sign-in can exist for: each http server
     * that is on, on the machine or in a project override. A server that is off or removed is
     * left alone. Stored secret names are sanitized and cannot be mapped back, so the settings
     * are the only index of sign-ins.
     */
    readonly list: Effect.Effect<ReadonlyArray<McpUpstreamServerKey>>;
  }
>()("@houston-app/cli/houston/mcpOAuth/servers/McpUpstreamServers") {}

type McpServerEntry = ServerSettings["mcpServers"][string];

const isProxyable = (entry: McpServerEntry | undefined): boolean =>
  entry !== undefined &&
  entry.enabled &&
  entry.transport.type === "http" &&
  entry.transport.oauth === true &&
  !entry.transport.headers.some((header) => header.name.toLowerCase() === "authorization");

export const makeFromSettings = (getSettings: Effect.Effect<ServerSettings, ServerSettingsError>) =>
  McpUpstreamServers.of({
    resolve: Effect.fn("McpUpstreamServers.resolve")(function* (
      owner: string,
      server: string,
      callerProjectId?: ProjectId | null,
    ) {
      const settings = yield* getSettings.pipe(Effect.orElseSucceed(() => undefined));
      if (settings === undefined) return undefined;
      if (owner === MCP_UPSTREAM_ENVIRONMENT_OWNER) {
        const machineEntry = settings.mcpServers[server];
        const url = mcpUpstreamUrl(machineEntry?.transport);
        if (url === undefined) return undefined;
        // The URL and token belong to the machine entry, so that entry must itself qualify.
        // A project may only switch it off; one that replaces its transport owns the server.
        const owner = mcpServerOwner(settings, callerProjectId ?? null, server);
        const effective = resolveProjectSettings(settings, callerProjectId ?? null).settings;
        return {
          url,
          proxyable:
            owner === MCP_UPSTREAM_ENVIRONMENT_OWNER &&
            isProxyable(machineEntry) &&
            effective.mcpServers[server]?.enabled === true,
        };
      }
      const projectId = mcpProjectOwnerId(owner);
      if (projectId === undefined) return undefined;
      const entry = settings.projectSettingsOverrides[projectId as ProjectId]?.mcpServers?.[server];
      const url = mcpUpstreamUrl(entry?.transport);
      return url === undefined
        ? undefined
        : { url, proxyable: isProxyable(entry as McpServerEntry | undefined) };
    }),
    list: getSettings.pipe(
      Effect.map((settings): ReadonlyArray<McpUpstreamServerKey> => {
        const keys: Array<McpUpstreamServerKey> = [];
        for (const [server, entry] of Object.entries(settings.mcpServers)) {
          if (entry.enabled && mcpUpstreamUrl(entry.transport) !== undefined) {
            keys.push({ owner: MCP_UPSTREAM_ENVIRONMENT_OWNER, server });
          }
        }
        for (const [projectId, override] of Object.entries(settings.projectSettingsOverrides)) {
          for (const [server, entry] of Object.entries(override.mcpServers ?? {})) {
            if (entry.enabled && mcpUpstreamUrl(entry.transport) !== undefined) {
              keys.push({ owner: `${MCP_UPSTREAM_PROJECT_OWNER_PREFIX}${projectId}`, server });
            }
          }
        }
        return keys;
      }),
      Effect.orElseSucceed((): ReadonlyArray<McpUpstreamServerKey> => []),
    ),
  });

export const layer = Layer.effect(
  McpUpstreamServers,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    return makeFromSettings(settings.getSettings);
  }),
);

/** Until the settings model is wired, no server is configured anywhere. */
export const layerNone = Layer.succeed(
  McpUpstreamServers,
  McpUpstreamServers.of({
    // @effect-diagnostics-next-line effectSucceedWithVoid:off -- the resolver's miss is `undefined`.
    resolve: Effect.fn("McpUpstreamServers.resolve")(() => Effect.succeed(undefined)),
    list: Effect.succeed([]),
  }),
);
