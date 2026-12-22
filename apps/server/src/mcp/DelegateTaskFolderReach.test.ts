import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@houston-app/contracts";
import type { ProviderInstance } from "@houston-app/provider-core/server/driver";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

import { exportedExit, exportedRecord } from "../houston/observability/ExportRedaction.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { ANTIGRAVITY_ADDITIONAL_DIRECTORIES } from "../provider/acp/AntigravityAcpSupport.ts";
import { type ThreadRepository, ThreadRepositoryResolver } from "../project/threadRepositories.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const antigravity = ProviderInstanceId.make("antigravity");
const oldAntigravity = ProviderInstanceId.make("antigravity-old");
const disabled = ProviderInstanceId.make("codex-disabled");
const projectId = ProjectId.make("project:folder-reach");
const projectRoot = "/project-root";
const singleFolderProjectId = ProjectId.make("project:single-folder");

const repository = (root: string): ThreadRepository => ({
  key: root,
  root,
  branch: null,
  baseBranch: null,
});

interface Provider {
  readonly instanceId: ProviderInstanceId;
  readonly driver?: string;
  readonly version?: string | null;
  readonly enabled?: boolean;
  readonly supportsAdditionalDirectories?: ProviderAdapter.ProviderAdapterV2["Service"]["supportsAdditionalDirectories"];
}

const providers: ReadonlyArray<Provider> = [
  { instanceId: claude, supportsAdditionalDirectories: true },
  { instanceId: codex },
  {
    instanceId: antigravity,
    version: "1.6.0",
    supportsAdditionalDirectories: ANTIGRAVITY_ADDITIONAL_DIRECTORIES,
  },
  {
    instanceId: oldAntigravity,
    driver: "antigravity",
    version: "1.5.22",
    supportsAdditionalDirectories: ANTIGRAVITY_ADDITIONAL_DIRECTORIES,
  },
  { instanceId: disabled, driver: "codex", enabled: false },
];
const driverOf = (provider: Provider) =>
  ProviderDriverKind.make(provider.driver ?? provider.instanceId);

