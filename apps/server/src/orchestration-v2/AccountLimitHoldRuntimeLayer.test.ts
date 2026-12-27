import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type ServerProvider,
} from "@houston-app/contracts";
import type { ProviderInstance } from "@houston-app/provider-core/server/driver";
import * as McpProviderSessions from "@houston-app/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as AccountLimitHoldWorker from "../houston/runStart/AccountLimitHoldWorker.ts";
import * as LimitWindowRegistry from "../houston/runStart/LimitWindowRegistry.ts";
import { layerNoReadOnlyThreads } from "../houston/sideThreads.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = {
  instanceId,
  model: "claude-opus-5-5",
} satisfies ModelSelection;
const projectId = ProjectId.make("project:account-limit-runtime-layer");

const layerPlatformTest = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "houston-account-limit-runtime-layer-",
});

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const layerGitWorkflowTest = Layer.mock(GitWorkflow.GitWorkflowService)({
  pruneWorktrees: () => Effect.void,
  createWorktree: () => Effect.succeed({} as never),
  isRepository: () => Effect.succeed(false),
});

const layerProjectServiceTest = Layer.mock(ProjectService.ProjectService)({
  getById: () => Effect.succeedNone,
});

interface FakeProviderHandle {
  readonly layerInstances: Layer.Layer<ProviderInstanceRegistry.ProviderInstanceRegistry>;
  readonly startedPrompts: Array<string>;
  readonly terminalIngested: Effect.Effect<void>;
}

