import {
  type HoustonAgentToolsProbeResult,
  type HoustonAgentToolsServerStatus,
  type HoustonAgentToolsStatusResult,
  type HoustonMcpOAuthError,
  type HoustonMcpOAuthStatus,
  type McpServerConfig,
  type McpServerTransport,
  type ProjectId,
  type ServerSettings,
  mcpServerTransportSummary,
  mcpServerVariableRecord,
  type ServerSettingsError,
} from "@houston-app/contracts";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";
import { resolveSpawnCommand } from "@houston-app/shared/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "../../mcp/mcpEnvironmentReferences.ts";
import { MCP_UPSTREAM_ENVIRONMENT_OWNER, mcpServerOwner } from "../mcpOAuth/servers.ts";
import {
  type ClientOutcome,
  MAX_PROBE_TOOLS,
  PROBE_TIMEOUT_MS,
  probeEnvironment,
  probeHttpTransport,
  probeStdioTransport,
} from "./probeClient.ts";

/**
 * Each probe spawns a child or opens a socket. Four at once keeps a typical list finishing in
 * one timeout while a machine with many servers does not start a process per row.
 */
export const MAX_PARALLEL_PROBES = 4;

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

interface ReadyTarget {
  readonly kind: "ready";
  readonly transport: McpServerTransport;
  /** Values that must never appear in a message or stderr tail. */
  readonly secrets: ReadonlyArray<string>;
}

interface MissingVariableTarget {
  readonly kind: "missing-variable";
  readonly variable: string;
}

type PreparedTarget = ReadyTarget | MissingVariableTarget;

function secretsOf(
  transport: McpServerTransport,
  environment: NodeJS.ProcessEnv,
  raw: McpServerTransport,
): ReadonlyArray<string> {
  const values = new Set<string>();
  const variables = transport.type === "stdio" ? transport.env : transport.headers;
  for (const variable of variables) {
    if (variable.sensitive && variable.value.length > 0) values.add(variable.value);
  }
  // A `${VAR}` reference can name a credential held in the process environment.
  for (const name of environmentReferenceNames([{ name: "probe", transport: raw }])) {
    const value = environment[name];
    if (value !== undefined && value.length > 0) values.add(value);
  }
  return [...values].toSorted((left, right) => right.length - left.length);
}

function prepareTarget(entry: McpServerConfig, environment: NodeJS.ProcessEnv): PreparedTarget {
  const raw = entry.transport;
  const expanded = expandEnvironmentReferences(
    [{ name: "probe", transport: raw }],
    (name) => environment[name],
  );
  if (expanded.missing.length > 0) {
    // `expandEnvironmentReferences` names each as `<server> <variable>`; the server is ours.
    const variable = expanded.missing[0]!.slice("probe ".length);
    return { kind: "missing-variable", variable };
  }
  const transport = expanded.servers[0]!.transport;
  return { kind: "ready", transport, secrets: secretsOf(transport, environment, raw) };
}

function scrub(text: string, secrets: ReadonlyArray<string>): string {
  let scrubbed = text;
  for (const secret of secrets) {
    if (secret.length > 0) scrubbed = scrubbed.split(secret).join("***");
  }
  return scrubbed;
}

const missingVariableResult = (name: string, variable: string): HoustonAgentToolsProbeResult => ({
  ok: false,
  reason: "missing-variable",
  variable,
  message: `MCP server "${name}" names \${${variable}}, which is not set and has no default; set it or give it a default as \${${variable}:-…}.`,
});

const unknownServerResult = (
  name: string,
  settings: ServerSettings,
  projectId: ProjectId | null,
): HoustonAgentToolsProbeResult => {
  const known = Object.keys(
    resolveProjectSettings(settings, projectId).settings.mcpServers,
  ).toSorted();
  return {
    ok: false,
    reason: "failed",
    message:
      known.length === 0
        ? `MCP server "${name}" is not configured; expected one of the servers in Settings › Connections › MCP servers, skills, rules and plugins, but none is set.`
        : `MCP server "${name}" is not configured; expected one of: ${known.join(", ")}.`,
  };
};

function toResult(
  name: string,
  target: ReadyTarget,
  outcome: ClientOutcome,
  latencyMs: number,
): HoustonAgentToolsProbeResult {
  if (!outcome.ok) {
    return {
      ok: false,
      reason: outcome.reason,
      message: scrub(outcome.message ?? `MCP server "${name}" failed to answer.`, target.secrets),
      ...(outcome.stderrTail === undefined
        ? {}
        : { stderrTail: scrub(outcome.stderrTail, target.secrets) }),
    };
  }
  if (outcome.toolCount > MAX_PROBE_TOOLS) {
    return {
      ok: false,
      reason: "failed",
      message: `MCP server "${name}" listed ${outcome.toolCount} tools; Houston shows at most ${MAX_PROBE_TOOLS} per server.`,
    };
  }
  return { ok: true, tools: outcome.tools, latencyMs };
}