const snapshotOf = (provider: Provider): ServerProvider => ({
  instanceId: provider.instanceId,
  driver: driverOf(provider),
  enabled: provider.enabled ?? true,
  installed: true,
  version: provider.version === undefined ? "1.0.0" : provider.version,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-06-17T00:00:00.000Z",
  models: [{ slug: "test-model", name: "test-model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const adapterOf = (provider: Provider) =>
  ({
    instanceId: provider.instanceId,
    driver: driverOf(provider),
    ...(provider.supportsAdditionalDirectories === undefined
      ? {}
      : { supportsAdditionalDirectories: provider.supportsAdditionalDirectories }),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("Runs here never reach a provider"),
  }) as ProviderAdapter.ProviderAdapterV2["Service"];

const projectRecord = (id: ProjectId) => ({
  projectId: id,
  id,
  title: "Project",
  workspaceRoot: id === projectId ? projectRoot : "/single-folder",
});

/** The real delegation path over a project with these repositories; no provider ever runs. */
const layerService = () => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerPolicy = RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest().pipe(Layer.orDie)),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) =>
          Effect.sync(() => {
            const provider = providers.find((candidate) => candidate.instanceId === instanceId);
            return provider === undefined
              ? undefined
              : ({
                  driverKind: driverOf(provider),
                  orchestrationAdapter: adapterOf(provider),
                  snapshot: { getSnapshot: Effect.succeed(snapshotOf(provider)) },
                } as unknown as ProviderInstance);
          }),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: (id) => Effect.succeedSome(projectRecord(id) as never),
      }),
    ),
  );
  const layerAdapters = ProviderAdapterRegistry.layerFromAdapters(providers.map(adapterOf));
  const layerOrchestration = ThreadManagementService.layer.pipe(
    Layer.provideMerge(
      ProviderReplayHarness.layerWithRegistry({ name: "folder-reach" }, layerAdapters, {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        runtimePolicy: layerPolicy,
      }),
    ),
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  );
  return OrchestratorMcpService.layer.pipe(
    Layer.provideMerge(layerOrchestration),
    Layer.provide(layerAdapters),
    Layer.provide(ProviderRegistryMock.layer(providers.map(snapshotOf))),
    Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) => Effect.succeedSome(projectRecord(id) as never),
      }),
    ),
    Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
    Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
    // Antigravity runs only where it is turned on.
    Layer.provide(
      ServerSettings.layerTest({
        providerInstances: Object.fromEntries(
          [antigravity, oldAntigravity].map((instanceId) => [
            instanceId,
            { driver: ProviderDriverKind.make("antigravity"), enabled: true },
          ]),
        ),
      }),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const parentThreadId = ThreadId.make("thread:folder-reach-parent");
const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:folder-reach"),
  requestNamespace: "provider-session:folder-reach",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:folder-reach",
    providerInstanceId: claude,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

/** A Claude thread mid-turn in the project folder. */
const startParent = Effect.fn(function* (worktreePath: string | null = null) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:folder-reach"),
    threadId: parentThreadId,
    projectId,
    title: "Parent",
    modelSelection: { instanceId: claude, model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("send:folder-reach"),
    threadId: parentThreadId,
    messageId: MessageId.make("message:folder-reach"),
    text: "parent",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

const delegate = (providerInstanceId: ProviderInstanceId, targetProjectId?: ProjectId) =>
  Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    return yield* service.delegateTask(scope, {
      task: "Build it.",
      target: {
        providerInstanceId,
        ...(targetProjectId === undefined ? {} : { projectId: targetProjectId }),
      },
      mode: "async",
      clientRequestId: "delegate-1",
    });
  });

const constraintsByProvider = Effect.fn(function* (caller: McpInvocationScope = scope) {
  const service = yield* OrchestratorMcpService.OrchestratorMcpService;
  const { providers: listed } = yield* service.capabilities(caller);
  return new Map(
    listed.map((provider) => {
      assert.equal(provider.canRunChildTask, provider.canRunCrossProviderChildTask);
      return [
        provider.providerInstanceId,
        { canRun: provider.canRunChildTask, constraints: provider.constraints },
      ];
    }),
  );
});

/** Runs the body over `folders`, which it may change to track or untrack one. */
const withProject = <A, E, R>(
  folders: ReadonlyArray<string>,
  body: (project: { folders: ReadonlyArray<string> }) => Effect.Effect<A, E, R>,
  worktreePath: string | null = null,
) => {
  const project = { folders };
  return startParent(worktreePath).pipe(
    Effect.andThen(body(project)),
    Effect.provide(layerService()),
    Effect.provideService(ThreadRepositoryResolver, {
      list: ({ workspaceRoot }) =>
        Effect.sync(() =>
          (workspaceRoot === projectRoot ? project.folders : [workspaceRoot]).map(repository),
        ),
    }),
  );
};

describe("delegating in a project that spans several folders", () => {
  it.effect("tells the caller which provider cannot reach which folder and what to do", () =>
    withProject([projectRoot, "/tracked"], () =>
      Effect.gen(function* () {
        const { message } = yield* delegate(codex).pipe(Effect.flip);
        assert.include(message, "codex");
        assert.include(message, `working directory ${projectRoot} `);
        assert.include(message, "/tracked");
        assert.include(message, "target.projectId of a single-folder project");
        assert.include(message, "pick another provider");
        assert.notInclude(message, "Failed to dispatch orchestration command");
        // A refusal leaves nothing behind.
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const parent = yield* orchestrator.getThreadProjection(parentThreadId);
        assert.deepEqual(parent.subagents, []);
      }),
    ),
  );

  it.effect("lists five folders and counts the rest", () =>
    withProject([projectRoot, "/t/1", "/t/2", "/t/3", "/t/4", "/t/5", "/t/6", "/t/7"], () =>
      Effect.gen(function* () {
        const { message } = yield* delegate(codex).pipe(Effect.flip);
        assert.include(message, "/t/1, /t/2, /t/3, /t/4, /t/5 and 2 more");
        assert.notInclude(message, "/t/6");
      }),
    ),
  );

  it.effect("evaluates the same request again after a refusal", () =>
    withProject([projectRoot, "/tracked"], (project) =>
      Effect.gen(function* () {
        const first = yield* delegate(codex).pipe(Effect.flip);
        const second = yield* delegate(codex).pipe(Effect.flip);
        assert.equal(second.message, first.message);
        project.folders = [projectRoot];
        const started = yield* delegate(codex);
        assert.isNotNull(started.childThreadId);
      }),
    ),
  );

  it.effect("shows the interface the same reason when the user sends the message", () =>
    withProject([projectRoot, "/tracked"], () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const refused = yield* orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("send:folder-reach-codex"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:folder-reach-codex"),
            text: "again",
            attachments: [],
            modelSelection: { instanceId: codex, model: "test-model" },
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.flip);
        const shown = userFacingDispatchErrorMessage(refused) ?? "";
        const { message } = yield* delegate(codex).pipe(Effect.flip);
        assert.include(shown, "/tracked");
        assert.isTrue(message.endsWith(shown), `${message}\n${shown}`);
      }),
    ),
  );

  it.effect("starts a child in a folder that only holds repositories", () =>
    withProject([`${projectRoot}/api`, `${projectRoot}/web`], () =>
      Effect.gen(function* () {
        const started = yield* delegate(codex);
        assert.isNotNull(started.childThreadId);
      }),
    ),
  );

  it.effect("starts the child of a refused provider in a project without outside folders", () =>
    withProject([projectRoot, "/tracked"], () =>
      Effect.gen(function* () {
        assert.isFalse((yield* constraintsByProvider()).get(codex)?.canRun);
        yield* delegate(codex).pipe(Effect.flip);
        const started = yield* delegate(codex, singleFolderProjectId);
        assert.isNotNull(started.childThreadId);
      }),
    ),
  );

  it.effect("exports no folder of a refusal in telemetry", () => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    return withProject([projectRoot, "/tracked"], () =>
      Effect.gen(function* () {
        yield* constraintsByProvider();
        yield* delegate(codex).pipe(Effect.flip);
      }).pipe(Effect.withTracer(tracer)),
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          const exported = spans.map((span) => ({
            name: span.name,
            attributes: exportedRecord(Object.fromEntries(span.attributes)),
            exit: span.status._tag === "Ended" ? exportedExit(span.status.exit) : undefined,
          }));
          assert.include(
            exported.map(({ name }) => name),
            "OrchestratorMcpService.delegateTask",
          );
          const text = exported
            .map(({ name, attributes, exit }) => `${name} ${JSON.stringify(attributes)} ${exit}`)
            .join("\n");
          assert.include(text, "OrchestratorMcpFailure");
          assert.notInclude(text, "/tracked");
          assert.notInclude(text, projectRoot);
        }),
      ),
    );
  });
});

