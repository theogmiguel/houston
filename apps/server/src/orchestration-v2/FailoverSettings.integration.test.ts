import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  ThreadId,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";

const CLAUDE_A = ProviderInstanceId.make("claude-a");
const CLAUDE_B = ProviderInstanceId.make("claude-b");
const CLAUDE_C = ProviderInstanceId.make("claude-c");
const primary = { instanceId: CLAUDE_A, model: "opus" };
const fallback = { instanceId: CLAUDE_B, model: "opus" };

const adapter = (instanceId: ProviderInstanceId) =>
  ({
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("No provider process needed for policy tests"),
  }) as ProviderAdapter.ProviderAdapterV2["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const settingsFixture = {
  failover: {
    enabled: true,
    providers: {
      [CLAUDE_A]: {
        fallback,
        handoverAtPercent: 90,
        returnAfterReset: true,
        setAt: "2026-12-13T00:00:00.000Z",
      },
    },
  },
  providerInstances: {
    [CLAUDE_A]: { driver: "claudeAgent" },
    [CLAUDE_B]: { driver: "claudeAgent" },
    [CLAUDE_C]: { driver: "claudeAgent" },
  },
};
const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
  { name: "failover-settings" },
  ProviderAdapterRegistry.layerFromAdapters([adapter(CLAUDE_A), adapter(CLAUDE_B)]),
  { databaseLayer: layerDatabase, runEffectWorker: false, settings: settingsFixture },
);
const layerThreadTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  layerOrchestrator,
);

const createThread = (threadId: ThreadId, modelSelection = primary) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:failover"),
      title: "Failover",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect("stores a thread override and refuses the primary's own instance", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:failover-override");
    yield* createThread(threadId);

    yield* orchestrator.dispatch({
      type: "thread.failover.set",
      commandId: CommandId.make("set-failover-target"),
      threadId,
      override: "target",
      target: fallback,
    });
    const saved = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(saved.thread.failover?.override, { kind: "target", target: fallback });
    assert.isString(saved.thread.failover?.overrideSetAt);
    assert.notEqual(saved.thread.failover?.overrideSetAt, "");

    yield* orchestrator.dispatch({
      type: "thread.failover.set",
      commandId: CommandId.make("set-failover-inherit"),
      threadId,
      override: "inherit",
    });
    assert.deepEqual((yield* projections.getThreadProjection(threadId)).thread.failover?.override, {
      kind: "inherit",
    });

    const refused = yield* orchestrator
      .dispatch({
        type: "thread.failover.set",
        commandId: CommandId.make("set-failover-same"),
        threadId,
        override: "target",
        target: primary,
      })
      .pipe(Effect.flip);
    assert.equal(refused._tag, "OrchestratorDispatchError");
    assert.include(String((refused as { cause?: unknown }).cause), String(CLAUDE_A));
  }).pipe(Effect.provide(layerThreadTest)),
);

it.effect("inherits the parent's effective fallback into a delegated child", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const parentThreadId = ThreadId.make("thread:failover-parent");
    yield* createThread(parentThreadId);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start:failover-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:failover-parent"),
      text: "Delegate the work",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;

    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate:failover"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Do the work",
      modelSelection: primary,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const child = yield* projections.getThreadProjection(task.childThreadId!);
    assert.deepEqual(child.thread.failover?.override, { kind: "target", target: fallback });

    const refused = yield* orchestrator
      .dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate:failover-collision"),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Do the work on the fallback",
        modelSelection: fallback,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(Effect.flip);
    assert.equal(refused._tag, "OrchestratorDispatchError");
    assert.include(String((refused as { cause?: unknown }).cause), String(CLAUDE_B));
  }).pipe(Effect.provide(layerThreadTest)),
);

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

it.live("persists the failover block and keeps the file untouched on a refused save", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* settings.updateSettings({
        failover: {
          enabled: true,
          providers: { [CLAUDE_A]: { fallback, handoverAtPercent: 85, returnAfterReset: false } },
        },
      });
      const read = () =>
        fs
          .readFileString(config.settingsPath)
          .pipe(Effect.map((text) => decodeSettings(JSON.parse(text))));
      const saved = yield* read();
      assert.deepEqual(saved.failover?.providers[CLAUDE_A]?.fallback, fallback);
      assert.equal(saved.failover?.providers[CLAUDE_A]?.handoverAtPercent, 85);
      assert.equal(saved.failover?.providers[CLAUDE_A]?.returnAfterReset, false);
      assert.isString(saved.failover?.providers[CLAUDE_A]?.setAt);

      const before = yield* fs.readFileString(config.settingsPath);
      const refused = yield* settings
        .updateSettings({
          failover: { providers: { [CLAUDE_A]: { fallback: primary } } },
        })
        .pipe(Effect.flip);
      assert.equal(refused.operation, "validate-failover");
      assert.equal(yield* fs.readFileString(config.settingsPath), before);
    }),
  ).pipe(
    Effect.provide(
      ServerSettingsModule.layer.pipe(
        Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "houston-failover-" })),
        Layer.provideMerge(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, SqlitePersistence.layerMemory),
        ),
      ),
    ),
  ),
);
