// @effect-diagnostics nodeBuiltinImport:off - fixture keys are derived lexically.
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import {
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type { ProviderInstance } from "@houston-app/provider-core/server/driver";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { ANTIGRAVITY_ADDITIONAL_DIRECTORIES } from "../provider/acp/AntigravityAcpSupport.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { type ThreadRepository, ThreadRepositoryResolver } from "../project/threadRepositories.ts";
import * as HoustonTaskFolders from "../houston/worktrees/TaskFolders.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const claudeInstanceId = ProviderInstanceId.make("claude");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
]);
/** Antigravity instances by the version their last status check found. */
const antigravityVersions = new Map<ProviderInstanceId, string | null>([
  [ProviderInstanceId.make("agy-1-5-22"), "1.5.22"],
  [ProviderInstanceId.make("agy-1-6-0"), "1.6.0"],
  [ProviderInstanceId.make("agy-1-10-0"), "1.10.0"],
  [ProviderInstanceId.make("agy-unversioned"), null],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    driverKind: antigravityVersions.has(instanceId) ? "antigravity" : instanceId,
    orchestrationAdapter: {
      supportsAdditionalDirectories: antigravityVersions.has(instanceId)
        ? ANTIGRAVITY_ADDITIONAL_DIRECTORIES
        : instanceId === claudeInstanceId,
    },
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
        version: antigravityVersions.get(instanceId) ?? null,
      } as ServerProvider),
    },
  }) as unknown as ProviderInstance;

const layerWithPolicy = (policy?: ManagedPolicySummary) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest({}, policy)),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () =>
          Effect.succeedSome({
            projectId,
            title: "Project",
            workspaceRoot: "/project-root",
            defaultModelSelection: null,
            defaultThreadEnvMode: null,
            autoPull: false,
            faviconPath: null,
            projectIcon: null,
            scripts: [],
            pinnedAt: null,
            archivedAt: null,
            createdAt: "2026-06-21T00:00:00.000Z",
            updatedAt: "2026-06-21T00:00:00.000Z",
            deletedAt: null,
          }),
      }),
    ),
  );

const layerTest = layerWithPolicy();

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );

  it.effect("names the repositories a thread works in, cwd first", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const fromProject = yield* policy.resolve({
        thread: makeThread({ now, worktreePath: null }),
        modelSelection,
      });
      assert.equal(fromProject.cwd, "/project-root");
      assert.deepStrictEqual(fromProject.directories, ["/project-root"]);

      const fromWorktree = yield* policy.resolve({
        thread: makeThread({ now, worktreePath: "/work/wt/feature" }),
        modelSelection,
      });
      assert.equal(fromWorktree.cwd, "/work/wt/feature");
      assert.deepStrictEqual(fromWorktree.directories, ["/work/wt/feature"]);
    }),
  );
});

const multiRepositoryList = {
  list: () =>
    Effect.succeed([
      { key: ".", root: "/project-root", branch: null, baseBranch: null },
      { key: "sibling", root: "/project-root/sibling", branch: null, baseBranch: null },
      { key: "../tracked", root: "/tracked", branch: null, baseBranch: null },
    ]),
};

it.layer(
  layerWithPolicy().pipe(
    Layer.provideMerge(Layer.succeed(ThreadRepositoryResolver, multiRepositoryList)),
  ),
)("RuntimePolicyV2 over several repositories", (it) => {
  it.effect("refuses a provider that cannot read directories outside its cwd", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const exit = yield* Effect.exit(
        policy.resolve({
          thread: makeThread({ now, worktreePath: null }),
          modelSelection,
        }),
      );
      assert.isTrue(exit._tag === "Failure");
      const error = exit._tag === "Failure" ? Exit.findErrorOption(exit) : Option.none();
      assert.isTrue(Option.isSome(error));
      const failure = Option.getOrThrow(error);
      assert.equal(failure._tag, "RuntimePolicyUnreachableRepositoriesError");
      assert.include(failure.message, "codex");
      assert.include(failure.message, "/tracked");
    }),
  );

  it.effect("lets a provider that reads additional directories see every repository", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolved = yield* policy.resolve({
        thread: makeThread({ now, worktreePath: null }),
        modelSelection: { instanceId: claudeInstanceId, model: "claude-test" },
      });
      assert.equal(resolved.cwd, "/project-root");
      assert.deepStrictEqual(resolved.directories, [
        "/project-root",
        "/project-root/sibling",
        "/tracked",
      ]);
    }),
  );
});

