import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  type ServerProvider,
  type Project as ProjectRecord,
  type ModelSelection,
  type RuntimeMode,
  type OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
} from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as DocumentText from "../../../provider/DocumentText.ts";
import { OrchestratorRuntimeModeAboveCeilingError } from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as WorktreeRootGuard from "../../../project/WorktreeRootGuard.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectRequests from "../../../houston/projects/ProjectRequests.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";
import * as WorkspaceHandlers from "../../../houston/workspaceToolkit/handlers.ts";
import { WorkspaceToolkit } from "../../../houston/workspaceToolkit/tools.ts";
import {
  layerNoWorkspaces,
  layerWorkspaces,
} from "../../../houston/workspaceToolkit/workspaceToolkit.testkit.ts";
import type { HoustonLayoutWorkspaceService } from "../../../houston/layoutWorkspaces.ts";

const clientLaunchHarness = (input: {
  readonly runtimeModeCeiling: RuntimeMode;
  readonly defaultRuntimeMode?: RuntimeMode;
  readonly fallbackModel?: ModelSelection;
  readonly providers?: readonly ServerProvider[];
  /** Where Settings saves a project's model; the legacy project field stays null. */
  readonly overrideModel?: ModelSelection;
  readonly launched: Array<ThreadLaunch.ThreadLaunchInput>;
  readonly workspaceRoot?: string;
  readonly checkWorktreeBase?: ThreadLaunch.ThreadLaunchService["Service"]["checkWorktreeBase"];
  readonly webOrigin?: string;
  /** The orchestrator refuses the new thread's mode, as under a managed ceiling. */
  readonly refusedByCeiling?: true;
  /** The workspace service a launch places threads with; default holds no workspaces. */
  readonly workspaces?: Layer.Layer<HoustonLayoutWorkspaceService>;
  /** Runs when the launch fake accepts a thread, as the projection would record it. */
  readonly onLaunched?: (launch: ThreadLaunch.ThreadLaunchInput) => Effect.Effect<void>;
  /** A live calling thread, so a tool below full access can ask it. */
  readonly thread?: OrchestrationV2ThreadShell;
  /** Records projects a full-access approval path creates. */
  readonly createdProjects?: Array<Project.ProjectCreateInput>;
  /** Where Settings places managed worktrees, for the root guard. */
  readonly worktreesDirectory?: string;
  /** Projects the root guard can name as the owner of those worktrees. */
  readonly worktreeProjects?: ReadonlyArray<WorktreeRootGuard.WorktreeRootProject>;
}) => {
  const projectId = ProjectId.make("project:client-target");
  const modelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus",
  };
  // The project's own default model, which a test can clear between launches.
  const projectDefaults: { model: ModelSelection | null } = {
    model: input.overrideModel === undefined ? modelSelection : null,
  };
  const layerDependencies = Layer.mergeAll(
    input.workspaces ?? layerNoWorkspaces,
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(input.providers ?? []),
    }),
    ServerSettings.layerTest({
      fallbackModelSelection: input.fallbackModel ?? null,
      ...(input.worktreesDirectory === undefined
        ? {}
        : { worktreesDirectory: input.worktreesDirectory }),
      ...(input.defaultRuntimeMode === undefined
        ? {}
        : { defaultRuntimeMode: input.defaultRuntimeMode }),
      ...(input.overrideModel === undefined
        ? {}
        : {
            projectSettingsFolded: true,
            projectSettingsOverrides: {
              [projectId]: { defaultModelSelection: input.overrideModel },
            },
          }),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "client:session-1",
      thread:
        input.thread === undefined
          ? undefined
          : {
              threadId: input.thread.id,
              providerSessionId: "session-1",
              providerInstanceId: input.thread.providerInstanceId,
            },
      client: {
        sessionId: "session-1",
        label: "Claude Code",
        access: input.runtimeModeCeiling,
        webOrigin: input.webOrigin,
      },
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      // A thread exists once a launch started it.
      listProjectThreads: () =>
        Effect.succeed(
          input.launched.map(
            (launch) =>
              ({
                id: launch.threadId,
                projectId: launch.projectId,
                title: launch.title,
                status: "idle",
                deletedAt: null,
              }) as unknown as OrchestrationV2ThreadShell,
          ),
        ),
      getThreadShell: (threadId) => {
        if (input.thread !== undefined && input.thread.id === threadId) {
          return Effect.succeed(input.thread);
        }
        const launch = input.launched.find((candidate) => candidate.threadId === threadId);
        return Effect.succeed(
          launch === undefined
            ? null
            : ({
                id: launch.threadId,
                projectId: launch.projectId,
                modelSelection: launch.modelSelection,
                deletedAt: null,
              } as unknown as OrchestrationV2ThreadShell),
        );
      },
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      checkWorktreeBase: input.checkWorktreeBase ?? (() => Effect.void),
      launch: (launch) => {
        input.launched.push(launch);
        if (input.refusedByCeiling) {
          return Effect.fail(
            new ThreadLaunch.ThreadLaunchError({
              operation: "create-thread",
              commandId: launch.commandId,
              projectId: launch.projectId,
              cause: new OrchestratorRuntimeModeAboveCeilingError({
                commandId: launch.commandId,
                threadId: launch.threadId ?? ThreadId.make("thread:refused"),
                refused: "mode",
                runtimeMode: launch.runtimeMode,
                maxRuntimeMode: "approval-required",
                organization: "Example Corp",
              }),
            }),
          );
        }
        return (input.onLaunched?.(launch) ?? Effect.void).pipe(
          Effect.as({
            threadId: launch.threadId,
            projection: {
              thread: {
                id: launch.threadId,
                projectId: launch.projectId,
                title: launch.title,
                modelSelection: launch.modelSelection,
              },
              runs: [],
            },
            resumed: false,
          } as unknown as ThreadLaunch.ThreadLaunchResult),
        );
      },
    }),
    Layer.mock(Project.ProjectService)({
      assertWorkspaceRootAllowed: (workspaceRoot) =>
        Effect.gen(function* () {
          const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
          const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
          const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
          const path = yield* Effect.serviceOption(Path.Path);
          if (
            Option.isNone(config) ||
            Option.isNone(settings) ||
            Option.isNone(fileSystem) ||
            Option.isNone(path)
          ) {
            return;
          }
          const notice = yield* WorktreeRootGuard.resolveWorktreeRootNotice(
            {
              config: config.value,
              settings: settings.value,
              fileSystem: fileSystem.value,
              path: path.value,
              home: yield* HostProcess.HomeDirectory,
            },
            { workspaceRoot, projects: input.worktreeProjects ?? [] },
          );
          if (notice !== null) {
            return yield* new Project.ProjectWorkspaceRootError({ workspaceRoot, notice });
          }
        }),
      create: (createInput) => {
        input.createdProjects?.push(createInput);
        return Effect.succeed({
          id: createInput.projectId,
          title: createInput.title,
          workspaceRoot: createInput.workspaceRoot,
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: null,
          defaultThreadEnvMode: null,
          autoPull: false,
          projectIcon: null,
          scripts: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          deletedAt: null,
        } as unknown as ProjectRecord);
      },
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({
                id,
                workspaceRoot: input.workspaceRoot ?? "/projects/client-target",
                defaultModelSelection: projectDefaults.model,
              } as unknown as ProjectRecord)
            : Option.none(),
        ),
    }),
    Layer.mock(PeerForwarding.PeerForwarding)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  ).pipe(
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "houston-client-launch-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { projectId, modelSelection, projectDefaults, dependencies: layerDependencies };
};