const makeFakeProvider = (resetAt: string): Effect.Effect<FakeProviderHandle> =>
  Effect.gen(function* () {
    const startedPrompts: Array<string> = [];
    const terminalIngested = yield* Deferred.make<void>();
    const now = yield* DateTime.now;
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (session) =>
        Effect.gen(function* () {
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event | "done">();
          const startTurn = (turn: ProviderAdapter.ProviderAdapterV2TurnInput) =>
            Effect.gen(function* () {
              startedPrompts.push(turn.message.text);
              const turnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: turnId,
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `native:${turn.attemptId}`,
                    strength: "strong",
                  },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
              if (turn.message.text.includes("hit-limit")) {
                yield* Queue.offer(events, {
                  type: "turn.terminal",
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: turnId,
                  runOrdinal: turn.runOrdinal,
                  failureItemOrdinal: 1,
                  status: "failed",
                  failure: {
                    class: "usage_limit",
                    code: "rate_limit",
                    message: "Usage limit reached.",
                    retryable: null,
                    resetAt,
                  },
                  threadDisposition: "reusable",
                });
                yield* Queue.offer(events, "done");
              } else {
                yield* Queue.offer(events, {
                  type: "turn.terminal",
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: turnId,
                  runOrdinal: turn.runOrdinal,
                  status: "completed",
                  failure: null,
                  threadDisposition: "reusable",
                });
              }
            });
          const eventStream = Stream.fromEffect(
            Queue.take(events).pipe(
              Effect.tap((item) =>
                item === "done" ? Deferred.succeed(terminalIngested, undefined) : Effect.void,
              ),
            ),
          ).pipe(
            Stream.forever,
            Stream.takeWhile(
              (item): item is ProviderAdapter.ProviderAdapterV2Event => item !== "done",
            ),
          );
          return {
            instanceId,
            driver,
            providerSessionId: session.providerSessionId,
            providerSession: {
              id: session.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd: process.cwd(),
              model: modelSelection.model,
              capabilities: ClaudeProviderCapabilitiesV2,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: eventStream,
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: session.providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver,
                  nativeId: `native-thread:${threadId}`,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn,
            compactThread: startTurn,
            steerTurn: () => Effect.die("unused"),
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.die("unused"),
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    const instance = {
      instanceId,
      driverKind: driver,
      continuationIdentity: {
        driverKind: driver,
        continuationKey: "claude:account-limit-runtime-layer",
      },
      displayName: "Claude test",
      enabled: true,
      snapshot: {
        getSnapshot: Effect.succeed({}),
        refreshUsageLimits: Effect.void,
      } as unknown as ProviderInstance["snapshot"],
      orchestrationAdapter: adapter,
      textGeneration: {} as ProviderInstance["textGeneration"],
    } satisfies ProviderInstance;
    const layerInstances = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: (id) => Effect.succeed(id === instanceId ? instance : undefined),
      listInstances: Effect.succeed([instance]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    });
    return {
      layerInstances,
      startedPrompts,
      terminalIngested: Deferred.await(terminalIngested),
    };
  });

/**
 * Builds the real `RuntimeLayer.layer` without providing `LimitWindowRegistry` to the caller's
 * Effect context, matching the real server's layer wiring.
 */
const makeRealRuntimeLayer = <E>(input: {
  readonly databaseLayer: Layer.Layer<SqlClient.SqlClient, E>;
  readonly instancesLayer: Layer.Layer<ProviderInstanceRegistry.ProviderInstanceRegistry>;
  readonly settings: NonNullable<Parameters<typeof ServerSettings.layerTest>[0]>;
  readonly providerChanges?: Stream.Stream<ReadonlyArray<ServerProvider>>;
}) => {
  const layerAccountWorker =
    input.providerChanges === undefined
      ? Layer.empty
      : AccountLimitHoldWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ProjectionStore.layer,
              // Exact same module-level layer reference `RuntimeLayer` wires into the ingestor and
              // orchestrator, so memoization must yield the same shared registry instance.
              LimitWindowRegistry.layer,
              RuntimeLayer.layer,
              Scheduler.layer,
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed([]),
                refreshInstance: () => Effect.succeed([]),
                streamChanges: input.providerChanges,
              }),
            ),
          ),
        );
  return Layer.mergeAll(RuntimeLayer.layer, ProjectionStore.layer, layerAccountWorker).pipe(
    Layer.provide(McpSessionRegistryTestkit.layer),
    Layer.provide(layerNoReadOnlyThreads),
    Layer.provide(McpProviderSessions.layer),
    Layer.provideMerge(input.databaseLayer),
    Layer.provide(layerCheckpointStoreTest),
    Layer.provide(layerServerConfig),
    Layer.provide(ServerSettings.layerTest(input.settings)),
    Layer.provide(input.instancesLayer),
    Layer.provide(layerGitWorkflowTest),
    Layer.provide(layerProjectServiceTest),
    Layer.provideMerge(layerPlatformTest),
  );
};

const createThread = (threadId: ThreadId, worktreePath = process.cwd()) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath,
      createdBy: "user",
      creationSource: "web",
    });
  });

const seedStaleThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* createThread(threadId);
    const thread = yield* projections.getThread(threadId);
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const at = (offset: number) => DateTime.makeUnsafe(nowMs + offset);
    const providerThreadId = ProviderThreadId.make(`provider:${threadId}`);
    const runId = RunId.make(`run:${threadId}`);
    const messageId = MessageId.make(`message:${threadId}`);
    const nodeId = NodeId.make(`node:${threadId}`);
    const startedAt = at(-3 * 60 * 60_000);
    const completedAt = at(-2 * 60 * 60_000);
    const providerThread: OrchestrationV2ProviderThread = {
      id: providerThreadId,
      driver,
      providerInstanceId: instanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: startedAt,
      updatedAt: now,
    };
    const message: OrchestrationV2ConversationMessage = {
      id: messageId,
      threadId,
      runId,
      nodeId,
      role: "user",
      text: "An earlier turn",
      attachments: [],
      streaming: false,
      createdBy: "user",
      creationSource: "web",
      createdAt: startedAt,
      updatedAt: startedAt,
    };
    const run: OrchestrationV2Run = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId,
      userMessageId: messageId,
      rootNodeId: nodeId,
      activeAttemptId: null,
      status: "completed",
      requestedAt: startedAt,
      startedAt,
      completedAt,
      checkpointId: null,
      contextHandoffId: null,
    };
    const providerTurn: OrchestrationV2ProviderTurn = {
      id: ProviderTurnId.make(`turn:${threadId}`),
      providerThreadId,
      nodeId,
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status: "completed",
      startedAt,
      completedAt,
      tokenUsage: {
        usedTokens: 318_000,
        autoCompactThreshold: 300_000,
        promptCacheTtlMs: 60 * 60_000,
        updatedAt: DateTime.formatIso(at(-2 * 60 * 60_000)),
      },
    };
    const event = { threadId, occurredAt: now };
    yield* projections.apply({
      ...event,
      id: "event:thread" as never,
      type: "thread.metadata-updated",
      payload: { ...thread, activeProviderThreadId: providerThreadId, updatedAt: now },
    });
    yield* projections.apply({
      ...event,
      id: "event:provider-thread" as never,
      type: "provider-thread.updated",
      payload: providerThread,
    });
    yield* projections.apply({
      ...event,
      id: "event:run" as never,
      type: "run.updated",
      runId,
      payload: run,
    });
    yield* projections.apply({
      ...event,
      id: "event:message" as never,
      type: "message.updated",
      payload: message,
    });
    yield* projections.apply({
      ...event,
      id: "event:turn" as never,
      type: "provider-turn.updated",
      payload: providerTurn,
    });
  });

const seedLimitWindowInSqlite = (resetAt: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    yield* sql`
      INSERT INTO houston_limit_windows
        (provider_instance_id, scope, reset_at, observed_at, test_attempt, next_test_at)
      VALUES (${instanceId}, ${"*"}, ${resetAt}, ${DateTime.formatIso(now)}, ${0}, ${null})
    `;
  });

