import {
  type HoustonAgentToolsProbeResult,
  type HoustonAgentToolsServerStatus,
  type HoustonAgentToolsStatusResult,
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

import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "../../mcp/mcpEnvironmentReferences.ts";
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
        ? `MCP server "${name}" is not configured; expected one of the servers in Settings › Tools, but none is set.`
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

export interface AgentToolsProbeDependencies {
  readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly environment: NodeJS.ProcessEnv;
  /** Overrides `PROBE_TIMEOUT_MS`; tests use a short deadline instead of waiting fifteen seconds. */
  readonly timeoutMs?: number | undefined;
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

  const probeStdio = (
    transport: Extract<McpServerTransport, { readonly type: "stdio" }>,
  ): Effect.Effect<ClientOutcome, never> =>
    Effect.gen(function* () {
      const environment = probeEnvironment(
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

  const runProbe = (
    name: string,
    entry: McpServerConfig,
  ): Effect.Effect<HoustonAgentToolsProbeResult, never> =>
    Effect.gen(function* () {
      const target = prepareTarget(entry, dependencies.environment);
      if (target.kind === "missing-variable") {
        return missingVariableResult(name, target.variable);
      }
      const startedAt = yield* Clock.currentTimeMillis;
      const transport = target.transport;
      const outcome =
        transport.type === "stdio"
          ? yield* probeStdio(transport)
          : yield* probeHttpTransport({
              url: transport.url,
              headers: mcpServerVariableRecord(transport.headers),
              timeoutMs,
            });
      const latencyMs = (yield* Clock.currentTimeMillis) - startedAt;
      return toResult(name, target, outcome, latencyMs);
    });

  const statusOf = (
    name: string,
    entry: McpServerConfig,
    result: HoustonAgentToolsProbeResult,
  ): HoustonAgentToolsServerStatus => {
    const summary = mcpServerTransportSummary(entry.transport);
    if (!entry.enabled) return { name, summary, enabled: false, state: "off" };
    if (result.ok) {
      return {
        name,
        summary,
        enabled: true,
        state: "connected",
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
      ...(result.variable === undefined ? {} : { variable: result.variable }),
      ...(result.stderrTail === undefined ? {} : { stderrTail: result.stderrTail }),
    };
  };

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
      const result = yield* runProbe(name, entry);
      cache.set(fingerprintOf(entry), result);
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
        .map(([name, entry]) => ({ name, entry }))
        .toSorted(byName);
      const servers = yield* Effect.forEach(
        entries,
        ({ name, entry }): Effect.Effect<HoustonAgentToolsServerStatus, ServerSettingsError> =>
          entry.enabled
            ? Effect.gen(function* () {
                const fingerprint = fingerprintOf(entry);
                const cached = cache.get(fingerprint);
                if (cached !== undefined) return statusOf(name, entry, cached);
                const result = yield* runProbe(name, entry);
                cache.set(fingerprint, result);
                return statusOf(name, entry, result);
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