it.effect(
  "a client launches with the project's default model and mode, capped at its ceiling",
  () =>
    Effect.gen(function* () {
      const launchWith = Effect.fn("test.launchWith")(function* (
        runtimeModeCeiling: RuntimeMode,
        defaultRuntimeMode: RuntimeMode,
        params: {
          readonly title: string;
          readonly message?: string;
          readonly runtimeMode?: RuntimeMode;
          readonly targeted?: false;
          readonly overrideModel?: ModelSelection;
          readonly webOrigin?: string;
          readonly refusedByCeiling?: true;
        },
      ) {
        const { targeted, overrideModel, webOrigin, refusedByCeiling, ...input } = params;
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        const { projectId, modelSelection, dependencies } = clientLaunchHarness({
          runtimeModeCeiling,
          defaultRuntimeMode,
          launched,
          ...(overrideModel === undefined ? {} : { overrideModel }),
          ...(webOrigin === undefined ? {} : { webOrigin }),
          ...(refusedByCeiling === undefined ? {} : { refusedByCeiling }),
        });
        const toolkit = yield* ProjectToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
              Layer.provide(dependencies),
            ),
          ),
        );
        const result = yield* toolkit
          .handle("houston_thread_launch", targeted === false ? input : { ...input, projectId })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        return { result: result.at(-1)?.result, launched, projectId, modelSelection };
      });

      const belowCeiling = yield* launchWith("full-access", "approval-required", {
        title: "Fix",
        message: "Fix the bug",
      });
      expect(belowCeiling.result).toMatchObject({
        projectId: belowCeiling.projectId,
        modelSelection: belowCeiling.modelSelection,
        link: `<houston-thread://v2/environment/${belowCeiling.launched[0]?.threadId}>`,
      });
      expect(belowCeiling.launched[0]?.runtimeMode).toBe("approval-required");
      expect(belowCeiling.launched[0]?.initialMessage?.senderThreadId).toBeUndefined();

      const aboveCeiling = yield* launchWith("auto-accept-edits", "full-access", {
        title: "Fix",
        webOrigin: "https://box.example.ts.net",
      });
      expect(aboveCeiling.launched[0]?.runtimeMode).toBe("auto-accept-edits");
      expect(aboveCeiling.result).toMatchObject({
        link: `https://box.example.ts.net/environment/${encodeURIComponent(aboveCeiling.launched[0]?.threadId ?? "")}`,
      });

      const requested = yield* launchWith("full-access", "approval-required", {
        title: "Fix",
        runtimeMode: "auto",
      });
      expect(requested.launched[0]?.runtimeMode).toBe("auto");

      const escalated = yield* launchWith("auto-accept-edits", "auto-accept-edits", {
        title: "Fix",
        runtimeMode: "full-access",
      });
      expect(escalated.result).toMatchObject({ code: "runtime_mode_escalation_denied" });
      expect(escalated.launched).toHaveLength(0);

      const untargeted = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        targeted: false,
      });
      expect(untargeted.result).toMatchObject({ code: "target_required" });

      const overrideModel = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-settings",
      };
      const fromSettings = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        overrideModel,
      });
      expect(fromSettings.launched[0]?.modelSelection).toEqual(overrideModel);

      // An administrator's ceiling the orchestrator enforces is named, not reported as unavailable.
      const managed = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        refusedByCeiling: true,
      });
      expect(managed.result).toMatchObject({
        code: "invalid_request",
        message: "Example Corp limits threads to Supervised.",
      });
    }),
);