/** Houston's own OAuth state, when the server has it; without it, a probe is a plain read. */
export interface AgentToolsProbeOAuth {
  readonly status: (input: {
    readonly owner: string;
    readonly server: string;
  }) => Effect.Effect<HoustonMcpOAuthStatus, HoustonMcpOAuthError>;
  readonly accessToken: (input: {
    readonly owner: string;
    readonly server: string;
  }) => Effect.Effect<Option.Option<{ readonly authorization: string }>, HoustonMcpOAuthError>;
  /** Records that the server answered a Bearer challenge, so sessions route it through the proxy. */
  readonly markManaged: (input: {
    readonly owner: string;
    readonly server: string;
  }) => Effect.Effect<void>;
}

export interface AgentToolsProbeDependencies {
  readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  /** Overrides `PROBE_TIMEOUT_MS`; tests use a short deadline instead of waiting fifteen seconds. */
  readonly timeoutMs?: number | undefined;
  readonly oauth?: AgentToolsProbeOAuth | undefined;
}

export interface AgentToolsProbe {
  readonly probe: (input: {
    readonly projectId?: ProjectId | undefined;
    readonly name: string;
  }) => Effect.Effect<HoustonAgentToolsProbeResult, ServerSettingsError>;
  readonly status: (input: {
    readonly projectId?: ProjectId | undefined;
  }) => Effect.Effect<HoustonAgentToolsStatusResult, ServerSettingsError>;
}

/**
 * Probe and status over the configured servers. Results live in memory keyed by a config
 * fingerprint (a rotated secret changes it, so the server is probed again); nothing polls or
 * runs on a timer.
 */
