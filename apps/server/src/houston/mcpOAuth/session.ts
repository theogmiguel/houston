import type { McpServerVariable, ResolvedMcpServer, ServerSettings } from "@houston-app/contracts";
import type { McpProviderSessionTools } from "@houston-app/provider-core/server/mcpSession";

import { agentTools } from "../../mcp/resolveAgentTools.ts";
import { MCP_UPSTREAM_PREFIX, mcpServerOwner } from "./servers.ts";

const AUTHORIZATION_HEADER = "authorization";

const isAuthorizationHeader = (variable: McpServerVariable) =>
  variable.name.toLowerCase() === AUTHORIZATION_HEADER;

function hasAuthorizationHeader(headers: ReadonlyArray<McpServerVariable>): boolean {
  return headers.some(isAuthorizationHeader);
}

/** `/mcp/upstream/<owner>/<server>` on Houston's own MCP server, whose origin the endpoint names. */
export function mcpUpstreamProxyUrl(endpoint: string, owner: string, server: string): string {
  const url = new URL(endpoint);
  url.pathname = `${MCP_UPSTREAM_PREFIX}${encodeURIComponent(owner)}/${encodeURIComponent(server)}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export interface McpOAuthSessionInput {
  /** The thread's Houston MCP endpoint, `http://<host>:<port>/mcp`. */
  readonly endpoint: string;
  /** The thread's own Houston MCP credential; the proxy authenticates it and swaps in the token. */
  readonly authorizationHeader: string;
  readonly settings: ServerSettings;
  readonly projectId: Parameters<typeof mcpServerOwner>[1];
  readonly tools: McpProviderSessionTools;
}

/**
 * Replaces a Houston-managed server's URL with the local proxy and adds the session's Houston
 * credential, exactly as the `houston` entry authenticates. The remote URL and its tokens never
 * reach a provider, and the URL does not change when a token refreshes, so the fingerprint stays.
 */
export function withOAuthUpstreamProxy(input: McpOAuthSessionInput): McpProviderSessionTools {
  const oauth: Array<{ server: string; owner: string }> = [];
  const servers = input.tools.servers.map((server): ResolvedMcpServer => {
    const transport = server.transport;
    if (
      transport.type !== "http" ||
      transport.oauth !== true ||
      hasAuthorizationHeader(transport.headers)
    ) {
      return server;
    }
    const owner = mcpServerOwner(input.settings, input.projectId, server.name);
    oauth.push({ server: server.name, owner });
    return {
      name: server.name,
      transport: {
        type: "http",
        url: mcpUpstreamProxyUrl(input.endpoint, owner, server.name),
        headers: [
          ...transport.headers.filter((variable) => !isAuthorizationHeader(variable)),
          { name: "Authorization", value: input.authorizationHeader, sensitive: false },
        ],
      },
    };
  });
  return {
    ...agentTools(servers, input.tools.disabledSkills),
    ...(oauth.length === 0 ? {} : { oauth }),
  };
}