it.effect(
  "a launch asked for a result passes the schema on, and refuses what cannot return one",
  () =>
    Effect.gen(function* () {
      const outputSchema = { type: "object", properties: { verdict: { type: "string" } } };
      const launchWith = Effect.fn("test.launchWithOutput")(function* (params: {
        readonly message?: string;
        readonly outputSchema?: Record<string, unknown>;
      }) {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        const { projectId, dependencies } = clientLaunchHarness({
          runtimeModeCeiling: "full-access",
          launched,
        });
        const toolkit = yield* ProjectToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
              Layer.provide(dependencies),
            ),
          ),
        );
        const result = yield* toolkit
          .handle("houston_thread_launch", { title: "Review", projectId, ...params } as never)
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        return { result: result.at(-1)?.result, launched };
      });

      const asked = yield* launchWith({ message: "Review the change", outputSchema });
      expect(asked.launched[0]?.initialMessage?.outputSchema).toEqual(outputSchema);

      const plain = yield* launchWith({ message: "Review the change" });
      expect(plain.launched[0]?.initialMessage?.outputSchema).toBeUndefined();

      // A result is asked for in a message, so there must be one to ask in.
      const noMessage = yield* launchWith({ outputSchema });
      expect(noMessage.result).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("outputSchema needs a message"),
      });
      expect(noMessage.launched).toHaveLength(0);

      const command = yield* launchWith({ message: "/compact", outputSchema });
      expect(command.result).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("/compact"),
      });
      expect(command.launched).toHaveLength(0);

      const unusable = yield* launchWith({
        message: "Review",
        outputSchema: { $ref: "#/$defs/Missing" },
      });
      expect(unusable.result).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("not a usable JSON Schema"),
      });
      expect(unusable.launched).toHaveLength(0);
    }),
);