it.live(
  "records a limit failure through RuntimeLayer and holds unlimited threads via one shared registry",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
        const provider = yield* makeFakeProvider(resetAt);
        const providerChanges = yield* Queue.unbounded<ReadonlyArray<ServerProvider> | "done">();
        const providerChangesProcessed = yield* Deferred.make<void>();
        const providerChangesStream = Stream.fromEffect(
          Queue.take(providerChanges).pipe(
            Effect.tap((item) =>
              item === "done" ? Deferred.succeed(providerChangesProcessed, undefined) : Effect.void,
            ),
          ),
        ).pipe(
          Stream.forever,
          Stream.takeWhile((item): item is ReadonlyArray<ServerProvider> => item !== "done"),
        );
        const runtimeLayer = makeRealRuntimeLayer({
          databaseLayer: SqlitePersistence.layerMemory,
          instancesLayer: provider.layerInstances,
          settings: {
            snoozeLimitedThreads: true,
            holdUnlimitedThreads: true,
          },
          providerChanges: providerChangesStream,
        });

        yield* Effect.gen(function* () {
          // Confirm the caller context has no LimitWindowRegistry, matching the real server.
          assert.isTrue(
            Option.isNone(yield* Effect.serviceOption(LimitWindowRegistry.LimitWindowRegistry)),
          );
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sql = yield* SqlClient.SqlClient;
          const fs = yield* FileSystem.FileSystem;
          const workspace = yield* fs.makeTempDirectoryScoped({
            prefix: "houston-account-limit-runtime-",
          });

          const limitedThread = ThreadId.make("thread:runtime-limited");
          const unlimitedThread = ThreadId.make("thread:runtime-unlimited");
          yield* createThread(limitedThread, workspace);
          yield* createThread(unlimitedThread, workspace);

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:hit-limit"),
            threadId: limitedThread,
            messageId: MessageId.make("msg:hit-limit"),
            text: "hit-limit",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
            startOrigin: "user",
          });
          yield* worker.drain();
          assert.equal(provider.startedPrompts.length, 1);
          yield* provider.terminalIngested;

          // 1. ProviderEventIngestor must have recorded the account limit window in SQLite.
          const rows = yield* sql<{
            readonly provider_instance_id: string;
            readonly scope: string;
            readonly reset_at: string | null;
          }>`SELECT provider_instance_id, scope, reset_at FROM houston_limit_windows`;
          assert.deepEqual(rows, [
            { provider_instance_id: instanceId, scope: "*", reset_at: resetAt },
          ]);

          // 2. Orchestrator.admitRunStart reads the same in-memory registry cache without reload.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:unlimited-auto"),
            threadId: unlimitedThread,
            messageId: MessageId.make("msg:unlimited-auto"),
            text: "automatic work while limited",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            startOrigin: "automatic",
          });
          const heldProjection = yield* orchestrator.getThreadProjection(unlimitedThread);
          const heldRun = heldProjection.runs.find(
            (run) => run.userMessageId === "msg:unlimited-auto",
          );
          assert.equal(heldRun?.status, "queued");
          assert.isTrue(heldRun?.queueHeld === true);
          assert.equal(heldRun?.queueHeldReason?.kind, "usage_limit");
          assert.equal(heldRun?.queueHeldReason?.releaseAt, resetAt);

          // 3. A user-typed message still starts immediately while the automatic item stays held.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:unlimited-user"),
            threadId: unlimitedThread,
            messageId: MessageId.make("msg:unlimited-user"),
            text: "typed user send",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
            startOrigin: "user",
          });
          const afterUser = yield* orchestrator.getThreadProjection(unlimitedThread);
          assert.equal(
            afterUser.runs.find((run) => run.userMessageId === "msg:unlimited-user")?.status,
            "starting",
          );
          assert.equal(
            afterUser.runs.find((run) => run.userMessageId === "msg:unlimited-auto")?.status,
            "queued",
          );

          // 4. AccountLimitHoldWorker shares the same registry instance: a below-100% provider
          // reading clears the window so a new automatic turn starts immediately.
          yield* Queue.offer(providerChanges, [
            {
              instanceId,
              models: [],
              usageLimits: {
                checkedAt: DateTime.formatIso(now),
                windows: [
                  {
                    id: "five_hour",
                    kind: "session",
                    label: "Session",
                    usedPercent: 10,
                    resetsAt: resetAt,
                  },
                ],
              },
            } as unknown as ServerProvider,
          ]);
          yield* Queue.offer(providerChanges, "done");
          yield* Deferred.await(providerChangesProcessed);
          const afterClearRows = yield* sql<{
            readonly scope: string;
          }>`SELECT scope FROM houston_limit_windows`;
          assert.deepEqual(afterClearRows, []);

          const freshThread = ThreadId.make("thread:runtime-after-clear");
          yield* createThread(freshThread);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:fresh-auto"),
            threadId: freshThread,
            messageId: MessageId.make("msg:fresh-auto"),
            text: "automatic work after clear",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            startOrigin: "automatic",
          });
          const freshRun = (yield* orchestrator.getThreadProjection(freshThread)).runs.at(-1);
          assert.equal(freshRun?.status, "starting");
        }).pipe(Effect.provide(runtimeLayer));
      }),
    ),
);

