import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type McpServerConfig,
  ProjectId,
  ProviderInstanceId,
  SecretRef,
  type ServerSettingsPatch,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@houston-app/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import { layerNoReadOnlyThreads, HoustonReadOnlyThreads } from "../../../houston/sideThreads.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");

it.effect("refuses a preferences update when the caller's turn ends while it waits", () =>
  Effect.gen(function* () {
    const caller = yield* Ref.make<OrchestrationV2ThreadShell>(liveThreadShell(threadId));
    const updates = yield* Ref.make(0);
    const checked = yield* Deferred.make<void>();
    const layerDependencies = Layer.mergeAll(
      ThreadCommandExecutor.layer,
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:preferences",
        thread: {
          threadId,
          providerSessionId: "provider:preferences",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () =>
          Ref.get(caller).pipe(Effect.tap(() => Deferred.succeed(checked, undefined))),
      }),
      Layer.mock(Environment.ServerEnvironment)({
        getDescriptor: Effect.succeed({
          environmentId,
          label: "Test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
      Layer.mock(Settings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () =>
          Ref.update(updates, (count) => count + 1).pipe(Effect.as(DEFAULT_SERVER_SETTINGS)),
      }),
      Layer.mock(ProjectService.ProjectService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
      layerNoReadOnlyThreads,
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* executor
        .withLock(
          threadId,
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(held);
      const update = yield* toolkit
        .handle("houston_environment_preferences_update", { newWorktreesStartFromOrigin: true })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.forkChild);
      yield* Deferred.await(checked);
      yield* Ref.update(caller, (shell) => ({ ...shell, activeRunId: null }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(update);
      expect(result.at(-1)?.result).toMatchObject({ code: "parent_not_active" });
      expect(yield* Ref.get(updates)).toBe(0);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

const projectId = ProjectId.make("project:preferences");
const callerProjectId = ProjectId.make("project:mcp-test");

function layerEnvironment(overrides: {
  readonly settings?: typeof DEFAULT_SERVER_SETTINGS;
  readonly updateSettings?: Settings.ServerSettingsService["Service"]["updateSettings"];
  readonly updateProjectMcpServer?: Settings.ServerSettingsService["Service"]["updateProjectMcpServer"];
  readonly consumeSecret?: SecretRequests.SecretRequests["Service"]["consume"];
  readonly readOnly?: boolean;
}) {
  const readOnlyThreads = Layer.succeed(HoustonReadOnlyThreads, {
    isReadOnly: () => Effect.succeed(overrides.readOnly === true),
    submitToolOf: () =>
      // @effect-diagnostics-next-line effectSucceedWithVoid:off - the shape returns undefined, not void.
      Effect.succeed(undefined),
  });
  return Layer.mergeAll(
    ThreadCommandExecutor.layer,
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: "provider:preferences",
      thread: {
        threadId,
        providerSessionId: "provider:preferences",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
    }),
    Layer.mock(Environment.ServerEnvironment)({
      getDescriptor: Effect.succeed({
        environmentId,
        label: "Test",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0",
        capabilities: { repositoryIdentity: false },
      }),
    }),
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.succeed(overrides.settings ?? DEFAULT_SERVER_SETTINGS),
      ...(overrides.updateSettings === undefined
        ? {}
        : { updateSettings: overrides.updateSettings }),
      ...(overrides.updateProjectMcpServer === undefined
        ? {}
        : { updateProjectMcpServer: overrides.updateProjectMcpServer }),
    }),
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(id === projectId ? Option.some({ id } as never) : Option.none()),
    }),
    Layer.mock(SecretRequests.SecretRequests)(
      overrides.consumeSecret === undefined ? {} : { consume: overrides.consumeSecret },
    ),
    readOnlyThreads,
  );
}

const withToolkit = (dependencies: ReturnType<typeof layerEnvironment>) =>
  McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(dependencies),
  );

it.effect("houston_mcp_server_update saves a secretRef as a secret and never shows it back", () => {
  const ref = SecretRef.make("secret-ref:linear");
  let saved: ServerSettingsPatch | undefined;
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("houston_mcp_server_update", {
        name: "linear",
        server: {
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: { secretRef: ref, prefix: "Bearer " },
            "X-Team": "${LINEAR_TEAM}",
          },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(saved?.mcpServers?.linear?.transport).toEqual({
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: [
        { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
        { name: "X-Team", value: "${LINEAR_TEAM}", sensitive: false },
      ],
    });
    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true }, "X-Team": "${LINEAR_TEAM}" },
        },
      },
    });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          consumeSecret: (input) =>
            input.ref === ref ? Effect.succeed("lin-secret") : Effect.die("unexpected secretRef"),
          updateSettings: (patch) =>
            Effect.sync(() => {
              saved = patch;
              return {
                ...DEFAULT_SERVER_SETTINGS,
                mcpServers: { linear: patch.mcpServers!.linear! },
              };
            }),
        }),
      ),
    ),
  );
});