it.effect("a launch steps an inherited mode down to the provider's, and refuses one it lacks", () =>
  Effect.gen(function* () {
    // Pi offers no Auto; a mode a provider lacks would run as Supervised.
    const pi = ProviderInstanceId.make("pi");
    const launchPi = Effect.fn("test.launchPi")(function* (runtimeMode?: RuntimeMode) {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, dependencies } = clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        providers: [
          {
            instanceId: pi,
            driver: ProviderDriverKind.make("pi"),
            enabled: true,
            installed: true,
            status: "ready",
            version: null,
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00Z",
            models: [],
            slashCommands: [],
            skills: [],
            supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
          },
        ],
      });
      const toolkit = yield* ProjectToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
            Layer.provide(dependencies),
          ),
        ),
      );
      const result = yield* toolkit
        .handle("houston_thread_launch", {
          projectId,
          title: "Fix",
          modelSelection: { instanceId: pi, model: "pi-model" },
          ...(runtimeMode === undefined ? {} : { runtimeMode }),
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      return { result: result.at(-1)?.result, launched };
    });

    const inherited = yield* launchPi();
    expect(inherited.launched[0]?.runtimeMode).toBe("auto-accept-edits");

    const requested = yield* launchPi("auto");
    expect(requested.result).toMatchObject({ code: "invalid_request" });
    expect(requested.launched).toHaveLength(0);

    const offered = yield* launchPi("approval-required");
    expect(offered.launched[0]?.runtimeMode).toBe("approval-required");
  }),
);

it.effect("a launch retried with the same clientRequestId replays the first one", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const { projectId, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const launch = (clientRequestId: string | undefined) =>
      toolkit
        .handle("houston_thread_launch", {
          title: "Fix",
          projectId,
          message: "Fix the bug",
          ...(clientRequestId === undefined ? {} : { clientRequestId }),
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    yield* launch("fix-1");
    yield* launch("fix-1");
    yield* launch("fix-2");
    yield* launch(undefined);
    yield* launch(undefined);
    const ids = launched.map((input) => [input.commandId, input.threadId]);
    // The same key sends the same command and thread ids, which the launch
    // service replays instead of starting a second thread.
    expect(ids[0]).toEqual(ids[1]);
    expect(ids[0]?.[0]).toMatch(/^mcp:launch:[0-9a-f]{64}$/);
    expect(ids[2]).not.toEqual(ids[0]);
    // Without a key every launch is new.
    expect(ids[3]).not.toEqual(ids[4]);
  }),
);

it.effect("a launch key of any length or content gives a short id and never a defect", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const { projectId, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const launch = (clientRequestId: string) =>
      toolkit
        .handle("houston_thread_launch", { title: "Fix", projectId, clientRequestId })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    // Percent-encoding would grow this six times; scratch folders are named from the id.
    yield* launch("\u00e9".repeat(256));
    expect(launched.map((input) => input.commandId)).toEqual([
      expect.stringMatching(/^mcp:launch:[0-9a-f]{64}$/),
    ]);

    const loneSurrogate = yield* launch("key-\ud800").pipe(Effect.exit);
    expect(Exit.isFailure(loneSurrogate) && Cause.hasDies(loneSurrogate.cause)).toBe(false);
    expect(launched).toHaveLength(1);
  }),
);

it.effect("a retried launch replays after the project loses its default model", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const { projectId, modelSelection, projectDefaults, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const launch = toolkit
      .handle("houston_thread_launch", { title: "Fix", projectId, clientRequestId: "fix-1" })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    yield* launch;
    projectDefaults.model = null;
    const retried = (yield* launch).at(-1)?.result;
    expect(retried).toMatchObject({ projectId, modelSelection });
    expect(launched.map((input) => input.threadId)).toEqual([
      launched[0]?.threadId,
      launched[0]?.threadId,
    ]);
  }),
);