describe("orchestrator_capabilities in a project that spans several folders", () => {
  const free = { canRun: true, constraints: [] };
  const onlyDisabled = { canRun: false, constraints: ["Provider instance is disabled."] };
  const unconstrained = new Map([
    [claude, free],
    [codex, free],
    [antigravity, free],
    [oldAntigravity, free],
    [disabled, onlyDisabled],
  ]);
  const tracked = [projectRoot, "/tracked"];

  it.effect("says which providers the project's folder rules out, as a refusal would", () =>
    withProject(tracked, () =>
      Effect.gen(function* () {
        const listed = yield* constraintsByProvider();
        for (const free of [claude, antigravity, disabled]) {
          assert.deepEqual(listed.get(free), unconstrained.get(free), free);
        }
        for (const [instanceId, expected] of [
          [codex, "Pass target.projectId of a single-folder project"],
          [oldAntigravity, "needs Antigravity 1.6.0 or newer; the version found is 1.5.22"],
        ] as const) {
          const { canRun, constraints } = listed.get(instanceId)!;
          assert.isFalse(canRun, instanceId);
          assert.lengthOf(constraints, 1, instanceId);
          assert.include(constraints[0], "cannot run in this project's folder");
          assert.include(constraints[0], "/tracked");
          assert.include(constraints[0], expected);
        }
        const { message } = yield* delegate(codex).pipe(Effect.flip);
        assert.include(message, listed.get(codex)!.constraints[0]!);
      }),
    ),
  );

  it.effect("constrains nobody in a folder that only holds repositories", () =>
    withProject([`${projectRoot}/api`, `${projectRoot}/web`], () =>
      Effect.gen(function* () {
        assert.deepEqual(yield* constraintsByProvider(), unconstrained);
      }),
    ),
  );

  it.effect("constrains nobody for a caller in a worktree or without a thread", () =>
    withProject(
      tracked,
      () =>
        Effect.gen(function* () {
          assert.deepEqual(yield* constraintsByProvider(), unconstrained);
          const { thread: _thread, ...client } = scope;
          assert.deepEqual(
            yield* constraintsByProvider({ ...client, thread: undefined }),
            unconstrained,
          );
        }),
      "/work/tree",
    ),
  );
});
