import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { PARKED_QUESTION_NOTICE } from "@houston-app/provider-core/server/ProviderAdapter";
import * as McpProviderSessions from "@houston-app/provider-core/server/McpProviderSessions";
import {
  CommandId,
  type ModelSelection,
  NodeId,
  EventId,
  EnvironmentId,
  MessageId,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@houston-app/provider-core/server/driver";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import { layerNoReadOnlyThreads } from "../houston/sideThreads.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const layerPlatformTest = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "houston-question-park-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("claudeAgent");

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
});
const layerProjectServiceTest = Layer.mock(ProjectService.ProjectService)({
  getById: () => Effect.succeedNone,
});

const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by parking dispatch tests"),
} as ProviderInstance["orchestrationAdapter"];
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "claude:test",
  },
  displayName: "Claude test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.succeed(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
    listInstances: Effect.succeed([providerInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  },
);

const layerTest = Layer.mergeAll(
  RuntimeLayer.layer,
  RuntimeLayer.layerEventSink,
  ProjectStore.layer,
  ProjectionStore.layer,
  EffectOutbox.layer,
  ThreadCommandExecutor.layer,
).pipe(
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(layerNoReadOnlyThreads),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerGitWorkflowTest),
  Layer.provide(layerProjectServiceTest),
  Layer.provide(layerPlatformTest),
);

