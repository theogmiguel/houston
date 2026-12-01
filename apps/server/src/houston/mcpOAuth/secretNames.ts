import { HOUSTON_MCP_SERVER_NAME_MAX_LENGTH } from "@houston-app/contracts";

/**
 * A secret name becomes `<name>.bin.<uuid>.tmp` while it is written, so the whole path must
 * stay under the 255-byte filename limit. 200 leaves room for the suffix and the secrets
 * directory, which is short by construction.
 */
export const HOUSTON_MCP_OAUTH_SECRET_NAME_MAX_LENGTH = 200;

/**
 * A token or client registration larger than 16 KiB is pathological. The bound keeps a hostile
 * authorization server's response out of memory, logs and the secret store.
 */
export const HOUSTON_MCP_OAUTH_SECRET_VALUE_MAX_BYTES = 16_384;

export type McpOAuthSecretKind = "client" | "access" | "refresh";

const UNSAFE_RUN = /[^a-z0-9_-]+/g;
const EDGE_SEPARATORS = /^-+|-+$/g;

/** Secret names become file names, so only lowercase ASCII survives. */
const sanitize = (value: string): string =>
  value.toLowerCase().replace(UNSAFE_RUN, "-").replace(EDGE_SEPARATORS, "") || "unnamed";

export class McpOAuthSecretNameError extends Error {
  readonly _tag = "McpOAuthSecretNameError";
  readonly owner: string;
  readonly server: string;
  readonly actualLength: number;

  constructor(owner: string, server: string, actualLength: number) {
    super(
      `The secret name for ${owner}/${server} is ${actualLength} bytes, over the ${HOUSTON_MCP_OAUTH_SECRET_NAME_MAX_LENGTH}-byte limit. Rename the server so its owner and name are shorter.`,
    );
    this.owner = owner;
    this.server = server;
    this.actualLength = actualLength;
  }
}

/**
 * `mcp-oauth-<owner>-<server>-<kind>`. The owner and server are sanitized rather than
 * truncated, so two long names cannot silently share one secret.
 */
export const mcpOAuthSecretName = (
  owner: string,
  server: string,
  kind: McpOAuthSecretKind,
): string => {
  const name = `mcp-oauth-${sanitize(owner)}-${sanitize(server)}-${kind}`;
  if (name.length > HOUSTON_MCP_OAUTH_SECRET_NAME_MAX_LENGTH) {
    throw new McpOAuthSecretNameError(owner, server, name.length);
  }
  return name;
};

export { HOUSTON_MCP_SERVER_NAME_MAX_LENGTH };