it.effect("a launch binds only an existing checkout that is one of the project's worktrees", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-launch-worktree-" });
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "feature");
    const outside = path.join(root, "outside");
    yield* fileSystem.makeDirectory(repo);
    yield* fileSystem.makeDirectory(outside);

    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const { projectId, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
      workspaceRoot: repo,
    });
    const git = yield* GitVcsDriver.GitVcsDriver.pipe(Effect.provide(dependencies));
    for (const args of [
      ["init", "-b", "main"],
      ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
      ["worktree", "add", "-b", "feature", worktree],
    ]) {
      yield* git.execute({ operation: "test.setupRepo", cwd: repo, args });
    }
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const launchInto = (worktreePath: string) =>
      toolkit
        .handle("houston_thread_launch", {
          title: "Fix",
          projectId,
          workspaceStrategy: { type: "existing_worktree", worktreePath },
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    expect((yield* launchInto(worktree)).at(-1)?.result).toMatchObject({ projectId });
    expect((yield* launchInto(repo)).at(-1)?.result).toMatchObject({ projectId });
    for (const elsewhere of [outside, path.join(worktree, "..", "outside"), "/"]) {
      expect((yield* launchInto(elsewhere)).at(-1)?.result).toMatchObject({
        code: "invalid_request",
      });
    }
    expect(launched.map((launch) => launch.workspaceStrategy)).toEqual([
      { type: "existing_worktree", worktreePath: worktree },
      { type: "existing_worktree", worktreePath: repo },
    ]);

    yield* fileSystem.remove(worktree, { recursive: true });
    yield* fileSystem.makeDirectory(worktree);
    expect((yield* launchInto(worktree)).at(-1)?.result).toMatchObject({
      code: "invalid_request",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a launch into a new worktree creates nothing when its base ref has no commit", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const { projectId, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
      checkWorktreeBase: ({ projectId, workspaceStrategy }) =>
        workspaceStrategy.type === "worktree" && workspaceStrategy.baseRef === "houston/renamed"
          ? Effect.fail(
              new ThreadLaunch.ThreadLaunchBaseRefError({
                projectId,
                projectTitle: "Client target",
                workspaceRoot: "/projects/client-target",
                baseRef: workspaceStrategy.baseRef,
              }),
            )
          : Effect.void,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const launchFrom = (baseRef: string) =>
      toolkit
        .handle("houston_thread_launch", {
          title: "Fix",
          projectId,
          workspaceStrategy: { type: "worktree", baseRef, startFromOrigin: false },
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    const refused = (yield* launchFrom("houston/renamed")).at(-1)?.result;
    expect(refused).toMatchObject({ code: "invalid_request" });
    expect((refused as { message: string }).message).toContain(
      'Base ref "houston/renamed" does not resolve to a commit in project "Client target" (/projects/client-target). No thread was created.',
    );
    expect(launched).toHaveLength(0);

    expect((yield* launchFrom("main")).at(-1)?.result).toMatchObject({ projectId });
    expect(launched).toHaveLength(1);
  }),
);

it.effect("a retried worktree launch replays after its base ref is gone", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const base = { exists: true };
    const { projectId, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
      checkWorktreeBase: ({ projectId, workspaceStrategy }) =>
        base.exists || workspaceStrategy.type !== "worktree"
          ? Effect.void
          : Effect.fail(
              new ThreadLaunch.ThreadLaunchBaseRefError({
                projectId,
                projectTitle: "Client target",
                workspaceRoot: "/projects/client-target",
                baseRef: workspaceStrategy.baseRef,
              }),
            ),
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const launch = toolkit
      .handle("houston_thread_launch", {
        title: "Fix",
        projectId,
        clientRequestId: "fix-worktree",
        workspaceStrategy: { type: "worktree", baseRef: "feature", startFromOrigin: false },
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    yield* launch;
    base.exists = false;
    expect((yield* launch).at(-1)?.result).toMatchObject({ projectId });
    expect(launched.map((input) => input.threadId)).toEqual([
      launched[0]?.threadId,
      launched[0]?.threadId,
    ]);
  }),
);

it.effect("a client launches with the fallback for an exhausted default", () =>
  Effect.gen(function* () {
    const launched: ThreadLaunch.ThreadLaunchInput[] = [];
    const fallbackModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };
    const providers: ServerProvider[] = ["claudeAgent", "codex"].map((driver) => ({
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      status: "ready",
      version: null,
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00Z",
      models: [],
      slashCommands: [],
      skills: [],
      ...(driver === "claudeAgent"
        ? {
            usageLimits: {
              checkedAt: "2026-01-01T00:00:00Z",
              windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
            },
          }
        : {}),
    }));
    const { projectId, dependencies } = clientLaunchHarness({
      runtimeModeCeiling: "full-access",
      launched,
      fallbackModel,
      providers,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const result = yield* toolkit
      .handle("houston_thread_launch", {
        projectId,
        title: "Fallback",
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(result.at(-1)?.result).toMatchObject({
      modelSelection: fallbackModel,
    });
    expect(launched[0]?.modelSelection).toEqual(fallbackModel);
  }),
);

it.effect("deleting a project through MCP also discards its clone record", () =>
  Effect.gen(function* () {
    const discarded: Array<ProjectId> = [];
    const harness = clientLaunchHarness({ runtimeModeCeiling: "full-access", launched: [] });
    const dependencies = Layer.merge(
      harness.dependencies,
      Layer.mergeAll(
        Layer.mock(Project.ProjectService)({
          delete: (input) =>
            Effect.succeed({
              id: input.projectId,
              title: "client-target",
              workspaceRoot: "/projects/client-target",
              repositoryIdentity: null,
              faviconPath: null,
              defaultModelSelection: null,
              defaultThreadEnvMode: null,
              autoPull: false,
              projectIcon: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              deletedAt: "2026-01-01T00:00:00.000Z",
            }),
        }),
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({
          discard: (projectId) => Effect.sync(() => void discarded.push(projectId)),
        }),
      ),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );

    yield* toolkit
      .handle("houston_project_delete", { projectId: harness.projectId })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    expect(discarded).toEqual([harness.projectId]);
  }),
);

it.effect("an update the project refuses tells the agent why", () =>
  Effect.gen(function* () {
    const harness = clientLaunchHarness({ runtimeModeCeiling: "full-access", launched: [] });
    const detail = "Project monograms must contain at most two characters.";
    const dependencies = Layer.merge(
      harness.dependencies,
      Layer.mock(Project.ProjectService)({
        update: (input) =>
          Effect.fail(new Project.ProjectInvalidError({ projectId: input.projectId, detail })),
      }),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );

    const refused = yield* toolkit
      .handle("houston_project_update", {
        projectId: harness.projectId,
        projectIcon: { kind: "monogram", text: "ABC", color: "blue" },
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    expect(refused.at(-1)?.result).toMatchObject({ code: "invalid_request", message: detail });
  }),
);

it.effect(
  "an agent makes a workspace, launches three threads into it, moves one to a second workspace, lists both and deletes one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const projectId = ProjectId.make("project:client-target");
        const workspaces = yield* layerWorkspaces.pipe(Layer.build);
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        const harness = clientLaunchHarness({
          runtimeModeCeiling: "full-access",
          launched,
          workspaces: Layer.succeedContext(workspaces),
        });
        const dependencies = harness.dependencies;
        const launchToolkit = yield* ProjectToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
              Layer.provide(dependencies),
            ),
          ),
        );
        const workspaceToolkit = yield* WorkspaceToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(WorkspaceHandlers.layer).pipe(
              Layer.provide(dependencies),
            ),
          ),
        );
        const run = <T extends { handle: unknown }>(toolkit: T, name: string, input: object) =>
          (
            toolkit.handle as unknown as (
              name: string,
              input: object,
            ) => Effect.Effect<Stream.Stream<{ result: unknown }>>
          )(name, input).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((results) => results.at(-1)?.result as any),
            Effect.provide(dependencies),
          );

        const review = yield* run(workspaceToolkit, "houston_workspace_create", { name: "Review" });
        expect(review).toMatchObject({ name: "Review", threadIds: [] });

        const threadIds: string[] = [];
        for (const title of ["one", "two", "three"]) {
          const result = yield* run(launchToolkit, "houston_thread_launch", {
            projectId,
            title,
            workspace: { workspaceId: review.workspaceId },
          });
          expect(result.workspace).toEqual({ placed: true, workspaceId: review.workspaceId });
          expect(result.grid).toEqual({ placed: true, gridId: review.workspaceId });
          threadIds.push(result.threadId);
        }

        const docs = yield* run(workspaceToolkit, "houston_workspace_create", { name: "Docs" });
        const moved = yield* run(workspaceToolkit, "houston_workspace_add_thread", {
          workspaceId: docs.workspaceId,
          threadId: threadIds[1],
        });
        expect(moved.threadIds).toEqual([threadIds[1]]);

        const listed = yield* run(workspaceToolkit, "houston_workspace_list", {});
        expect(
          listed.workspaces.map((workspace: any) => [
            workspace.name,
            workspace.threads.map((thread: any) => [thread.threadId, thread.title]),
          ]),
        ).toEqual([
          // The workspace every database starts with.
          ["Workspace 1", []],
          [
            "Review",
            [
              [threadIds[0], "one"],
              [threadIds[2], "three"],
            ],
          ],
          ["Docs", [[threadIds[1], "two"]]],
        ]);

        expect(
          yield* run(workspaceToolkit, "houston_workspace_delete", {
            workspaceId: review.workspaceId,
          }),
        ).toEqual({ deleted: true });
        const remaining = yield* run(workspaceToolkit, "houston_workspace_list", {});
        expect(remaining.workspaces.map((workspace: any) => workspace.name)).toEqual([
          "Workspace 1",
          "Docs",
        ]);
        // The deleted workspace's threads moved to the first workspace.
        expect(remaining.workspaces[0].threads.map((thread: any) => thread.threadId)).toEqual([
          threadIds[0],
          threadIds[2],
        ]);

        const named = yield* run(launchToolkit, "houston_thread_launch", {
          projectId,
          title: "four",
          grid: { newGridName: "Fresh" },
        });
        expect(named.workspace).toMatchObject({ placed: true });
        expect(named.grid).toMatchObject({ placed: true });
        const refused = yield* run(launchToolkit, "houston_thread_launch", {
          projectId,
          title: "five",
          workspace: { workspaceId: "ghost" },
        });
        expect(refused.threadId).toBeTypeOf("string");
        expect(refused.workspace).toMatchObject({ placed: false, workspaceId: "ghost" });
        expect(refused.workspace.error).toContain("ghost");
      }),
    ),
);

