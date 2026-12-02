import type {
  EnvironmentId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@houston-app/contracts";

/**
 * The user's tools for one thread, resolved from settings when the session is
 * prepared. Adapters add the servers next to `houston` and hide the skills
 * where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
  /**
   * Servers Houston signs in to itself and reaches through its upstream proxy.
   * An adapter that sees one fail reports a Houston sign-in notice, not a
   * provider-native one, so a single sign-in serves every agent.
   */
  readonly oauth?: ReadonlyArray<{ readonly server: string; readonly owner: string }>;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** Present when the instance is linked to an enabled inference server: Houston's gateway for it. */
  readonly inferenceGateway?: InferenceGatewayCredential;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
}

/** A token for Houston's inference gateway only; MCP rejects it, and it never reaches argv or logs. */
export interface InferenceGatewayCredential {
  readonly serverId: string;
  /** `<origin>/inference/<serverId>/v1` */
  readonly baseUrl: string;
  readonly token: string;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
