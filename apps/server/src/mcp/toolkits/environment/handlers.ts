import {
  AuthStandardClientScopes,
  type McpServerConfig,
  type McpServerName,
  type McpServerProjectOverride,
  type McpServerVariable,
  OrchestratorMcpFailure,
  type ProjectId,
  type SecretRef,
  type ServerSettings,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import { HoustonReadOnlyThreads } from "../../../houston/sideThreads.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

export function preferences(settings: ServerSettings) {
  const {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const characters = Array.from(sourceControlWritingStyle.customInstructions);
  return {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: characters.slice(0, 4000).join(""),
      truncated: characters.length > 4000,
    },
  };
}
type McpServerEntry = McpServerConfig | McpServerProjectOverride;

/** MCP servers as `houston_mcp_servers_read` shows them: a secret only as `{ stored }`. */
function mcpServersView(servers: { readonly [name: string]: McpServerEntry }) {
  const values = (variables: ReadonlyArray<McpServerVariable>) =>
    Object.fromEntries(
      variables.map((variable) => [
        variable.name,
        variable.sensitive ? { stored: variable.value !== "" } : variable.value,
      ]),
    );
  return {
    servers: Object.fromEntries(
      Object.entries(servers).map(([name, { enabled, transport }]) => [
        name,
        transport === undefined
          ? { enabled }
          : transport.type === "stdio"
            ? {
                enabled,
                command: transport.command,
                args: transport.args,
                env: values(transport.env),
              }
            : { enabled, url: transport.url, headers: values(transport.headers) },
      ]),
    ),
  };
}

type McpValue =
  | string
  | { readonly secretRef: SecretRef; readonly prefix?: string }
  | { readonly stored: true };
interface McpServerInput {
  readonly enabled?: boolean;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: { readonly [name: string]: McpValue };
  readonly url?: string;
  readonly headers?: { readonly [name: string]: McpValue };
}
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  if ((server.command === undefined) === (server.url === undefined)) {
    return yield* invalid("Give either `command` or `url`.");
  }
  if (server.command !== undefined && server.headers !== undefined) {
    return yield* invalid("`headers` go with `url`.");
  }
  if (server.url !== undefined && (server.args !== undefined || server.env !== undefined)) {
    return yield* invalid("`args` and `env` go with `command`.");
  }
  const entries = Object.entries(
    (server.command === undefined ? server.headers : server.env) ?? {},
  );
  // A stored secret survives only when everything that decides where it goes is unchanged: the
  // url, or the command and arguments, plus every plain variable (a new PATH, NODE_OPTIONS or
  // header can redirect it as well). Otherwise an agent could point a saved token at a new host.
  const transport = existing?.transport;
  const sameStrings = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
    left.length === right.length && left.every((value, index) => value === right[index]);
  const plainVariables = (variables: ReadonlyArray<readonly [string, string]>) =>
    [...variables]
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([name, value]) => [name, value]);
  const samePlainVariables =
    transport !== undefined &&
    sameStrings(
      plainVariables(
        entries.flatMap(([name, value]) =>
          typeof value === "string" ? [[name, value] as const] : [],
        ),
      ),
      plainVariables(
        (transport.type === "stdio" ? transport.env : transport.headers).flatMap((variable) =>
          variable.sensitive ? [] : [[variable.name, variable.value] as const],
        ),
      ),
    );
  const sameDestination =
    transport === undefined || !samePlainVariables
      ? false
      : transport.type === "http"
        ? server.url === transport.url
        : server.command === transport.command && sameStrings(server.args ?? [], transport.args);
  const stored = new Set(
    (!sameDestination
      ? []
      : transport!.type === "stdio"
        ? transport!.env
        : transport!.headers
    ).flatMap((variable) => (variable.sensitive && variable.value !== "" ? [variable.name] : [])),
  );
  // Checked before any secretRef is used: each one is good for a single save.
  for (const [name, value] of entries) {
    if (typeof value === "string") continue;
    if ("stored" in value && !stored.has(name)) {
      return yield* invalid(
        sameDestination || transport === undefined
          ? `No secret is stored for ${name}.`
          : `${name} was stored for ${transport.type === "http" ? transport.url : transport.command} with other settings; a new url, command, arguments or plain variable needs the secret again through request_secret.`,
      );
    }
    if ("secretRef" in value && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const secretRequests = yield* SecretRequests.SecretRequests;
  const variables = yield* Effect.forEach(
    entries,
    ([name, value]): Effect.Effect<McpServerVariable, OrchestratorMcpFailure> =>
      typeof value === "string"
        ? Effect.succeed({ name, value, sensitive: false })
        : "stored" in value
          ? Effect.succeed({ name, value: "", sensitive: true, valueRedacted: true })
          : secretRequests.consume({ ref: value.secretRef, projectId: projectId! }).pipe(
              Effect.mapError((error) => invalid(error.message)),
              Effect.map((secret) => ({
                name,
                value: (value.prefix ?? "") + secret,
                sensitive: true,
              })),
            ),
  );
  return {
    enabled: server.enabled ?? true,
    transport:
      server.command === undefined
        ? { type: "http" as const, url: server.url!, headers: variables }
        : {
            type: "stdio" as const,
            command: server.command,
            args: server.args ?? [],
            env: variables,
          },
  } satisfies McpServerConfig;
});