it.effect(
  "Orchestrator.admitRunStart reads a pre-existing limit window without LimitWindowRegistry in caller context",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
        const provider = yield* makeFakeProvider(resetAt);
        const seededDatabase = Layer.effect(
          SqlClient.SqlClient,
          Effect.gen(function* () {
            yield* seedLimitWindowInSqlite(resetAt);
            return yield* SqlClient.SqlClient;
          }),
        ).pipe(Layer.provide(SqlitePersistence.layerMemory));
        const runtimeLayer = makeRealRuntimeLayer({
          databaseLayer: seededDatabase,
          instancesLayer: provider.layerInstances,
          settings: {
            snoozeLimitedThreads: true,
            holdUnlimitedThreads: true,
          },
        });

        yield* Effect.gen(function* () {
          assert.isTrue(
            Option.isNone(yield* Effect.serviceOption(LimitWindowRegistry.LimitWindowRegistry)),
          );
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threadId = ThreadId.make("thread:admit-preseeded");
          yield* createThread(threadId);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:admit-preseeded"),
            threadId,
            messageId: MessageId.make("msg:admit-preseeded"),
            text: "automatic start under preseeded window",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            startOrigin: "automatic",
          });
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
          assert.equal(run?.status, "queued");
          assert.isTrue(run?.queueHeld === true);
          assert.equal(run?.queueHeldReason?.kind, "usage_limit");
          assert.equal(run?.queueHeldReason?.releaseAt, resetAt);
        }).pipe(Effect.provide(runtimeLayer));
      }),
    ),
);

it.effect(
  "Orchestrator.compactStaleBeforeStart skips automatic compaction on a limited account without LimitWindowRegistry in caller context",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
        const provider = yield* makeFakeProvider(resetAt);
        const seededDatabase = Layer.effect(
          SqlClient.SqlClient,
          Effect.gen(function* () {
            yield* seedLimitWindowInSqlite(resetAt);
            return yield* SqlClient.SqlClient;
          }),
        ).pipe(Layer.provide(SqlitePersistence.layerMemory));
        const runtimeLayer = makeRealRuntimeLayer({
          databaseLayer: seededDatabase,
          instancesLayer: provider.layerInstances,
          settings: {
            snoozeLimitedThreads: true,
            holdUnlimitedThreads: true,
            providerInstances: {
              [instanceId]: {
                driver: "claudeAgent",
                enabled: true,
                config: { compactStaleThreadsOnWake: true },
              },
            },
          },
        });

        yield* Effect.gen(function* () {
          assert.isTrue(
            Option.isNone(yield* Effect.serviceOption(LimitWindowRegistry.LimitWindowRegistry)),
          );
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threadId = ThreadId.make("thread:stale-preseeded-limited");
          yield* seedStaleThread(threadId);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:stale-user-wake"),
            threadId,
            messageId: MessageId.make("msg:stale-user-wake"),
            text: "user wake on limited account",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
            startOrigin: "user",
          });
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.isUndefined(
            projection.messages.find((message) => message.id.startsWith("stale-compaction:")),
          );
          assert.equal(
            projection.runs.find((run) => run.userMessageId === "msg:stale-user-wake")?.status,
            "starting",
          );
        }).pipe(Effect.provide(runtimeLayer));
      }),
    ),
);

it.effect("does not hold unlimited threads when holdUnlimitedThreads is off", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
      const provider = yield* makeFakeProvider(resetAt);
      const seededDatabase = Layer.effect(
        SqlClient.SqlClient,
        Effect.gen(function* () {
          yield* seedLimitWindowInSqlite(resetAt);
          return yield* SqlClient.SqlClient;
        }),
      ).pipe(Layer.provide(SqlitePersistence.layerMemory));
      const runtimeLayer = makeRealRuntimeLayer({
        databaseLayer: seededDatabase,
        instancesLayer: provider.layerInstances,
        settings: {
          snoozeLimitedThreads: true,
          holdUnlimitedThreads: false,
        },
      });

      yield* Effect.gen(function* () {
        assert.isTrue(
          Option.isNone(yield* Effect.serviceOption(LimitWindowRegistry.LimitWindowRegistry)),
        );
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("thread:setting-off");
        yield* createThread(threadId);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("cmd:setting-off"),
          threadId,
          messageId: MessageId.make("msg:setting-off"),
          text: "automatic work with holdUnlimitedThreads off",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
        });
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
        assert.equal(run?.status, "starting");
        assert.isFalse(run?.queueHeld === true);
      }).pipe(Effect.provide(runtimeLayer));
    }),
  ),
);