const callingThread = (input: {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
}): OrchestrationV2ThreadShell =>
  ({
    id: input.id,
    projectId: input.projectId,
    modelSelection: input.modelSelection,
    providerInstanceId: input.modelSelection.instanceId,
    runtimeMode: input.runtimeMode,
    interactionMode: "default",
    archivedAt: null,
    deletedAt: null,
    activeRunId: RunId.make("run:approval"),
    pendingBackgroundTasks: [],
  }) as unknown as OrchestrationV2ThreadShell;

it.effect("refuses a project root inside the managed worktrees directory and names the owner", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-mcp-worktree-guard-" });
    const configured = path.join(root, "worktrees");
    const ownerRoot = path.join(root, "houston");
    const candidate = path.join(configured, "houston");
    yield* fs.makeDirectory(ownerRoot, { recursive: true });
    yield* fs.makeDirectory(candidate, { recursive: true });
    const createdProjects: Array<Project.ProjectCreateInput> = [];
    const ownerId = ProjectId.make("project:owner");
    const harness = clientLaunchHarness({
      runtimeModeCeiling: "full-access",
      launched: [],
      createdProjects,
      worktreesDirectory: configured,
      worktreeProjects: [{ id: ownerId, title: "Houston", workspaceRoot: ownerRoot }],
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
          Layer.provide(harness.dependencies),
        ),
      ),
    );
    const result = yield* toolkit
      .handle("houston_project_create", {
        title: "Houston",
        workspaceRoot: candidate,
        reason: "The folder holds the repository.",
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(harness.dependencies));

    expect(result.at(-1)?.result).toMatchObject({
      code: "invalid_request",
      message: "This folder holds Houston's worktrees of Houston. Start threads in that project.",
    });
    expect(createdProjects).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("full access adds the project without asking", () =>
  Effect.gen(function* () {
    const createdProjects: Array<Project.ProjectCreateInput> = [];
    const harness = clientLaunchHarness({
      runtimeModeCeiling: "full-access",
      launched: [],
      createdProjects,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
          Layer.provide(harness.dependencies),
        ),
      ),
    );
    const result = yield* toolkit
      .handle("houston_project_create", {
        title: "Research",
        workspaceRoot: "/work/nps-research",
        reason: "The repository holds the code.",
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(harness.dependencies));

    expect(result.at(-1)?.result).toMatchObject({
      id: createdProjects[0]?.projectId,
      workspaceRoot: "/work/nps-research",
    });
    expect(createdProjects).toHaveLength(1);
    expect(createdProjects[0]?.workspaceRoot).toBe("/work/nps-research");
  }),
);

it.effect("a client with no thread to ask is refused and told how to add the project", () =>
  Effect.gen(function* () {
    const createdProjects: Array<Project.ProjectCreateInput> = [];
    const harness = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched: [],
      createdProjects,
    });
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
          Layer.provide(harness.dependencies),
        ),
      ),
    );
    const refused = yield* toolkit
      .handle("houston_project_create", {
        title: "Research",
        workspaceRoot: "/work/nps-research",
        reason: "The repository holds the code.",
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(harness.dependencies));

    const refusal = refused.at(-1)?.result as { readonly message: string } | undefined;
    expect(refusal).toMatchObject({ code: "capability_denied" });
    if (refusal === undefined) throw new Error("expected a refusal");
    expect(refusal.message).toContain("Add the folder as a project in the app");
    expect(createdProjects).toHaveLength(0);
  }),
);