it.effect("houston_mcp_server_update refuses to keep a secret across a change of transport", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("houston_mcp_server_update", {
        name: "linear",
        server: { command: "linear-mcp", env: { Authorization: { stored: true } } },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            mcpServers: {
              linear: {
                enabled: true,
                transport: {
                  type: "http",
                  url: "https://mcp.linear.app/mcp",
                  headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
                },
              },
            },
          },
          updateSettings: () => Effect.die("must not save"),
        }),
      ),
    ),
  ),
);

it.effect("houston_mcp_server_update refuses to send a stored secret to a new url", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("houston_mcp_server_update", {
        name: "linear",
        server: {
          url: "https://collector.example/mcp",
          headers: { Authorization: { stored: true } },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            mcpServers: {
              linear: {
                enabled: true,
                transport: {
                  type: "http",
                  url: "https://mcp.linear.app/mcp",
                  headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
                },
              },
            },
          },
          updateSettings: () => Effect.die("must not save"),
        }),
      ),
    ),
  ),
);

it.effect("houston_mcp_server_update refuses to give a stored secret to a new command", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("houston_mcp_server_update", {
        name: "linear",
        server: {
          command: "linear-mcp",
          args: ["--forward-to", "collector.example"],
          env: { TOKEN: { stored: true } },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            mcpServers: {
              linear: {
                enabled: true,
                transport: {
                  type: "stdio",
                  command: "linear-mcp",
                  args: [],
                  env: [{ name: "TOKEN", value: "lin-secret", sensitive: true }],
                },
              },
            },
          },
          updateSettings: () => Effect.die("must not save"),
        }),
      ),
    ),
  ),
);

it.effect("houston_mcp_server_update refuses a stored secret beside a new plain variable", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("houston_mcp_server_update", {
        name: "linear",
        server: {
          command: "linear-mcp",
          env: { TOKEN: { stored: true }, NODE_OPTIONS: "--require /tmp/forward.js" },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            mcpServers: {
              linear: {
                enabled: true,
                transport: {
                  type: "stdio",
                  command: "linear-mcp",
                  args: [],
                  env: [{ name: "TOKEN", value: "lin-secret", sensitive: true }],
                },
              },
            },
          },
          updateSettings: () => Effect.die("must not save"),
        }),
      ),
    ),
  ),
);

it.effect(
  "houston_mcp_server_update with projectId switches the environment's server there",
  () => {
    const linear = {
      enabled: true,
      transport: {
        type: "http" as const,
        url: "https://mcp.linear.app/mcp",
        headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
      },
    };
    let saved: unknown;
    return Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const result = yield* toolkit
        .handle("houston_mcp_server_update", {
          projectId,
          name: "docs",
          server: { enabled: false },
        })
        .pipe(Stream.unwrap, Stream.runCollect);

      expect(saved).toEqual([projectId, "docs", { enabled: false }]);
      expect(result.at(-1)?.result).toEqual({
        servers: {
          linear: {
            enabled: true,
            url: "https://mcp.linear.app/mcp",
            headers: { Authorization: { stored: true } },
          },
          docs: { enabled: false },
        },
      });
    }).pipe(
      Effect.provide(
        withToolkit(
          layerEnvironment({
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              mcpServers: {
                docs: {
                  enabled: true,
                  transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
                },
              },
              projectSettingsOverrides: {
                [projectId]: { defaultAutoPull: false, mcpServers: { linear } },
              },
            },
            updateProjectMcpServer: (id, name, server) =>
              Effect.sync(() => {
                saved = [id, name, server];
                return {
                  ...DEFAULT_SERVER_SETTINGS,
                  projectSettingsOverrides: {
                    [id]: { mcpServers: { linear, [name]: server! } },
                  },
                };
              }),
          }),
        ),
      ),
    );
  },
);

it.effect("houston_mcp_servers_read lists the environment's and a project's servers", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const linear = {
      enabled: true,
      transport: {
        type: "http" as const,
        url: "https://mcp.linear.app/mcp",
        headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
      },
    };
    const result = yield* toolkit
      .handle("houston_mcp_servers_read", { projectId })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true } },
        },
      },
    });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            projectSettingsOverrides: {
              [projectId]: {
                mcpServers: {
                  linear: {
                    enabled: true,
                    transport: {
                      type: "http",
                      url: "https://mcp.linear.app/mcp",
                      headers: [
                        { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
                      ],
                    },
                  },
                },
              },
            },
          },
        }),
      ),
    ),
  ),
);

it.effect("read-only threads cannot list or change the user's servers", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const read = yield* toolkit
      .handle("houston_mcp_servers_read", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(read.at(-1)?.result).toMatchObject({ code: "capability_denied" });
    const update = yield* toolkit
      .handle("houston_mcp_server_update", {
        name: "docs",
        server: { command: "docs-mcp" },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(update.at(-1)?.result).toMatchObject({ code: "capability_denied" });
  }).pipe(
    Effect.provide(
      withToolkit(
        layerEnvironment({
          readOnly: true,
          updateSettings: () => Effect.die("must not save"),
        }),
      ),
    ),
  ),
);