const repositoriesAt = (roots: ReadonlyArray<string>): ReadonlyArray<ThreadRepository> =>
  roots.map((root) => ({
    key: NodePath.relative("/project-root", root).replaceAll("\\", "/") || ".",
    root,
    branch: null,
    baseBranch: null,
  }));

/** Resolves a thread of a project whose folder is `/project-root` and covers `roots`. */
const resolveOver = Effect.fn(function* (
  roots: ReadonlyArray<string>,
  instanceId: ProviderInstanceId = providerInstanceId,
  thread: Partial<OrchestrationV2AppThread> = {},
) {
  const policy = yield* RuntimePolicy.RuntimePolicyV2;
  return yield* policy
    .resolve({
      thread: { ...makeThread({ now: yield* DateTime.now, worktreePath: null }), ...thread },
      modelSelection: { instanceId, model: "test-model" },
    })
    .pipe(
      Effect.provideService(ThreadRepositoryResolver, {
        list: () => Effect.succeed(repositoriesAt(roots)),
      }),
    );
});

it.layer(layerTest)("RuntimePolicyV2 in a folder that holds repositories", (it) => {
  const modes = { runtimeMode: "full-access", interactionMode: "default" } as const;
  const plainFolder = ["/project-root/api", "/project-root/group/web"];

  it.effect("starts in the project folder and names every repository", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* resolveOver(plainFolder), {
        ...modes,
        cwd: "/project-root",
        directories: plainFolder,
        workspace: {
          folders: [
            { name: "api", path: "/project-root/api", isGitRepository: true },
            { name: "group/web", path: "/project-root/group/web", isGitRepository: true },
          ],
          extraRoots: [],
        },
      });
    }),
  );

  it.effect("keeps the first repository when it holds all the others", () =>
    Effect.gen(function* () {
      for (const roots of [
        ["/project-root/api"],
        ["/project-root", "/project-root/sibling"],
        ["/project-root", "/project-root/..sibling"],
      ]) {
        assert.deepStrictEqual(yield* resolveOver(roots), {
          ...modes,
          cwd: roots[0]!,
          directories: roots,
        });
      }
    }),
  );

  it.effect("leaves a provider that reads additional directories in the first repository", () =>
    Effect.gen(function* () {
      for (const roots of [plainFolder, [...plainFolder, "/tracked"]]) {
        assert.deepStrictEqual(yield* resolveOver(roots, claudeInstanceId), {
          ...modes,
          cwd: "/project-root/api",
          directories: roots,
        });
      }
    }),
  );

  it.effect("hands Antigravity 1.6.0 the repositories outside the project folder", () =>
    Effect.gen(function* () {
      const tracked = { name: "tracked", path: "/tracked", isGitRepository: true };
      const folder = (name: string) => ({
        name,
        path: `/project-root/${name}`,
        isGitRepository: true,
      });
      for (const instance of ["agy-1-6-0", "agy-1-10-0"]) {
        const instanceId = ProviderInstanceId.make(instance);
        const overRepository = ["/project-root", "/project-root/sibling", "/tracked"];
        assert.deepStrictEqual(yield* resolveOver(overRepository, instanceId), {
          ...modes,
          cwd: "/project-root",
          directories: overRepository,
          workspace: { folders: [folder("sibling"), tracked], extraRoots: ["/tracked"] },
        });
        const overPlainFolder = [...plainFolder, "/tracked"];
        assert.deepStrictEqual(yield* resolveOver(overPlainFolder, instanceId), {
          ...modes,
          cwd: "/project-root",
          directories: overPlainFolder,
          workspace: {
            folders: [folder("api"), folder("group/web"), tracked],
            extraRoots: ["/tracked"],
          },
        });
      }
    }),
  );

  it.effect("refuses an Antigravity older than 1.6.0 or without a version", () =>
    Effect.gen(function* () {
      for (const [instance, found] of [
        ["agy-1-5-22", "1.5.22"],
        ["agy-unversioned", "unknown"],
      ] as const) {
        const instanceId = ProviderInstanceId.make(instance);
        const error = yield* Effect.flip(
          resolveOver(["/project-root", "/project-root-docs"], instanceId),
        );
        assert.equal(
          error.message,
          `Provider antigravity cannot run in this project's folder: it is limited to its working directory /project-root and cannot reach /project-root-docs. That needs Antigravity 1.6.0 or newer; the version found is ${found}. Update Antigravity, pass target.projectId of a single-folder project, or pick another provider.`,
        );
        // A folder of repositories needs nothing from the version.
        assert.equal((yield* resolveOver(plainFolder, instanceId)).cwd, "/project-root");
      }
    }),
  );

  it.effect("refuses every other provider a repository outside the project folder", () =>
    Effect.gen(function* () {
      for (const instanceId of [providerInstanceId, grokInstanceId]) {
        const error = yield* Effect.flip(resolveOver([...plainFolder, "/tracked"], instanceId));
        assert.equal(
          error.message,
          `Provider ${instanceId} cannot run in this project's folder: it is limited to its working directory /project-root and cannot reach /tracked. Pass target.projectId of a single-folder project, or pick another provider.`,
        );
      }
    }),
  );

  it.effect("leaves a worktree thread in its worktree", () =>
    Effect.gen(function* () {
      const worktreePath = "/work/wt/feature";
      for (const instanceId of [providerInstanceId, claudeInstanceId]) {
        assert.deepStrictEqual(yield* resolveOver(plainFolder, instanceId, { worktreePath }), {
          ...modes,
          cwd: worktreePath,
          directories: [worktreePath],
        });
      }
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits threads to Auto-accept edits. Switch this thread's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );
});

const taskFolderRecord = {
  folderPath: "/work/task",
  realPath: "/work/task",
  projectId,
  projectRoot: "/project-root",
  repositories: [
    {
      key: "api",
      projectPath: "/project-root/api",
      worktreePath: "/work/task/api",
      branch: "houston/worktree-task",
    },
    {
      key: "web",
      projectPath: "/project-root/web",
      worktreePath: "/work/task/web",
      branch: "houston/worktree-task",
    },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
};

const layerTaskFolders = Layer.succeed(HoustonTaskFolders.HoustonTaskFolders, {
  plan: () => Effect.succeed(null),
  create: () => Effect.die("unused"),
  find: (folderPath: string) =>
    Effect.succeed(folderPath === taskFolderRecord.folderPath ? taskFolderRecord : null),
  remove: () => Effect.die("unused"),
} as unknown as HoustonTaskFolders.HoustonTaskFoldersShape);

it.layer(layerWithPolicy().pipe(Layer.provideMerge(layerTaskFolders)))(
  "RuntimePolicyV2 in a task folder",
  (it) => {
    it.effect("resolves the task folder as cwd for a provider that cannot read extra folders", () =>
      Effect.gen(function* () {
        const policy = yield* RuntimePolicy.RuntimePolicyV2;
        const now = yield* DateTime.now;
        const resolved = yield* policy.resolve({
          thread: makeThread({ now, worktreePath: taskFolderRecord.folderPath }),
          modelSelection,
        });
        assert.deepStrictEqual(resolved, {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/work/task",
          directories: ["/work/task/api", "/work/task/web"],
        });
      }),
    );

    it.effect("resolves it the same way for a provider that reads extra folders", () =>
      Effect.gen(function* () {
        const policy = yield* RuntimePolicy.RuntimePolicyV2;
        const now = yield* DateTime.now;
        const resolved = yield* policy.resolve({
          thread: makeThread({ now, worktreePath: taskFolderRecord.folderPath }),
          modelSelection: { instanceId: claudeInstanceId, model: "test-model" },
        });
        assert.deepStrictEqual(resolved, {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/work/task",
          directories: ["/work/task/api", "/work/task/web"],
        });
      }),
    );
  },
);