const seedThread = (input: { readonly name: string; readonly delegated?: boolean }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`${input.name}-thread`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${input.name}-create`),
      createdBy: "user",
      creationSource: "web",
      threadId,
      projectId: ProjectId.make(`${input.name}-project`),
      title: "Parked question",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
      ...(input.delegated === true
        ? {
            linkOrigin: { sessionId: "delegated-session", label: "Delegated" },
            delegatedFrom: {
              environmentId: EnvironmentId.make("environment"),
              threadId: ThreadId.make(`${input.name}-parent`),
              title: "Parent",
            },
          }
        : {}),
    });
    return threadId;
  });

/** A thread with one pending question, as the provider adapter reports it. */
const seedQuestion = (input: {
  readonly name: string;
  readonly delegated?: boolean;
  readonly capability?: OrchestrationV2RuntimeRequest["responseCapability"];
  readonly kind?: OrchestrationV2RuntimeRequest["kind"];
  readonly status?: OrchestrationV2RuntimeRequest["status"];
  readonly attachSession?: boolean;
  readonly driver?: ProviderDriverKind;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = yield* seedThread(input);
    const requestId = RuntimeRequestId.make(`${input.name}-request`);
    const nodeId = NodeId.make(`${input.name}-node`);
    const itemId = TurnItemId.make(`${input.name}-item`);
    const providerSessionId = ProviderSessionId.make(`${input.name}-session`);
    const now = yield* DateTime.now;
    const requestDriver = input.driver ?? driver;
    const capability = input.capability ?? {
      type: "live",
      providerSessionId,
      supportsPark: true,
    };
    const request: OrchestrationV2RuntimeRequest = {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: input.kind ?? "user_input",
      status: input.status ?? "pending",
      responseCapability: capability,
      createdAt: now,
      resolvedAt: input.status === "resolved" ? now : null,
    };
    const item: OrchestrationV2TurnItem = {
      id: itemId,
      type: "user_input_request",
      threadId,
      runId: null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "waiting",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      requestId,
      ...(capability.type === "message" ? { responseMode: "message" as const } : {}),
      questions: [
        {
          id: "color",
          header: "Color",
          question: "Which color?",
          options: [{ label: "Blue", description: "Use blue." }],
        },
      ],
    };
    yield* eventSink.write({
      commandId: CommandId.make(`${input.name}-seed`),
      events: [
        ...(input.attachSession === false
          ? []
          : [
              {
                id: EventId.make(`${input.name}-session-event`),
                type: "provider-session.attached" as const,
                threadId,
                driver: requestDriver,
                occurredAt: now,
                payload: {
                  id: providerSessionId,
                  driver: requestDriver,
                  providerInstanceId: modelSelection.instanceId,
                  status: "running" as const,
                  cwd: process.cwd(),
                  model: modelSelection.model,
                  capabilities: ClaudeProviderCapabilitiesV2,
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
              },
            ]),
        {
          id: EventId.make(`${input.name}-node-event`),
          type: "node.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: input.kind === "user_input" ? "user_input_request" : "approval_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make(`${input.name}-request-event`),
          type: "runtime-request.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: request,
        },
        {
          id: EventId.make(`${input.name}-item-event`),
          type: "turn-item.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: item,
        },
      ],
    });
    return { threadId, requestId, nodeId, itemId, providerSessionId };
  });

const park = (threadId: ThreadId, requestId: RuntimeRequestId, commandId: string) =>
  Orchestrator.OrchestratorV2.pipe(
    Effect.flatMap((orchestrator) =>
      orchestrator.dispatch({
        type: "thread.user-input.park",
        commandId: CommandId.make(commandId),
        threadId,
        requestId,
      }),
    ),
  );

const failureCause = (result: { readonly _tag: string }): string => {
  const failure = (result as { readonly failure?: { readonly cause?: unknown } }).failure;
  return String(failure?.cause ?? failure);
};

it.layer(layerTest)("QuestionPark", (it) => {
  it.effect("parks a live Claude question once and writes no answer", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { threadId, requestId, itemId } = yield* seedQuestion({ name: "park-live" });

      const commandId = CommandId.make("park-live-command");
      const accepted = yield* park(threadId, requestId, commandId);
      const repeated = yield* park(threadId, requestId, commandId);
      assert.equal(repeated.sequence, accepted.sequence);

      const effects = yield* outbox.listByCommandId(commandId);
      assert.deepEqual(
        effects.map((effect) => effect.request),
        [
          {
            type: "thread.user-input.park",
            providerSessionId: ProviderSessionId.make("park-live-session"),
            requestId,
            notice: PARKED_QUESTION_NOTICE,
          },
        ],
      );
      assert.equal(effects[0]?.id, `effect:${commandId}:thread.user-input.park:${requestId}`);

      const projection = yield* orchestrator.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find((row) => row.id === requestId);
      // No answer is written: the request stays pending and live until the provider ends it.
      assert.equal(request?.status, "pending");
      assert.equal(request?.responseCapability.type, "live");
      assert.equal(request?.answers, undefined);
      assert.equal(request?.decision, undefined);
      assert.lengthOf(projection.messages, 0);
      const item = projection.turnItems.find((row) => row.id === itemId);
      assert.equal(item?.status, "waiting");
      assert.equal(
        item?.type === "user_input_request" ? item.questionAnswer : "not a question",
        undefined,
      );
    }),
  );

  it.effect("refuses a park for a provider whose question cannot end without an answer", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-codex",
        driver: ProviderDriverKind.make("codex"),
        capability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("park-codex-session"),
        },
      });
      const commandId = CommandId.make("park-codex-command");
      const result = yield* park(threadId, requestId, commandId).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.include(
        result._tag === "Failure" ? failureCause(result) : "",
        "Parking is not available for Codex questions yet. Answer it or stop the turn.",
      );
      assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
    }),
  );

  it.effect("refuses a park for a question that already ended its turn", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-message",
        capability: { type: "message" },
      });
      const commandId = CommandId.make("park-message-command");
      const result = yield* park(threadId, requestId, commandId).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
    }),
  );

  it.effect("refuses a park for an answered question", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-answered",
        status: "resolved",
      });
      const commandId = CommandId.make("park-answered-command");
      const result = yield* park(threadId, requestId, commandId).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
    }),
  );

  it.effect("refuses a park for an approval", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-approval",
        kind: "command",
        capability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("park-approval-session"),
        },
      });
      const commandId = CommandId.make("park-approval-command");
      const result = yield* park(threadId, requestId, commandId).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
    }),
  );

  it.effect("refuses a park for a delegated task's question", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-delegated",
        delegated: true,
      });
      const commandId = CommandId.make("park-delegated-command");
      const result = yield* park(threadId, requestId, commandId).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.include(
        result._tag === "Failure" ? failureCause(result) : "",
        "Parking a delegated task's question is not available yet. Answer it or stop the task.",
      );
      assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
    }),
  );

  it.effect(
    "keeps the question live and records the delivery failure when park cannot reach the provider",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        // The session is projected but no live provider session holds it, so delivery fails.
        const { threadId, requestId, nodeId } = yield* seedQuestion({ name: "park-lost" });
        yield* park(threadId, requestId, "park-lost-command");
        yield* worker.drain();
        for (let attempt = 1; attempt < 5; attempt++) {
          yield* TestClock.adjust("30 seconds");
          yield* worker.drain();
        }
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const request = projection.runtimeRequests.find((row) => row.id === requestId);
        // The request stays live and answerable; only the delivery is reported.
        assert.equal(request?.status, "pending");
        assert.equal(request?.responseCapability.type, "live");
        const reported = projection.turnItems.filter(
          (item) => item.type === "error" && item.nodeId === nodeId,
        );
        assert.lengthOf(reported, 1);
        assert.equal(reported[0]?.status, "failed");
        assert.equal(
          reported[0]?.type === "error" ? reported[0].title : undefined,
          "Park delivery not confirmed",
        );
        assert.notInclude(
          reported[0]?.type === "error" ? reported[0].failure.message : "",
          "your answer",
        );
      }),
  );

  it.effect("sends the answer to a parked question as a user message and resolves it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, requestId, itemId } = yield* seedQuestion({
        name: "park-answer",
        capability: { type: "message" },
      });
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("park-answer-command"),
        threadId,
        requestId,
        answers: { color: "Blue" },
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find((row) => row.id === requestId);
      assert.equal(request?.status, "resolved");
      assert.deepEqual(request?.answers, { color: "Blue" });
      assert.equal(projection.messages.at(-1)?.role, "user");
      assert.equal(projection.messages.at(-1)?.text, "Which color?\nBlue");
      assert.equal(projection.turnItems.find((item) => item.id === itemId)?.status, "completed");
    }),
  );

  it.effect("cancels a parked question on dismiss without sending a message", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-dismiss",
        capability: { type: "message" },
      });
      yield* orchestrator.dispatch({
        type: "thread.user-input.dismiss",
        commandId: CommandId.make("park-dismiss-command"),
        threadId,
        requestId,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find((row) => row.id === requestId);
      assert.equal(request?.status, "resolved");
      assert.equal(request?.decision, "cancel");
      assert.lengthOf(projection.messages, 0);
    }),
  );

  it.effect(
    "refuses a second client's dismiss once the parked question was answered elsewhere",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, requestId } = yield* seedQuestion({
          name: "park-elsewhere",
          capability: { type: "message" },
        });
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make("park-elsewhere-answer"),
          threadId,
          requestId,
          answers: { color: "Blue" },
        });
        const result = yield* orchestrator
          .dispatch({
            type: "thread.user-input.dismiss",
            commandId: CommandId.make("park-elsewhere-dismiss"),
            threadId,
            requestId,
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(projection.messages, 1);
      }),
  );

  it.effect("keeps a parked question pending when Stop reaches the thread", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-stop",
        capability: { type: "message" },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("park-stop-message"),
        threadId,
        messageId: MessageId.make("park-stop-message"),
        text: "keep going",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const running = yield* orchestrator.getThreadProjection(threadId);
      const run = running.runs.at(-1);
      assert.isDefined(run);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("park-stop-command"),
        threadId,
        runId: run!.id,
        holdQueue: true,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        projection.runtimeRequests.find((row) => row.id === requestId)?.status,
        "pending",
      );
    }),
  );

  it.effect("cancels a parked question when the thread is settled", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, requestId } = yield* seedQuestion({
        name: "park-settle",
        capability: { type: "message" },
      });
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("park-settle-command"),
        threadId,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find((row) => row.id === requestId);
      assert.equal(request?.status, "resolved");
      assert.equal(request?.decision, "cancel");
      assert.lengthOf(projection.messages, 0);
    }),
  );

  it.effect("refuses automatic settlement while a parked question is pending", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedQuestion({
        name: "park-auto-settle",
        capability: { type: "message" },
      });
      const now = yield* DateTime.now;
      const result = yield* orchestrator
        .dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make("park-auto-settle-command"),
          threadId,
          snapshotAt: DateTime.add(now, { minutes: 1 }),
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.include(
        result._tag === "Failure" ? failureCause(result) : "",
        "The thread is waiting for a runtime request.",
      );
    }),
  );
});