/** A project's entry: its own server, or with only `enabled`, a switch on the environment's. */
const projectServerEntry = Effect.fn("EnvironmentToolkit.projectServerEntry")(function* (
  server: McpServerInput,
  existing: McpServerProjectOverride | undefined,
  inherited: McpServerConfig | undefined,
  projectId: ProjectId | undefined,
) {
  if (server.command !== undefined || server.url !== undefined) {
    return yield* mcpServerConfig(server, existing, projectId);
  }
  if (server.args !== undefined || server.env !== undefined || server.headers !== undefined) {
    return yield* invalid(
      "Give `command` or `url`, or only `enabled` to switch the environment's.",
    );
  }
  if (inherited === undefined) {
    return yield* invalid("The environment has no server by that name to switch.");
  }
  return { enabled: server.enabled ?? true } satisfies McpServerProjectOverride;
});

const requireProject = Effect.fn("EnvironmentToolkit.requireProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid("The project was not found.");
});

/** A task's planner or reviewer may not list or change the user's servers. */
const refuseReadOnlyThread = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return;
  const readOnly = yield* HoustonReadOnlyThreads;
  if (yield* readOnly.isReadOnly(scope.thread.threadId)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Read-only threads get no MCP servers and cannot change them.",
    });
  }
});

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
/** Long enough for a window to save and connect with it, and no longer: an unused code dies. */
const CLIENT_PAIRING_TTL = Duration.minutes(3);
const LINK_CLIENT_NAME_PREFIX = "Houston · ";

export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
  houston_environment_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { descriptor, settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        serverVersion: descriptor.serverVersion,
        platform: descriptor.platform,
        preferences: preferences(current),
      };
    }),
  ),
  houston_peer_link_client_pairing: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const settings = yield* Settings.ServerSettingsService;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const enabled = yield* settings.getSettings.pipe(
        Effect.map((current) => current.linkedEnvironmentsEnabled),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Linked environments is off on this machine. Turn it on in Settings → App → Labs before pairing a client.",
        });
      }
      const client = scope.client;
      if (client?.linked !== true) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a linked environment may pair a client here.",
        });
      }
      if (client.access !== "full-access") {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Pairing a client needs a full-access link. This link's access is ${client.access}.`,
        });
      }
      // Never more than the client holds where it asked, nor more than a pairing code grants.
      const scopes = AuthStandardClientScopes.filter((scope) => input.scopes.includes(scope));
      if (scopes.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "The client holds no access a pairing code could carry.",
        });
      }
      const via = client.label.startsWith(LINK_CLIENT_NAME_PREFIX)
        ? client.label.slice(LINK_CLIENT_NAME_PREFIX.length)
        : client.label;
      const issued = yield* auth
        .createPairingLink({
          scopes,
          ttl: CLIENT_PAIRING_TTL,
          label: `${input.clientLabel} · via ${via}`,
        })
        .pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "This environment could not create a pairing code.",
              }),
          ),
        );
      return { credential: issued.credential, expiresAt: DateTime.formatIso(issued.expiresAt) };
    }),
  ),
  houston_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        const { settings } = yield* access;
        return preferences(
          yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
        );
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  houston_mcp_servers_read: McpToolAccess.reads(({ projectId }) =>
    refuseReadOnlyThread.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const { settings } = yield* access;
          const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
          if (projectId === undefined) return mcpServersView(current.mcpServers);
          yield* requireProject(projectId);
          return mcpServersView(current.projectSettingsOverrides[projectId]?.mcpServers ?? {});
        }),
      ),
    ),
  ),
  houston_mcp_server_update: McpToolAccess.writesEnvironment(({ projectId, name, server }, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        yield* refuseReadOnlyThread;
        const { caller } = yield* check;
        const { settings } = yield* access;
        const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
        const callerProjectId = caller?.projectId;
        if (projectId !== undefined) {
          yield* requireProject(projectId);
          const entry =
            server === null
              ? null
              : yield* projectServerEntry(
                  server,
                  current.projectSettingsOverrides[projectId]?.mcpServers?.[name],
                  current.mcpServers[name],
                  callerProjectId,
                );
          const saved = yield* settings
            .updateProjectMcpServer(projectId, name, entry)
            .pipe(Effect.mapError(unavailable));
          return mcpServersView(saved.projectSettingsOverrides[projectId]?.mcpServers ?? {});
        }
        const config =
          server === null
            ? null
            : yield* mcpServerConfig(server, current.mcpServers[name], callerProjectId);
        const patch: { readonly [key in McpServerName]: McpServerConfig | null } = {
          [name]: config,
        };
        const saved = yield* settings
          .updateSettings({ mcpServers: patch })
          .pipe(Effect.mapError(unavailable));
        return mcpServersView(saved.mcpServers);
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
});