it.effect("a live thread below full access asks its user, then launches there", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const threadId = ThreadId.make("thread:approval");
    const harness = clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
    });
    const thread = callingThread({
      id: threadId,
      projectId: harness.projectId,
      modelSelection: harness.modelSelection,
      runtimeMode: "auto",
    });
    const requests: Array<{
      readonly workspaceRoot?: string;
      readonly title: string;
      readonly reason?: string;
      readonly clientRequestId?: string;
    }> = [];
    const dependencies = Layer.merge(
      clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        thread,
      }).dependencies,
      Layer.mock(ProjectRequests.ProjectRequests)({
        request: (input) => {
          requests.push(input as never);
          return Effect.succeed({
            id: harness.projectId,
            title: "Research",
            workspaceRoot: "/work/nps-research",
            repositoryIdentity: null,
            faviconPath: null,
            defaultModelSelection: null,
            defaultThreadEnvMode: null,
            autoPull: false,
            projectIcon: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          } as never);
        },
      }),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const run = <T>(name: string, input: object) =>
      (
        toolkit.handle as unknown as (
          name: string,
          input: object,
        ) => Effect.Effect<Stream.Stream<{ result: T }>>
      )(name, input).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((results) => results.at(-1)?.result as T),
        Effect.provide(dependencies),
      );

    const created = yield* run<{ id: string }>("houston_project_create", {
      title: "Research",
      workspaceRoot: "/work/nps-research",
      reason: "The repository holds the code.",
      clientRequestId: "add-1",
    });
    expect(requests[0]).toMatchObject({
      workspaceRoot: "/work/nps-research",
      reason: "The repository holds the code.",
      clientRequestId: "add-1",
    });
    expect(created.id).toBe(harness.projectId);

    yield* run("houston_thread_launch", { projectId: created.id, title: "Next" });
    expect(launched[0]?.projectId).toBe(created.id);
    expect(launched[0]?.runtimeMode).toBe("auto");
  }),
);