export function makeAgentToolsProbe(dependencies: AgentToolsProbeDependencies): AgentToolsProbe {
  const cache = new Map<string, HoustonAgentToolsProbeResult>();
  const timeoutMs = dependencies.timeoutMs ?? PROBE_TIMEOUT_MS;

  const fingerprintOf = (entry: McpServerConfig) =>
    JSON.stringify({ enabled: entry.enabled, transport: entry.transport });

  /**
   * A server Houston signs in to answers differently once signed in or out without any
   * settings change, so its sign-in state is part of the key; reading it touches no network.
   */
  const cacheKeyOf = Effect.fn("AgentTools.cacheKeyOf")(function* (
    name: string,
    entry: McpServerConfig,
    owner: string,
  ) {
    const fingerprint = fingerprintOf(entry);
    const oauth = dependencies.oauth;
    if (
      oauth === undefined ||
      entry.transport.type !== "http" ||
      entry.transport.oauth !== true ||
      hasAuthorizationHeader(entry.transport)
    ) {
      return fingerprint;
    }
    const status = yield* oauth.status({ owner, server: name }).pipe(Effect.option);
    if (Option.isNone(status)) return `${fingerprint}\0unknown`;
    // A new sign-in replaces tokens the server rejected without leaving the signed-in state.
    const signedInAt = status.value.state === "signed-in" ? (status.value.signedInAt ?? "") : "";
    return `${fingerprint}\0${status.value.state}\0${signedInAt}`;
  });

  const probeStdio = Effect.fn("AgentTools.probeStdio")(function* (
    transport: Extract<McpServerTransport, { readonly type: "stdio" }>,
  ) {
    const environment = probeEnvironment(
      dependencies.platform,
      dependencies.environment,
      mcpServerVariableRecord(transport.env),
    );
    const resolved = yield* resolveSpawnCommand(transport.command, transport.args, {
      env: environment,
    });
    return yield* probeStdioTransport({
      command: resolved.command,
      args: resolved.args,
      environment,
      shell: resolved.shell,
      timeoutMs,
    });
  });

  const hasAuthorizationHeader = (
    transport: Extract<McpServerTransport, { readonly type: "http" }>,
  ) => transport.headers.some((variable) => variable.name.toLowerCase() === "authorization");

  const needsSignIn = (reason: string): ClientOutcome => ({
    ok: false,
    reason: "needs-sign-in",
    message: reason,
  });

  /** A Houston-managed server answers through the proxy path: the stored token, never its URL. */
  const probeManagedHttp = Effect.fn("AgentTools.probeManagedHttp")(function* (
    name: string,
    transport: Extract<McpServerTransport, { readonly type: "http" }>,
    owner: string,
  ) {
    const oauth = dependencies.oauth;
    if (oauth === undefined) return undefined;
    const status = yield* oauth.status({ owner, server: name }).pipe(Effect.option);
    const current = Option.isSome(status) ? status.value : undefined;
    if (current === undefined || current.state !== "signed-in") {
      return needsSignIn(
        current?.state === "needs-sign-in"
          ? current.reason
          : `Sign in to ${name} to let agents use it.`,
      );
    }
    const token = yield* oauth.accessToken({ owner, server: name }).pipe(Effect.option);
    const authorization =
      Option.isSome(token) && Option.isSome(token.value)
        ? token.value.value.authorization
        : undefined;
    if (authorization === undefined) {
      return needsSignIn(`Sign in to ${name} again to let agents use it.`);
    }
    return yield* probeHttpTransport({
      url: transport.url,
      headers: { ...mcpServerVariableRecord(transport.headers), Authorization: authorization },
      timeoutMs,
    });
  });

  const runProbe = Effect.fn("AgentTools.runProbe")(function* (
    name: string,
    entry: McpServerConfig,
    owner: string,
  ) {
    const target = prepareTarget(entry, dependencies.environment);
    if (target.kind === "missing-variable") {
      return missingVariableResult(name, target.variable);
    }
    const startedAt = yield* Clock.currentTimeMillis;
    const transport = target.transport;
    let outcome: ClientOutcome;
    if (transport.type === "stdio") {
      outcome = yield* probeStdio(transport);
    } else {
      const managed =
        transport.oauth === true && !hasAuthorizationHeader(transport)
          ? yield* probeManagedHttp(name, transport, owner)
          : undefined;
      if (managed !== undefined) {
        outcome = managed;
      } else {
        outcome = yield* probeHttpTransport({
          url: transport.url,
          headers: mcpServerVariableRecord(transport.headers),
          timeoutMs,
        });
        // A Bearer challenge on a headerless server is a sign-in Houston can do once for
        // every agent; record it so sessions route the server through the proxy.
        if (
          !outcome.ok &&
          outcome.reason === "needs-sign-in" &&
          !hasAuthorizationHeader(transport) &&
          dependencies.oauth !== undefined
        ) {
          yield* dependencies.oauth.markManaged({ owner, server: name }).pipe(Effect.ignore);
        }
      }
    }
    const latencyMs = (yield* Clock.currentTimeMillis) - startedAt;
    return toResult(name, target, outcome, latencyMs);
  });

  const statusOf = (
    name: string,
    entry: McpServerConfig,
    result: HoustonAgentToolsProbeResult,
    owner: string | undefined,
  ): HoustonAgentToolsServerStatus => {
    const summary = mcpServerTransportSummary(entry.transport);
    if (!entry.enabled) return { name, summary, enabled: false, state: "off" };
    const managedOwner =
      owner !== undefined &&
      entry.transport.type === "http" &&
      (entry.transport.oauth === true || (!result.ok && result.reason === "needs-sign-in"))
        ? owner
        : undefined;
    const ownerField = managedOwner === undefined ? {} : { owner: managedOwner };
    if (result.ok) {
      return {
        name,
        summary,
        enabled: true,
        state: "connected",
        ...ownerField,
        toolCount: result.tools.length,
        latencyMs: result.latencyMs,
      };
    }
    return {
      name,
      summary,
      enabled: true,
      state: result.reason,
      message: result.message,
      ...ownerField,
      ...(result.variable === undefined ? {} : { variable: result.variable }),
      ...(result.stderrTail === undefined ? {} : { stderrTail: result.stderrTail }),
    };
  };

  const ownerOf = (settings: ServerSettings, projectId: ProjectId | null, name: string) =>
    dependencies.oauth === undefined ? undefined : mcpServerOwner(settings, projectId, name);

  return {
    probe: Effect.fn("AgentTools.probe")(function* ({
      projectId,
      name,
    }: {
      readonly projectId?: ProjectId | undefined;
      readonly name: string;
    }) {
      const settings = yield* dependencies.getSettings;
      const effective = resolveProjectSettings(settings, projectId ?? null).settings;
      const entry = effective.mcpServers[name];
      if (entry === undefined) return unknownServerResult(name, settings, projectId ?? null);
      const owner = ownerOf(settings, projectId ?? null, name) ?? MCP_UPSTREAM_ENVIRONMENT_OWNER;
      const key = yield* cacheKeyOf(name, entry, owner);
      const result = yield* runProbe(name, entry, owner);
      cache.set(key, result);
      return result;
    }),
    status: Effect.fn("AgentTools.status")(function* ({
      projectId,
    }: {
      readonly projectId?: ProjectId | undefined;
    }) {
      const settings = yield* dependencies.getSettings;
      const effective = resolveProjectSettings(settings, projectId ?? null).settings;
      const entries = Object.entries(effective.mcpServers)
        .map(([name, entry]) => ({
          name,
          entry,
          owner: ownerOf(settings, projectId ?? null, name),
        }))
        .toSorted(byName);
      const servers = yield* Effect.forEach(
        entries,
        ({
          name,
          entry,
          owner,
        }): Effect.Effect<HoustonAgentToolsServerStatus, ServerSettingsError> =>
          entry.enabled
            ? Effect.gen(function* () {
                const probeOwner = owner ?? MCP_UPSTREAM_ENVIRONMENT_OWNER;
                const key = yield* cacheKeyOf(name, entry, probeOwner);
                const cached = cache.get(key);
                if (cached !== undefined) return statusOf(name, entry, cached, owner);
                const result = yield* runProbe(name, entry, probeOwner);
                cache.set(key, result);
                return statusOf(name, entry, result, owner);
              })
            : Effect.succeed({
                name,
                summary: mcpServerTransportSummary(entry.transport),
                enabled: false,
                state: "off" as const,
              }),
        { concurrency: MAX_PARALLEL_PROBES },
      );
      return { servers };
    }),
  };
}
