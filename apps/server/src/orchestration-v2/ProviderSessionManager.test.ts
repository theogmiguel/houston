import * as NetAddress from "effect/net/NetAddress";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AgentScope, type AgentScopeShape } from "@houston-app/shared/AgentScope";
import * as HostProcess from "@houston-app/shared/HostProcess";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type AgentMemoryLimit,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type Project,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  type ServerSettings as ServerSettingsType,
  RunId,
  RuntimeRequestId,
  ThreadId,
  ProviderThreadId,
  TurnItemId,
} from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { TestClock } from "effect/testing";
import { HttpServer } from "effect/http";

import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import * as TraceContext from "../houston/observability/TraceContext.ts";
import * as WideEvents from "../houston/observability/WideEvents.ts";
import * as RecordingTracer from "../observability/testing/RecordingTracer.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as McpProviderSession from "@houston-app/provider-core/server/mcpSession";
import * as McpProviderSessions from "@houston-app/provider-core/server/McpProviderSessions";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as McpOAuthStorage from "../houston/mcpOAuth/storage.ts";
import { makeMemorySecretStore } from "../houston/mcpOAuth/testkit.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { HoustonReadOnlyThreads, layerNoReadOnlyThreads } from "../houston/sideThreads.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import {
  makeProviderFailure,
  makeProviderRetryTurnItem,
} from "@houston-app/provider-core/server/failure";

const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(layerTestDatabase),
);
const layerTestEventSink = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase)),
);
type CapturedEffects = Ref.Ref<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>;

const layerCapturingEffectsEventSink = (captured: CapturedEffects) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        writeWithEffects: (input) =>
          Ref.update(captured, (current) => [...current, ...input.effects]).pipe(
            Effect.andThen(delegate.writeWithEffects(input)),
          ),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const layerFailingReleaseEventSink = Layer.effect(
  EventSink.EventSinkV2,
  Effect.gen(function* () {
    const delegate = yield* EventSink.EventSinkV2;
    return EventSink.EventSinkV2.of({
      ...delegate,
      write: (input) =>
        input.events.some(
          (event) =>
            event.type === "provider-session.updated" &&
            (event.payload.status === "stopped" || event.payload.status === "error"),
        )
          ? Effect.fail(new EventSink.EventSinkWriteError({ eventCount: input.events.length }))
          : delegate.write(input),
    });
  }),
).pipe(Layer.provide(layerTestEventSink));

interface FlakyReleaseWrites {
  readonly failing: Ref.Ref<"none" | "session" | "session-and-requests">;
  readonly failures: Queue.Queue<void>;
  readonly pauseRequestWrites?: {
    readonly paused: Deferred.Deferred<void>;
    readonly resume: Deferred.Deferred<void>;
  };
  readonly pauseSessionWrites?: {
    readonly paused: Deferred.Deferred<void>;
    readonly resume: Deferred.Deferred<void>;
  };
}

const layerFlakyReleaseEventSink = (flaky: FlakyReleaseWrites) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const failing = yield* Ref.get(flaky.failing);
            const fails = input.events.some(
              (event) =>
                (failing !== "none" &&
                  event.type === "provider-session.updated" &&
                  (event.payload.status === "stopped" || event.payload.status === "error")) ||
                (failing === "session-and-requests" && event.type === "runtime-request.updated"),
            );
            const pause = flaky.pauseRequestWrites;
            if (
              pause !== undefined &&
              input.events.some((event) => event.type === "runtime-request.updated")
            ) {
              yield* Deferred.succeed(pause.paused, undefined);
              yield* Deferred.await(pause.resume);
            }
            const pauseSession = flaky.pauseSessionWrites;
            if (
              pauseSession !== undefined &&
              input.events.some(
                (event) =>
                  event.type === "provider-session.updated" &&
                  (event.payload.status === "stopped" || event.payload.status === "error"),
              )
            ) {
              yield* Deferred.succeed(pauseSession.paused, undefined);
              yield* Deferred.await(pauseSession.resume);
            }
            if (!fails) return yield* delegate.write(input);
            yield* Queue.offer(flaky.failures, undefined);
            return yield* Effect.die(new Error("simulated commit failure"));
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const layerPausingAttachEventSink = (pause: {
  readonly armed: Ref.Ref<boolean>;
  readonly paused: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const attach = input.events.some((event) => event.type === "provider-session.attached");
            if (attach && (yield* Ref.getAndSet(pause.armed, false))) {
              yield* Deferred.succeed(pause.paused, undefined);
              return yield* Effect.never;
            }
            return yield* delegate.write(input);
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const layerBeforeUnchangedWriteEventSink = (before: Ref.Ref<Effect.Effect<void>>) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        writeIfProviderThreadUnchanged: (input) =>
          Ref.getAndSet(before, Effect.void).pipe(
            Effect.flatten,
            Effect.andThen(delegate.writeIfProviderThreadUnchanged(input)),
          ),
        writeIfTurnItemUnfinished: (input) =>
          Ref.getAndSet(before, Effect.void).pipe(
            Effect.flatten,
            Effect.andThen(delegate.writeIfTurnItemUnfinished(input)),
          ),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const CodexCapabilities: OrchestrationV2ProviderCapabilities = CodexProviderCapabilitiesV2;
const ExclusiveCapabilities: OrchestrationV2ProviderCapabilities = {
  ...CodexCapabilities,
  sessions: {
    ...CodexCapabilities.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};

interface TestProviderRuntimeState {
  readonly openCount: number;
  readonly closeCount: number;
  readonly interruptCount: number;
  readonly resumeCount: number;
  readonly unloadedNativeThreadIds: ReadonlyArray<string>;
  readonly eventQueues: ReadonlyMap<
    string,
    Queue.Queue<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>
  >;
}

const emptyState: TestProviderRuntimeState = {
  openCount: 0,
  closeCount: 0,
  interruptCount: 0,
  resumeCount: 0,
  unloadedNativeThreadIds: [],
  eventQueues: new Map(),
};

// The command span an outbox effect links its work to (EffectWorker).
const OPENING_COMMAND_SPAN = Tracer.externalSpan({
  traceId: "0".repeat(31) + "1",
  spanId: "0".repeat(15) + "1",
});

const houstonContextOf = (span: Tracer.NativeSpan) =>
  Object.fromEntries([...span.attributes].filter(([key]) => key.startsWith("houston.")));

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_DRIVER = ProviderDriverKind.make("codex");

const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: process.cwd(),
} satisfies ProviderAdapter.ProviderAdapterV2RuntimePolicy;

function makeProviderSession(input: {
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
}): OrchestrationV2ProviderSession {
  return {
    id: input.providerSessionId,
    driver: CODEX_DRIVER,
    providerInstanceId: modelSelection.instanceId,
    status: "ready",
    cwd: process.cwd(),
    model: "gpt-5.4",
    capabilities: input.capabilities ?? CodexCapabilities,
    createdAt: input.now,
    updatedAt: input.now,
    lastError: null,
  };
}

function makeThreadCreatedEvent(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly now: DateTime.Utc;
  readonly projectId?: ProjectId;
  readonly delegatedBy?: ThreadId;
  readonly side?: {
    readonly kind: "aside";
    readonly sourceThreadId: ThreadId;
    readonly sourceRunId: RunId;
  };
}) {
  return Effect.gen(function* () {
    const projectId =
      input.projectId ??
      (yield* input.idAllocator.allocate.project({
        fixtureName: "provider-session-manager",
      }));
    const providerThreadId = input.idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: "native-thread",
    });
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId,
      title: "Provider session manager",
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage:
        input.delegatedBy === undefined
          ? { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId }
          : {
              parentThreadId: input.delegatedBy,
              relationshipToParent: "subagent",
              rootThreadId: input.delegatedBy,
            },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...(input.side === undefined ? {} : { side: input.side }),
    };
    return {
      id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
      type: "thread.created" as const,
      threadId: input.threadId,
      occurredAt: input.now,
      payload: thread,
    };
  });
}

function makeProviderThread(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly nativeThreadId?: string;
}): OrchestrationV2ProviderThread {
  const nativeThreadId = input.nativeThreadId ?? "native-thread";
  return {
    id: input.idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId,
    }),
    driver: CODEX_DRIVER,
    providerInstanceId: modelSelection.instanceId,
    providerSessionId: input.providerSessionId,
    appThreadId: input.threadId,
    ownerNodeId: null,
    nativeThreadRef: {
      driver: CODEX_DRIVER,
      nativeId: nativeThreadId,
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/** Writes a provider thread attached to the session, optionally with a background roster. */
const seedAttachedProviderThread = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly pendingBackgroundTasks?: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly nativeThreadId?: string;
}) {
  const providerThread = makeProviderThread({
    idAllocator: input.idAllocator,
    threadId: input.threadId,
    providerSessionId: input.providerSessionId,
    now: input.now,
    ...(input.nativeThreadId === undefined ? {} : { nativeThreadId: input.nativeThreadId }),
  });
  yield* input.eventSink.write({
    events: [
      {
        id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
        type: "provider-thread.updated",
        threadId: input.threadId,
        occurredAt: input.now,
        payload: {
          ...providerThread,
          ...(input.pendingBackgroundTasks === undefined
            ? {}
            : { pendingBackgroundTasks: input.pendingBackgroundTasks }),
        },
      },
    ],
  });
  return providerThread;
});

/** Writes a subagent turn item on the provider thread, as Claude projects its native subagents. */
const seedSubagentTurnItem = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly threadId: ThreadId;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly now: DateTime.Utc;
  readonly status?: "running" | "completed" | "cancelled";
  readonly origin?: "provider_native" | "app_owned";
}) {
  yield* input.eventSink.write({
    events: [
      {
        id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
        type: "turn-item.updated",
        threadId: input.threadId,
        occurredAt: input.now,
        payload: {
          id: TurnItemId.make("turn-item-native-subagent"),
          threadId: input.threadId,
          runId: null,
          nodeId: null,
          providerThreadId: input.providerThreadId,
          providerTurnId: null,
          nativeItemRef: {
            driver: CODEX_DRIVER,
            nativeId: "native-subagent",
            strength: "strong",
          },
          parentItemId: null,
          ordinal: 0,
          status: input.status ?? "running",
          title: "Native subagent",
          startedAt: input.now,
          completedAt: null,
          updatedAt: input.now,
          type: "subagent",
          subagentId: input.idAllocator.derive.nodeFromProviderItem({
            driver: CODEX_DRIVER,
            nativeItemId: "native-subagent",
          }),
          origin: input.origin ?? "provider_native",
          driver: CODEX_DRIVER,
          providerInstanceId: modelSelection.instanceId,
          childThreadId: null,
          prompt: "Audit the repository",
          result: null,
        },
      },
    ],
  });
});

/** Writes a started run on the thread's provider thread, as a prompt would leave it. */
const seedRun = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly threadId: ThreadId;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly now: DateTime.Utc;
  readonly ordinal?: number;
  readonly status?: OrchestrationV2Run["status"];
  readonly restartContinuationOfRunId?: RunId;
}) {
  const ordinal = input.ordinal ?? 1;
  const runId = input.idAllocator.derive.run({ threadId: input.threadId, ordinal });
  const run: OrchestrationV2Run = {
    id: runId,
    threadId: input.threadId,
    ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: input.providerThreadId,
    userMessageId: yield* input.idAllocator.allocate.message({
      threadId: input.threadId,
      ordinal,
    }),
    rootNodeId: input.idAllocator.derive.rootNode({ runId }),
    activeAttemptId: input.idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
    status: input.status ?? "waiting",
    requestedAt: input.now,
    startedAt: input.now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.restartContinuationOfRunId === undefined
      ? {}
      : { restartContinuationOfRunId: input.restartContinuationOfRunId }),
  };
  yield* input.eventSink.write({
    events: [
      {
        id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
        type: "run.updated",
        threadId: input.threadId,
        occurredAt: input.now,
        payload: run,
      },
    ],
  });
  return run;
});

// A Codex native subagent's provider thread is owned by its child app thread
// but reachable from the parent's projection through the subagent record.
const makeNativeChildFixture = Effect.fnUntraced(function* () {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const now = yield* DateTime.now;
  const parentThreadId = ThreadId.make("native-parent");
  const childThreadId = ThreadId.make("native-child");
  const providerSessionId = idAllocator.derive.providerSession({
    providerInstanceId: modelSelection.instanceId,
  });
  const childThreadEvent = yield* makeThreadCreatedEvent({
    idAllocator,
    threadId: childThreadId,
    now,
  });
  const childProviderThread = makeProviderThread({
    idAllocator,
    threadId: childThreadId,
    providerSessionId,
    nativeThreadId: "native-child-thread",
    now,
  });
  const parentRunId = idAllocator.derive.run({ threadId: parentThreadId, ordinal: 1 });
  yield* eventSink.write({
    events: [
      yield* makeThreadCreatedEvent({ idAllocator, threadId: parentThreadId, now }),
      {
        ...childThreadEvent,
        payload: {
          ...childThreadEvent.payload,
          createdBy: "agent",
          creationSource: "provider",
          activeProviderThreadId: null,
          lineage: {
            parentThreadId,
            relationshipToParent: "subagent",
            rootThreadId: parentThreadId,
          },
        },
      },
      {
        id: yield* idAllocator.allocate.event({ threadId: childThreadId }),
        type: "provider-thread.updated",
        threadId: childThreadId,
        occurredAt: now,
        payload: childProviderThread,
      },
      {
        id: yield* idAllocator.allocate.event({ threadId: parentThreadId }),
        type: "subagent.updated",
        threadId: parentThreadId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.nodeFromProviderItem({
            driver: CODEX_DRIVER,
            nativeItemId: "native-child-task",
          }),
          threadId: parentThreadId,
          runId: parentRunId,
          parentNodeId: idAllocator.derive.rootNode({ runId: parentRunId }),
          origin: "provider_native",
          createdBy: "agent",
          driver: CODEX_DRIVER,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId: childProviderThread.id,
          childThreadId,
          nativeTaskRef: {
            driver: CODEX_DRIVER,
            nativeId: "native-child-task",
            strength: "strong",
          },
          prompt: "Reply READY",
          title: "Native child",
          model: null,
          status: "completed",
          result: "READY",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        },
      },
    ],
  });
  const parent = { threadId: parentThreadId, providerSessionId };
  const runtime = yield* manager.open({ ...parent, modelSelection, runtimePolicy });
  const resumeChild = runtime.resumeThread({
    providerThread: childProviderThread,
    threadId: childThreadId,
    modelSelection,
    runtimePolicy,
  });
  return { manager, parent, resumeChild };
});

function unimplemented(detail: string) {
  return Effect.fail(
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: CODEX_DRIVER,
      detail,
    }),
  );
}

const makeProviderAdapter = Effect.fnUntraced(function* (
  state: Ref.Ref<TestProviderRuntimeState>,
  options: {
    readonly failEventStream?: boolean;
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    readonly extensionStatuses?: OrchestrationV2ProviderSession["extensionStatuses"];
    readonly mcpConfigs?: Ref.Ref<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >;
    readonly beforeOpen?: (input: {
      readonly providerSessionId: ProviderSessionId;
      readonly initialProviderItemIdentityVersion?: 2;
    }) => Effect.Effect<void>;
    readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
    readonly hasPendingBackgroundWorkForThread?: Effect.Effect<boolean>;
    readonly canResumeAfterRestart?: boolean;
    readonly runtimeIdleTimeoutMs?: number;
    readonly backgroundTasksEndWithProcess?: boolean;
    readonly hangSessionScopeClose?: boolean;
    readonly startTurn?: Effect.Effect<void>;
    readonly interruptTurn?: (
      input: ProviderAdapter.ProviderAdapterV2InterruptInput,
    ) => Effect.Effect<void>;
    readonly beforeUnload?: Effect.Effect<void>;
    readonly spawnBeforeOpen?: boolean;
    readonly scopeCloseReached?: Deferred.Deferred<void>;
    readonly eventStreamsStarted?: Queue.Queue<ProviderSessionId>;
    readonly eventStreamsEnded?: Queue.Queue<ProviderSessionId>;
  } = {},
) {
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const countClose = Effect.addFinalizer(() =>
    Ref.update(state, (current) => ({
      ...current,
      closeCount: current.closeCount + 1,
    })),
  );
  // Register after countClose to wedge teardown before its finalizer, matching a provider stream that never yields.
  const hangClose = Effect.addFinalizer(() =>
    (options.scopeCloseReached === undefined
      ? Effect.void
      : Deferred.succeed(options.scopeCloseReached, undefined)
    ).pipe(Effect.andThen(Effect.never)),
  );
  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: ProviderInstanceId.make("codex"),
    driver: CODEX_DRIVER,
    getCapabilities: () => Effect.succeed(options.capabilities ?? CodexCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        if (options.spawnBeforeOpen === true) {
          yield* countClose;
          if (options.hangSessionScopeClose === true) yield* hangClose;
        }
        if (options.mcpConfigs !== undefined && options.spawnBeforeOpen === true) {
          const mcpConfig = yield* mcpSessions.read(input.threadId);
          yield* Ref.update(options.mcpConfigs, (configs) => [...configs, mcpConfig]);
        }
        if (options.beforeOpen !== undefined) {
          yield* options.beforeOpen(input);
        }
        if (options.mcpConfigs !== undefined && options.spawnBeforeOpen !== true) {
          const mcpConfig = yield* mcpSessions.read(input.threadId);
          yield* Ref.update(options.mcpConfigs, (configs) => [...configs, mcpConfig]);
        }
        const now = yield* DateTime.now;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>();
        let session: OrchestrationV2ProviderSession = {
          ...makeProviderSession({
            providerSessionId: input.providerSessionId,
            now,
            ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
          }),
          ...(options.extensionStatuses === undefined
            ? {}
            : { extensionStatuses: options.extensionStatuses }),
        };
        yield* Ref.update(state, (current) => {
          const eventQueues = new Map(current.eventQueues);
          eventQueues.set(String(input.providerSessionId), events);
          return {
            ...current,
            openCount: current.openCount + 1,
            eventQueues,
          };
        });
        if (options.spawnBeforeOpen !== true) {
          yield* countClose;
          if (options.hangSessionScopeClose === true) yield* hangClose;
        }

        return {
          instanceId: ProviderInstanceId.make("codex"),
          driver: CODEX_DRIVER,
          providerSessionId: input.providerSessionId,
          get providerSession() {
            return session;
          },
          ...(options.canResumeAfterRestart === undefined
            ? {}
            : { canResumeAfterRestart: options.canResumeAfterRestart }),
          ...(options.runtimeIdleTimeoutMs === undefined
            ? {}
            : { idleTimeoutMs: options.runtimeIdleTimeoutMs }),
          events: options.failEventStream
            ? Stream.fail(
                new ProviderAdapter.ProviderAdapterEventStreamError({
                  driver: CODEX_DRIVER,
                  providerSessionId: input.providerSessionId,
                  cause: "process exited",
                }),
              )
            : Stream.fromQueue(events).pipe(
                Stream.tap((event) =>
                  Effect.sync(() => {
                    if (event.type === "provider_session.updated") session = event.providerSession;
                  }),
                ),
                Stream.onStart(
                  options.eventStreamsStarted === undefined
                    ? Effect.void
                    : Queue.offer(options.eventStreamsStarted, input.providerSessionId),
                ),
                // Like the Codex and Claude adapters, the queue never ends on its own.
                Stream.ensuring(
                  options.eventStreamsEnded === undefined
                    ? Effect.void
                    : Queue.offer(options.eventStreamsEnded, input.providerSessionId),
                ),
              ),
          ...(options.backgroundTasksEndWithProcess === false
            ? {}
            : { backgroundTasksEndWithProcess: true as const }),
          ...(options.hasPendingBackgroundWork === undefined
            ? {}
            : { hasPendingBackgroundWork: options.hasPendingBackgroundWork }),
          ...(options.hasPendingBackgroundWorkForThread === undefined
            ? {}
            : {
                hasPendingBackgroundWorkForThread: () => options.hasPendingBackgroundWorkForThread!,
              }),
          ensureThread: () => unimplemented("ensureThread unused in test"),
          resumeThread: (threadInput) =>
            Ref.update(state, (current) => ({
              ...current,
              resumeCount: current.resumeCount + 1,
            })).pipe(Effect.as(threadInput.providerThread)),
          startTurn: () => options.startTurn ?? Effect.void,
          steerTurn: () => Effect.void,
          interruptTurn: (input) =>
            Ref.update(state, (current) => ({
              ...current,
              interruptCount: current.interruptCount + 1,
            })).pipe(Effect.andThen(options.interruptTurn?.(input) ?? Effect.void)),
          unloadThread: ({ providerThread }) =>
            (options.beforeUnload ?? Effect.void).pipe(
              Effect.andThen(
                Ref.update(state, (current) => ({
                  ...current,
                  unloadedNativeThreadIds: [
                    ...current.unloadedNativeThreadIds,
                    providerThread.nativeThreadRef?.nativeId ?? "",
                  ],
                })),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => unimplemented("readThreadSnapshot unused in test"),
          rollbackThread: () => unimplemented("rollbackThread unused in test"),
          forkThread: () => unimplemented("forkThread unused in test"),
        } satisfies ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }),
  });
});

function layerTest(input: {
  readonly state: Ref.Ref<TestProviderRuntimeState>;
  readonly idleTimeoutMs: number;
  readonly resumableIdleTimeoutMs?: number;
  readonly canResumeAfterRestart?: boolean;
  readonly runtimeIdleTimeoutMs?: number;
  readonly maxIdlePinMs?: number;
  readonly failEventStream?: boolean;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
  readonly extensionStatuses?: OrchestrationV2ProviderSession["extensionStatuses"];
  readonly mcpConfigs?: Ref.Ref<
    ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
  >;
  readonly beforeOpen?: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly initialProviderItemIdentityVersion?: 2;
  }) => Effect.Effect<void>;
  readonly failReleaseEventWrites?: boolean;
  readonly flakyReleaseWrites?: FlakyReleaseWrites;
  readonly pauseAttachWrite?: Parameters<typeof layerPausingAttachEventSink>[0];
  readonly beforeUnchangedWrite?: Ref.Ref<Effect.Effect<void>>;
  readonly pauseResolve?: {
    readonly armed: Ref.Ref<boolean>;
    readonly paused: Deferred.Deferred<void>;
  };
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  readonly hasPendingBackgroundWorkForThread?: Effect.Effect<boolean>;
  readonly backgroundTasksEndWithProcess?: boolean;
  readonly hangSessionScopeClose?: boolean;
  readonly startTurn?: Effect.Effect<void>;
  readonly interruptTurn?: (
    input: ProviderAdapter.ProviderAdapterV2InterruptInput,
  ) => Effect.Effect<void>;
  readonly beforeUnload?: Effect.Effect<void>;
  readonly spawnBeforeOpen?: boolean;
  readonly scopeCloseReached?: Deferred.Deferred<void>;
  readonly eventStreamsStarted?: Queue.Queue<ProviderSessionId>;
  readonly eventStreamsEnded?: Queue.Queue<ProviderSessionId>;
  readonly serverSettingsLayer?: ReturnType<typeof ServerSettings.layerTest>;
  readonly readOnlyThreadsLayer?: Layer.Layer<HoustonReadOnlyThreads>;
  readonly projectServiceLayer?: Layer.Layer<ProjectService.ProjectService>;
  readonly capturedEffects?: CapturedEffects;
}) {
  const layerConfiguredEventSink =
    input.capturedEffects !== undefined
      ? layerCapturingEffectsEventSink(input.capturedEffects)
      : input.flakyReleaseWrites !== undefined
        ? layerFlakyReleaseEventSink(input.flakyReleaseWrites)
        : input.pauseAttachWrite !== undefined
          ? layerPausingAttachEventSink(input.pauseAttachWrite)
          : input.beforeUnchangedWrite !== undefined
            ? layerBeforeUnchangedWriteEventSink(input.beforeUnchangedWrite)
            : input.failReleaseEventWrites
              ? layerFailingReleaseEventSink
              : layerTestEventSink;
  const layerRegistry = Layer.unwrap(
    makeProviderAdapter(input.state, {
      failEventStream: input.failEventStream ?? false,
      ...(input.capabilities === undefined ? {} : { capabilities: input.capabilities }),
      ...(input.extensionStatuses === undefined
        ? {}
        : { extensionStatuses: input.extensionStatuses }),
      ...(input.mcpConfigs === undefined ? {} : { mcpConfigs: input.mcpConfigs }),
      ...(input.beforeOpen === undefined ? {} : { beforeOpen: input.beforeOpen }),
      ...(input.hasPendingBackgroundWork === undefined
        ? {}
        : { hasPendingBackgroundWork: input.hasPendingBackgroundWork }),
      ...(input.hasPendingBackgroundWorkForThread === undefined
        ? {}
        : { hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread }),
      ...(input.canResumeAfterRestart === undefined
        ? {}
        : { canResumeAfterRestart: input.canResumeAfterRestart }),
      ...(input.runtimeIdleTimeoutMs === undefined
        ? {}
        : { runtimeIdleTimeoutMs: input.runtimeIdleTimeoutMs }),
      ...(input.backgroundTasksEndWithProcess === undefined
        ? {}
        : { backgroundTasksEndWithProcess: input.backgroundTasksEndWithProcess }),
      ...(input.hangSessionScopeClose === undefined
        ? {}
        : { hangSessionScopeClose: input.hangSessionScopeClose }),
      ...(input.startTurn === undefined ? {} : { startTurn: input.startTurn }),
      ...(input.interruptTurn === undefined ? {} : { interruptTurn: input.interruptTurn }),
      ...(input.beforeUnload === undefined ? {} : { beforeUnload: input.beforeUnload }),
      ...(input.spawnBeforeOpen === undefined ? {} : { spawnBeforeOpen: input.spawnBeforeOpen }),
      ...(input.scopeCloseReached === undefined
        ? {}
        : { scopeCloseReached: input.scopeCloseReached }),
      ...(input.eventStreamsStarted === undefined
        ? {}
        : { eventStreamsStarted: input.eventStreamsStarted }),
      ...(input.eventStreamsEnded === undefined
        ? {}
        : { eventStreamsEnded: input.eventStreamsEnded }),
    }).pipe(Effect.map(ProviderAdapterRegistry.layerSingle)),
  );
  const layerConfiguredMcpRegistry =
    input.pauseResolve === undefined
      ? layerTestMcpRegistry
      : layerPausingMcpRegistry(input.pauseResolve);
  const layerProviderEventIngestorTest = ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          // @effect-diagnostics-next-line effectSucceedWithVoid:off - Optional instances require undefined rather than void.
          getInstance: () => Effect.succeed(undefined),
        }),
        layerConfiguredEventSink,
        IdAllocator.layer,
        layerTestStores,
        ThreadCommandExecutor.layer,
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          resolveBranchName: () => Effect.succeed(null),
        }),
      ),
    ),
  );
  return Layer.mergeAll(
    layerTestStores,
    layerConfiguredEventSink,
    IdAllocator.layer,
    layerConfiguredMcpRegistry,
    McpProviderSessions.layer,
    ...(input.serverSettingsLayer === undefined ? [] : [input.serverSettingsLayer]),
    ProviderSessionManager.layerWithOptions({
      idleTimeoutMs: input.idleTimeoutMs,
      ...(input.resumableIdleTimeoutMs === undefined
        ? {}
        : { resumableIdleTimeoutMs: input.resumableIdleTimeoutMs }),
      ...(input.maxIdlePinMs === undefined ? {} : { maxIdlePinMs: input.maxIdlePinMs }),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerRegistry.pipe(Layer.provideMerge(McpProviderSessions.layer)),
          CommandOutputHub.layer.pipe(
            Layer.provide(Layer.merge(layerConfiguredEventSink, layerTestStores)),
          ),
          layerConfiguredEventSink,
          IdAllocator.layer,
          layerProviderEventIngestorTest,
          layerConfiguredMcpRegistry,
          layerTestStores,
          input.readOnlyThreadsLayer ?? layerNoReadOnlyThreads,
          ...(input.serverSettingsLayer === undefined ? [] : [input.serverSettingsLayer]),
          ...(input.projectServiceLayer === undefined ? [] : [input.projectServiceLayer]),
        ),
      ),
    ),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
}

const fakeHttpServer = HttpServer.HttpServer.of({
  address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
  serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
});

const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-provider-session-manager")),
  getDescriptor: Effect.die("unused"),
});

const layerTestMcpRegistry = Layer.effect(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.__testing.make(),
).pipe(
  Layer.provide(Layer.succeed(HttpServer.HttpServer, fakeHttpServer)),
  Layer.provide(Layer.succeed(ServerEnvironment.ServerEnvironment, fakeEnvironment)),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerPausingMcpRegistry = (pause: {
  readonly armed: Ref.Ref<boolean>;
  readonly paused: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    McpSessionRegistry.McpSessionRegistry,
    Effect.gen(function* () {
      const delegate = yield* McpSessionRegistry.McpSessionRegistry;
      return McpSessionRegistry.McpSessionRegistry.of({
        ...delegate,
        resolve: (rawToken) =>
          Ref.getAndSet(pause.armed, false).pipe(
            Effect.flatMap((armed) =>
              armed
                ? Deferred.succeed(pause.paused, undefined).pipe(Effect.andThen(Effect.never))
                : delegate.resolve(rawToken),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(layerTestMcpRegistry));

function makeBrowserAccessProject(projectId: ProjectId): Project {
  return {
    id: projectId,
    title: "Browser access project",
    workspaceRoot: process.cwd(),
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  };
}

function runBrowserAccessScenario(input: {
  readonly enableAgentBrowserAccess: boolean;
  readonly projectOverride: boolean;
  readonly deviceOverride?: boolean;
  readonly createThread?: boolean;
  readonly projectExists?: boolean;
  readonly delegatedBy?: ThreadId;
  readonly side?: {
    readonly kind: "aside";
    readonly sourceThreadId: ThreadId;
    readonly sourceRunId: RunId;
  };
  readonly mcpServers?: ServerSettingsType["mcpServers"];
  readonly disabledSkills?: ServerSettingsType["disabledSkills"];
  readonly readOnly?: boolean;
}) {
  return Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const projectId = ProjectId.make("project-provider-session-manager-browser-access");
    const threadId = ThreadId.make("thread-provider-session-manager-browser-access");
    const layerProjectService = Layer.mock(ProjectService.ProjectService)({
      getById: (requestedProjectId) =>
        Effect.succeed(
          input.projectExists === false
            ? Option.none()
            : Option.some(makeBrowserAccessProject(requestedProjectId)),
        ),
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      if (input.createThread !== false) {
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now,
              projectId,
              ...(input.delegatedBy === undefined ? {} : { delegatedBy: input.delegatedBy }),
              ...(input.side === undefined ? {} : { side: input.side }),
            }),
          ],
        });
      }
      yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.ignore);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          projectServiceLayer: layerProjectService,
          ...(input.readOnly === true
            ? {
                readOnlyThreadsLayer: Layer.succeed(HoustonReadOnlyThreads, {
                  isReadOnly: () => Effect.succeed(true),
                  submitToolOf: () =>
                    // @effect-diagnostics-next-line effectSucceedWithVoid:off - the shape returns undefined, not void.
                    Effect.succeed(undefined),
                }),
              }
            : {}),
          serverSettingsLayer: ServerSettings.layerTest({
            enableAgentBrowserAccess: input.enableAgentBrowserAccess,
            ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
            ...(input.disabledSkills === undefined ? {} : { disabledSkills: input.disabledSkills }),
            projectSettingsOverrides: {
              [projectId]: {
                enableAgentBrowserAccess: input.projectOverride,
                ...(input.deviceOverride === undefined
                  ? {}
                  : { enableAgentDeviceAccess: input.deviceOverride }),
              },
            },
          }),
        }),
      ),
    );

    return (yield* Ref.get(mcpConfigs))[0];
  });
}

function makePendingRuntimeRequestEvents(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}) {
  return Effect.gen(function* () {
    const requestId = yield* input.idAllocator.allocate.runtimeRequest({
      driver: CODEX_DRIVER,
      nativeRequestId: "pending-approval",
    });
    const nodeId = input.idAllocator.derive.approvalNode({ requestId });
    const node = {
      id: nodeId,
      threadId: input.threadId,
      runId: null,
      parentNodeId: null,
      rootNodeId: nodeId,
      kind: "approval_request" as const,
      status: "waiting" as const,
      countsForRun: false,
      providerThreadId: input.providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: input.now,
      completedAt: null,
    };
    const request = {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: {
        driver: CODEX_DRIVER,
        nativeId: "pending-approval",
        strength: "strong" as const,
      },
      kind: "command" as const,
      status: "pending" as const,
      responseCapability: {
        type: "live" as const,
        providerSessionId: input.providerSessionId,
      },
      createdAt: input.now,
      resolvedAt: null,
    };
    const turnItem = {
      id: input.idAllocator.derive.approvalTurnItem({ requestId }),
      threadId: input.threadId,
      runId: null,
      nodeId,
      providerThreadId: input.providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "waiting" as const,
      title: null,
      startedAt: input.now,
      completedAt: null,
      updatedAt: input.now,
      type: "approval_request" as const,
      requestId,
      requestKind: "command" as const,
    };
    const events = [
      {
        id: yield* input.idAllocator.allocate.event({
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        }),
        type: "node.updated" as const,
        threadId: input.threadId,
        nodeId,
        driver: CODEX_DRIVER,
        occurredAt: input.now,
        payload: node,
      },
      {
        id: yield* input.idAllocator.allocate.event({
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        }),
        type: "runtime-request.updated" as const,
        threadId: input.threadId,
        nodeId,
        driver: CODEX_DRIVER,
        occurredAt: input.now,
        payload: request,
      },
      {
        id: yield* input.idAllocator.allocate.event({
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        }),
        type: "turn-item.updated" as const,
        threadId: input.threadId,
        nodeId,
        driver: CODEX_DRIVER,
        occurredAt: input.now,
        payload: turnItem,
      },
    ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
    const providerEvents = [
      {
        type: "runtime_request.updated" as const,
        driver: CODEX_DRIVER,
        threadId: input.threadId,
        runtimeRequest: request,
      },
      {
        type: "node.updated" as const,
        driver: CODEX_DRIVER,
        node,
      },
      {
        type: "turn_item.updated" as const,
        driver: CODEX_DRIVER,
        turnItem,
      },
    ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>;
    return { events, providerEvents, requestId, nodeId };
  });
}

it.effect("ProviderSessionManagerV2 opens independent sessions concurrently", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const openStartedCount = yield* Ref.make(0);
    const firstOpenStarted = yield* Deferred.make<void>();
    const secondOpenStarted = yield* Deferred.make<void>();
    const releaseOpens = yield* Deferred.make<void>();
    const beforeOpen = () =>
      Effect.gen(function* () {
        const openNumber = yield* Ref.modify(openStartedCount, (count) => [count + 1, count + 1]);
        yield* Deferred.succeed(openNumber === 1 ? firstOpenStarted : secondOpenStarted, undefined);
        yield* Deferred.await(releaseOpens);
      });

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-concurrent-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-concurrent-b");
      const firstProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      const secondProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: secondThreadId,
      });

      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      const firstFiber = yield* manager
        .open({
          threadId: firstThreadId,
          providerSessionId: firstProviderSessionId,
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(firstOpenStarted);
      const secondFiber = yield* manager
        .open({
          threadId: secondThreadId,
          providerSessionId: secondProviderSessionId,
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);

      yield* Deferred.await(secondOpenStarted);
      assert.equal(yield* Ref.get(openStartedCount), 2);
      yield* Deferred.succeed(releaseOpens, undefined);
      const [firstRuntime, secondRuntime] = yield* Effect.all([
        Fiber.join(firstFiber),
        Fiber.join(secondFiber),
      ]);
      assert.notStrictEqual(firstRuntime, secondRuntime);
      assert.equal((yield* Ref.get(state)).openCount, 2);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen,
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 closes every live session for a provider instance", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-logout-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-logout-b");
      const firstProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      const secondProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: secondThreadId,
      });

      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId: firstProviderSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.open({
        threadId: secondThreadId,
        providerSessionId: secondProviderSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* manager.closeInstance(modelSelection.instanceId);

      assert.isTrue(Option.isNone(yield* manager.get(firstProviderSessionId)));
      assert.isTrue(Option.isNone(yield* manager.get(secondProviderSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 2);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
        }),
      ),
    );
  }),
);

// Each way a session entry leaves the manager; the fake's event queue never ends on its own.
it.effect.each([
  "idle timeout",
  "close",
  "provider instance logout",
  "release",
  "release unless busy",
  "detach of its last thread",
  "server shutdown",
] as const)("ProviderSessionManagerV2 ends a released session's event pump on %s", (path) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const eventStreamsStarted = yield* Queue.unbounded<ProviderSessionId>();
    const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
    const threadId = ThreadId.make("thread-provider-session-manager-pump-release");
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
        ],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      assert.equal(yield* Queue.take(eventStreamsStarted), providerSessionId);
      switch (path) {
        case "idle timeout":
          yield* TestClock.adjust("2 seconds");
          break;
        case "close":
          yield* manager.close(providerSessionId);
          break;
        case "provider instance logout":
          yield* manager.closeInstance(modelSelection.instanceId);
          break;
        case "release":
          yield* manager.release({ providerSessionId, reason: "manual_shutdown" });
          break;
        case "release unless busy":
          assert.isTrue(
            yield* manager.releaseUnlessBusy({
              providerSessionId,
              ownProviderThreadIds: [],
              reason: "manual_shutdown",
            }),
          );
          break;
        case "detach of its last thread":
          yield* manager.detach({ providerSessionId, threadId });
          break;
        case "server shutdown":
          yield* manager.shutdown;
          break;
      }
      assert.isFalse(yield* manager.isLive(providerSessionId));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
      // Before the layer closes, which interrupts any pump left running.
      assert.equal(yield* Queue.take(eventStreamsEnded), providerSessionId);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          capabilities: ExclusiveCapabilities,
          eventStreamsStarted,
          eventStreamsEnded,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps delivering a live session's events while another is released",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const liveThreadId = ThreadId.make("thread-provider-session-manager-pump-live");
        const releasedThreadId = ThreadId.make("thread-provider-session-manager-pump-released");
        const liveSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: liveThreadId,
        });
        const releasedSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: releasedThreadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: liveThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: releasedThreadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: liveThreadId,
          providerSessionId: liveSessionId,
          modelSelection,
          runtimePolicy,
        });
        const released = yield* manager.open({
          threadId: releasedThreadId,
          providerSessionId: releasedSessionId,
          modelSelection,
          runtimePolicy,
        });
        const observe = Effect.fnUntraced(function* (
          subscribed: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        ) {
          const subscription = yield* subscribed.subscribeEvents!;
          const observed = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          const ended = yield* subscription.events.pipe(
            Stream.runForEach((event) => Queue.offer(observed, event)),
            Effect.exit,
            Effect.forkScoped,
          );
          return { observed, ended };
        });
        const live = yield* observe(runtime);
        const releasing = yield* observe(released);
        const queues = (yield* Ref.get(state)).eventQueues;
        const liveQueue = queues.get(String(liveSessionId))!;
        const releasedQueue = queues.get(String(releasedSessionId))!;
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "pump-release-turn",
        });
        const terminal = (nativeThreadId: string) =>
          ({
            type: "turn.terminal",
            driver: CODEX_DRIVER,
            providerThreadId: idAllocator.derive.providerThread({
              driver: CODEX_DRIVER,
              nativeThreadId,
            }),
            providerTurnId,
            runOrdinal: 1,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          }) as const;
        const statuses = (text: string) => [{ key: "watch", text }];

        // The released session's last events reach its subscriber and the projection.
        yield* Queue.offer(releasedQueue, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: { ...released.providerSession, extensionStatuses: statuses("last") },
        });
        yield* Queue.offer(releasedQueue, terminal("released"));
        assert.equal((yield* Queue.take(releasing.observed)).type, "provider_session.updated");
        assert.equal((yield* Queue.take(releasing.observed)).type, "turn.terminal");
        const releasedSession = () =>
          projectionStore
            .getThreadProjection(releasedThreadId)
            .pipe(Effect.map((projection) => projection.providerSessions.at(-1)));
        assert.deepEqual((yield* releasedSession())?.extensionStatuses, statuses("last"));
        yield* manager.close(releasedSessionId);
        assert.equal(yield* Queue.take(eventStreamsEnded), releasedSessionId);
        assert.isTrue(Exit.isFailure(yield* Fiber.join(releasing.ended)));
        assert.equal((yield* releasedSession())?.status, "stopped");

        // The live session's pump keeps running and projecting.
        yield* Queue.offer(liveQueue, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: { ...runtime.providerSession, extensionStatuses: statuses("live") },
        });
        yield* Queue.offer(liveQueue, terminal("live"));
        assert.equal((yield* Queue.take(live.observed)).type, "provider_session.updated");
        assert.equal((yield* Queue.take(live.observed)).type, "turn.terminal");
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(liveThreadId)).providerSessions.at(-1)
            ?.extensionStatuses,
          statuses("live"),
        );
        assert.isTrue(yield* manager.isLive(liveSessionId));
        assert.isTrue(Option.isNone(yield* Queue.poll(eventStreamsEnded)));
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, eventStreamsEnded })));
    }),
);

it.effect("ProviderSessionManagerV2 sends a reopened session nothing from its released pump", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const eventStreamsStarted = yield* Queue.unbounded<ProviderSessionId>();
    const eventStreamsEnded = yield* Queue.unbounded<ProviderSessionId>();
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread-provider-session-manager-pump-reopen");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
        ],
      });
      const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      yield* open;
      assert.equal(yield* Queue.take(eventStreamsStarted), providerSessionId);
      const oldQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
      yield* manager.close(providerSessionId);
      assert.equal(yield* Queue.take(eventStreamsEnded), providerSessionId);

      const runtime = yield* open;
      assert.equal(yield* Queue.take(eventStreamsStarted), providerSessionId);
      const newQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
      assert.notStrictEqual(newQueue, oldQueue);
      const subscription = yield* runtime.subscribeEvents!;
      const observed = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* subscription.events.pipe(
        Stream.runForEach((event) => Queue.offer(observed, event)),
        Effect.ignore,
        Effect.forkScoped,
      );
      const update = (text: string) =>
        ({
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: {
            ...runtime.providerSession,
            extensionStatuses: [{ key: "watch", text }],
          },
        }) as const;

      // The old runtime emits first; only the new session's own event arrives.
      yield* Queue.offer(oldQueue, update("old"));
      yield* Queue.offer(newQueue, update("new"));
      const received = yield* Queue.take(observed);
      assert.deepEqual(
        received.type === "provider_session.updated"
          ? received.providerSession.extensionStatuses
          : received.type,
        [{ key: "watch", text: "new" }],
      );
      assert.deepEqual(
        (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
          ?.extensionStatuses,
        [{ key: "watch", text: "new" }],
      );
      assert.isTrue(Option.isNone(yield* Queue.poll(observed)));
      assert.isTrue(Option.isNone(yield* Queue.poll(eventStreamsEnded)));
    }).pipe(
      Effect.provide(
        layerTest({ state, idleTimeoutMs: 60_000, eventStreamsStarted, eventStreamsEnded }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 opens a session without the opening turn's run on its fibers",
  () => {
    const recording = RecordingTracer.make();
    const logged: Array<Readonly<Record<string, unknown>>> = [];
    return Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const emit = yield* Deferred.make<void>();
      const emitted = yield* Deferred.make<void>();
      // An adapter's process reader: forked while the session opens, it serves every later turn.
      const beforeOpen = () =>
        Deferred.await(emit).pipe(
          Effect.andThen(
            Effect.logInfo("session fiber").pipe(Effect.withSpan("Test.sessionFiber")),
          ),
          Effect.andThen(Deferred.succeed(emitted, undefined)),
          Effect.forkDetach,
          Effect.asVoid,
        );

      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-trace-context");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager
          .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
          .pipe(
            TraceContext.withTraceContext({ threadId, runId: "run-1", commandId: "command-1" }),
            Effect.linkSpans(OPENING_COMMAND_SPAN),
          );
        yield* Deferred.succeed(emit, undefined);
        yield* Deferred.await(emitted);

        // The adapter's fiber knows no thread or turn; the adapter annotates what it serves.
        const span = recording.named("Test.sessionFiber")[0];
        assert.isDefined(span);
        assert.deepStrictEqual(houstonContextOf(span!), {});
        assert.deepStrictEqual(span?.links, []);
        assert.deepStrictEqual(logged, [{}]);
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, beforeOpen })),
        Effect.withTracer(recording.tracer),
        Effect.provide(
          Logger.layer([
            Logger.make((options) => {
              if (String(options.message) === "session fiber") {
                logged.push(options.fiber.getRef(References.CurrentLogAnnotations));
              }
            }),
          ]),
        ),
      );
    });
  },
);

// Lets the pump end the spans of the event it just persisted.
const settlePump = Effect.repeat(Effect.yieldNow, { times: 20 });

it.effect(
  "ProviderSessionManagerV2 pumps later events without the opening turn's ids or links",
  () => {
    const recording = RecordingTracer.make();
    return Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = ProjectId.make("project-pump-trace");
        const threadId = ThreadId.make("thread-provider-session-manager-pump-trace");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now, projectId })],
        });
        // The outbox effect that opens the session links its work to the dispatching command.
        const commandId = "command:provider-session-manager-pump-trace";
        yield* WideEvents.rememberCommandSpan(commandId).pipe(
          Effect.withSpan("ws.rpc.orchestrationV2.dispatchCommand"),
        );
        const openedBefore = recording.ended.length;
        const runtime = yield* manager
          .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
          .pipe(
            TraceContext.withTraceContext({ threadId, projectId, runId: "run-1", commandId }),
            WideEvents.linkToCommand(commandId, "run-1"),
          );
        const opening = recording.ended.slice(openedBefore);
        assert.isTrue(opening.some((span) => span.links.length === 1));
        const subscription = yield* runtime.subscribeEvents!;
        const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(adapterQueue);

        const spansBefore = recording.ended.length;
        // Offered from outside any turn, as a provider reports between turns.
        yield* Queue.offer(adapterQueue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: { ...runtime.providerSession, updatedAt: now },
        });
        yield* subscription.events.pipe(Stream.runHead, Effect.withTracerEnabled(false));
        yield* settlePump;

        const pumped = recording.ended.slice(spansBefore);
        assert.isAbove(pumped.length, 0);
        for (const span of pumped) {
          // The session's only thread is the event's thread.
          assert.deepStrictEqual(
            houstonContextOf(span),
            { "houston.thread.id": threadId, "houston.project.id": projectId },
            span.name,
          );
          assert.deepStrictEqual(span.links, [], span.name);
        }
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
        Effect.withTracer(recording.tracer),
      );
    });
  },
);

it.effect(
  "ProviderSessionManagerV2 gives each event of a shared session its own thread and project",
  () => {
    const recording = RecordingTracer.make();
    return Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        // One app-server per provider instance serves every thread, in any project.
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const threads = [
          {
            threadId: ThreadId.make("thread-provider-session-manager-shared-trace-a"),
            projectId: ProjectId.make("project-shared-trace-a"),
            runId: "run-a",
          },
          {
            threadId: ThreadId.make("thread-provider-session-manager-shared-trace-b"),
            projectId: ProjectId.make("project-shared-trace-b"),
            runId: "run-b",
          },
        ] as const;
        for (const thread of threads) {
          yield* eventSink.write({
            events: [yield* makeThreadCreatedEvent({ idAllocator, now, ...thread })],
          });
          yield* manager
            .open({ threadId: thread.threadId, providerSessionId, modelSelection, runtimePolicy })
            .pipe(
              TraceContext.withTraceContext({
                ...thread,
                commandId: `command-${thread.runId}`,
              }),
            );
        }
        const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(adapterQueue);

        // Thread B's events first: the session was opened by thread A's turn.
        for (const thread of [threads[1], threads[0]]) {
          const pending = yield* makePendingRuntimeRequestEvents({
            idAllocator,
            threadId: thread.threadId,
            providerSessionId,
            providerThread: makeProviderThread({
              idAllocator,
              threadId: thread.threadId,
              providerSessionId,
              now,
            }),
            now,
          });
          const afterSequence = yield* eventSink.latestSequence({ threadId: thread.threadId });
          const persisted = yield* eventSink
            .stream({ threadId: thread.threadId, afterSequence })
            .pipe(
              Stream.filter((stored) => stored.event.type === "turn-item.updated"),
              Stream.runHead,
              Effect.withTracerEnabled(false),
              Effect.forkScoped,
            );
          const spansBefore = recording.ended.length;
          yield* Queue.offerAll(adapterQueue!, pending.providerEvents);
          yield* Fiber.join(persisted);
          yield* settlePump;

          const pumped = recording.ended.slice(spansBefore);
          assert.isAbove(pumped.length, 0);
          for (const span of pumped) {
            assert.deepStrictEqual(
              houstonContextOf(span),
              {
                "houston.thread.id": thread.threadId,
                "houston.project.id": thread.projectId,
              },
              span.name,
            );
          }
        }
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
        Effect.withTracer(recording.tracer),
      );
    });
  },
);

it.effect("ProviderSessionManagerV2 pumps later events outside the opening turn's trace", () => {
  const recording = RecordingTracer.make();
  return Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-pump-root");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.withSpan("Turn1.root"));
      const turnRoot = recording.named("Turn1.root")[0];
      assert.isDefined(turnRoot);
      const subscription = yield* runtime.subscribeEvents!;
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);

      const spansBefore = recording.ended.length;
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: { ...runtime.providerSession, updatedAt: now },
      });
      yield* subscription.events.pipe(Stream.runHead, Effect.withTracerEnabled(false));
      yield* settlePump;

      // The pump's fiber has no parent span, so each span it starts is a root of its own.
      const pumped = recording.ended.slice(spansBefore);
      assert.isAbove(pumped.length, 0);
      for (const span of pumped) {
        assert.notStrictEqual(span.traceId, turnRoot!.traceId, span.name);
      }
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
      Effect.withTracer(recording.tracer),
    );
  });
});

it.effect(
  "ProviderSessionManagerV2 forgets a detached thread's context on its shared session",
  () => {
    const recording = RecordingTracer.make();
    return Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const kept = {
          threadId: ThreadId.make("thread-provider-session-manager-prune-kept"),
          projectId: ProjectId.make("project-prune-kept"),
        };
        const detached = {
          threadId: ThreadId.make("thread-provider-session-manager-prune-detached"),
          projectId: ProjectId.make("project-prune-detached"),
        };
        for (const thread of [kept, detached]) {
          yield* eventSink.write({
            events: [yield* makeThreadCreatedEvent({ idAllocator, now, ...thread })],
          });
          yield* manager
            .open({ threadId: thread.threadId, providerSessionId, modelSelection, runtimePolicy })
            .pipe(TraceContext.withTraceContext(thread));
        }
        yield* manager.detach({ providerSessionId, threadId: detached.threadId });
        const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(adapterQueue);

        // A late event that still names the detached thread carries only that thread's id.
        const pending = yield* makePendingRuntimeRequestEvents({
          idAllocator,
          threadId: detached.threadId,
          providerSessionId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId: detached.threadId,
            providerSessionId,
            now,
          }),
          now,
        });
        const spansBefore = recording.ended.length;
        yield* Queue.offerAll(adapterQueue!, pending.providerEvents);
        yield* settlePump;

        const pumped = recording.ended.slice(spansBefore);
        assert.isAbove(pumped.length, 0);
        for (const span of pumped) {
          assert.notProperty(houstonContextOf(span), "houston.project.id", span.name);
        }
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
        Effect.withTracer(recording.tracer),
      );
    });
  },
);

it.effect("ProviderSessionManagerV2 opens a duplicate session only once", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const openStartedCount = yield* Ref.make(0);
    const firstOpenStarted = yield* Deferred.make<void>();
    const releaseOpen = yield* Deferred.make<void>();
    const beforeOpen = () =>
      Ref.updateAndGet(openStartedCount, (count) => count + 1).pipe(
        Effect.tap(() => Deferred.succeed(firstOpenStarted, undefined)),
        Effect.andThen(Deferred.await(releaseOpen)),
      );

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-single-flight");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const open = manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const firstFiber = yield* open.pipe(Effect.forkScoped);
      yield* Deferred.await(firstOpenStarted);
      const secondFiber = yield* open.pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(openStartedCount), 1);

      yield* Deferred.succeed(releaseOpen, undefined);
      const [firstRuntime, secondRuntime] = yield* Effect.all([
        Fiber.join(firstFiber),
        Fiber.join(secondFiber),
      ]);
      assert.strictEqual(firstRuntime, secondRuntime);
      assert.equal((yield* Ref.get(state)).openCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 starts a thread's session without its last agent's OOM kill",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const owner = ThreadId.make("thread-provider-session-manager-oom-owner");
      const joiner = ThreadId.make("thread-provider-session-manager-oom-joiner");
      const oomKilledThreads = new Set<string>([owner, joiner]);
      const agentScope = {
        ...AgentScope.defaultValue(),
        oomKilled: (id: string) =>
          Effect.sync(() =>
            oomKilledThreads.has(id) ? ({ kind: "machine" } as const) : undefined,
          ),
        clear: (id: string) => Effect.sync(() => void oomKilledThreads.delete(id)),
      };

      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: owner,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: joiner, now }),
          ],
        });
        yield* manager.open({ threadId: owner, providerSessionId, modelSelection, runtimePolicy });
        assert.isUndefined(yield* agentScope.oomKilled(owner));

        yield* manager.open({ threadId: joiner, providerSessionId, modelSelection, runtimePolicy });
        assert.isUndefined(yield* agentScope.oomKilled(joiner));

        oomKilledThreads.add(owner);
        yield* manager.open({ threadId: owner, providerSessionId, modelSelection, runtimePolicy });
        assert.deepEqual(yield* agentScope.oomKilled(owner), { kind: "machine" });
        assert.equal((yield* Ref.get(state)).openCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
        Effect.provideService(AgentScope, agentScope),
      );
    }),
);

it.effect("ProviderSessionManagerV2 seeds the agent memory limit before the first launch", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const settingsRef = yield* Ref.make<ServerSettingsType>({
      ...DEFAULT_SERVER_SETTINGS,
      agentMemoryLimit: 12,
    });
    const changed = yield* Deferred.make<ServerSettingsType>();
    const layerSettings = Layer.effect(
      ServerSettings.ServerSettingsService,
      Effect.gen(function* () {
        const service = yield* ServerSettings.ServerSettingsService;
        return ServerSettings.ServerSettingsService.of({
          ...service,
          getSettings: Ref.get(settingsRef),
          subscribeChanges: Effect.succeed(Stream.fromEffect(Deferred.await(changed))),
        });
      }),
    ).pipe(Layer.provide(ServerSettings.layerTest()));
    const seeded = yield* Queue.unbounded<AgentMemoryLimit>();
    const agentScope: AgentScopeShape = {
      ...AgentScope.defaultValue(),
      setMemoryLimit: (limit) => Queue.offer(seeded, limit).pipe(Effect.asVoid),
    };

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      // Building the manager seeds the scope, before any session opens.
      assert.equal(yield* Queue.take(seeded), 12);
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-memory-seed");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      assert.equal((yield* Ref.get(state)).openCount, 1);

      const off = { ...DEFAULT_SERVER_SETTINGS, agentMemoryLimit: "off" as const };
      yield* Ref.set(settingsRef, off);
      yield* Deferred.succeed(changed, off);
      assert.equal(yield* Queue.take(seeded), "off");
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({ state, idleTimeoutMs: 60_000, serverSettingsLayer: layerSettings }),
      ),
      Effect.provideService(AgentScope, agentScope),
    );
  }),
);

it.effect("ProviderSessionManagerV2 cleans up an open interrupted mid-handshake", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const handshakeStarted = yield* Deferred.make<void>();
    const holdHandshake = yield* Ref.make(true);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-interrupted-open");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });

      const opening = yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(handshakeStarted);
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      assert.isDefined(yield* registry.resolve(token!));

      yield* Fiber.interrupt(opening);

      assert.equal((yield* Ref.get(state)).closeCount, 1);
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId));
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));

      yield* Ref.set(holdHandshake, false);
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const replacement = (yield* Ref.get(mcpConfigs)).at(-1);
      const replacementToken = replacement?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(replacementToken);
      assert.notEqual(replacementToken, token);
      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(projection.providerSessions.at(-1)?.status, "ready");

      yield* manager.close(providerSessionId);
      assert.isUndefined(yield* registry.resolve(replacementToken!));
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          mcpConfigs,
          beforeOpen: () =>
            Ref.get(holdHandshake).pipe(
              Effect.flatMap((hold) =>
                hold
                  ? Deferred.succeed(handshakeStarted, undefined).pipe(Effect.andThen(Effect.never))
                  : Effect.void,
              ),
            ),
          spawnBeforeOpen: true,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a shared session busy when another thread's start is stopped early",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const projectId = ProjectId.make("project-provider-session-manager-shared-stopped-start");
      const holdProjectRead = yield* Ref.make(false);
      const projectReadHeld = yield* Deferred.make<void>();
      const projectServiceLayer = Layer.mock(ProjectService.ProjectService)({
        getById: (requestedProjectId) =>
          Ref.get(holdProjectRead).pipe(
            Effect.flatMap((hold) =>
              hold
                ? Deferred.succeed(projectReadHeld, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.succeedSome(makeBrowserAccessProject(requestedProjectId)),
            ),
          ),
      });
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadA = ThreadId.make("thread-provider-session-manager-shared-stopped-a");
        const threadB = ThreadId.make("thread-provider-session-manager-shared-stopped-b");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadA, now, projectId }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadB, now, projectId }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: threadA,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: threadB,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const startTurn = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
            return yield* runtime.startTurn({
              appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
              threadId,
              runId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
              rootNodeId: idAllocator.derive.rootNode({ runId }),
              providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
                text: "turn",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            });
          });

        yield* startTurn(threadB);

        yield* manager.detach({ providerSessionId, threadId: threadA });
        yield* Ref.set(holdProjectRead, true);
        const startingA = yield* startTurn(threadA).pipe(Effect.forkChild);
        yield* Deferred.await(projectReadHeld);
        yield* Fiber.interrupt(startingA);

        yield* TestClock.adjust("2 seconds");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            projectServiceLayer,
            serverSettingsLayer: ServerSettings.layerTest({
              projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: true } },
            }),
          }),
        ),
      );
    }),
);

// regression: #15571 an interrupted session start did not clean up
it.effect(
  "ProviderSessionManagerV2 keeps a shared session busy when a stopped start still ends its turn",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      // Like OpenCode2, a stopped start can still emit turn.terminal later.
      const holdStart = yield* Ref.make(false);
      const startHeld = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadA = ThreadId.make("thread-provider-session-manager-stopped-ended-a");
        const threadB = ThreadId.make("thread-provider-session-manager-stopped-ended-b");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadA, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadB, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: threadA,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: threadB,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const providerThreadOf = (threadId: ThreadId) =>
          makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: `native-${threadId}`,
          });
        const startTurn = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
            return yield* runtime.startTurn({
              appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
              threadId,
              runId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
              rootNodeId: idAllocator.derive.rootNode({ runId }),
              providerThread: providerThreadOf(threadId),
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
                text: "turn",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            });
          });

        yield* startTurn(threadB);

        yield* Ref.set(holdStart, true);
        const startingA = yield* startTurn(threadA).pipe(Effect.forkChild);
        yield* Deferred.await(startHeld);
        yield* Fiber.interrupt(startingA);

        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThreadOf(threadA).id,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "native-turn-stopped-a",
          }),
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });

        yield* TestClock.adjust("2 seconds");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            startTurn: Ref.get(holdStart).pipe(
              Effect.flatMap((hold) =>
                hold
                  ? Deferred.succeed(startHeld, undefined).pipe(Effect.andThen(Effect.never))
                  : Effect.void,
              ),
            ),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 gives up on a provider that never confirms a Stop", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-unresponsive-stop");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const stopping = yield* runtime
        .interruptTurn({
          providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
          providerTurnId: idAllocator.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "native-turn-unresponsive",
          }),
        })
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(ProviderSessionManager.PROVIDER_INTERRUPT_TIMEOUT_MS);
      assert.equal((yield* Fiber.join(stopping))._tag, "ProviderAdapterInterruptTimeoutError");
    }).pipe(
      Effect.provide(
        layerTest({ state, idleTimeoutMs: 60_000, interruptTurn: () => Effect.never }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a shared session a sibling is busy on when releasing",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const stopping = ThreadId.make("thread-provider-session-manager-release-stopping");
        const sibling = ThreadId.make("thread-provider-session-manager-release-sibling");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: stopping, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: sibling, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: stopping,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: sibling,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const providerThreadOf = (threadId: ThreadId) =>
          makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: `native-${threadId}`,
          });
        const runId = idAllocator.derive.run({ threadId: sibling, ordinal: 1 });
        yield* runtime.startTurn({
          appThread: (yield* projectionStore.getThreadProjection(sibling)).thread,
          threadId: sibling,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId }),
          providerThread: providerThreadOf(sibling),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({ threadId: sibling, ordinal: 1 }),
            text: "turn",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const release = (own: ThreadId) =>
          manager.releaseUnlessBusy({
            providerSessionId,
            ownProviderThreadIds: [providerThreadOf(own).id],
            reason: "manual_shutdown",
          });

        assert.isFalse(yield* release(stopping));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.isTrue(yield* release(sibling));
        assert.isFalse(yield* manager.isLive(providerSessionId));

        // A turn that starts on a runtime released meanwhile fails instead of running on it.
        const startOnReleasedRuntime = Effect.gen(function* () {
          const lateRunId = idAllocator.derive.run({ threadId: stopping, ordinal: 1 });
          return yield* Effect.flip(
            runtime.startTurn({
              appThread: (yield* projectionStore.getThreadProjection(stopping)).thread,
              threadId: stopping,
              runId: lateRunId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: idAllocator.derive.runAttempt({ runId: lateRunId, attemptOrdinal: 1 }),
              rootNodeId: idAllocator.derive.rootNode({ runId: lateRunId }),
              providerThread: providerThreadOf(stopping),
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* idAllocator.allocate.message({ threadId: stopping, ordinal: 1 }),
                text: "turn",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            }),
          );
        });
        assert.equal((yield* startOnReleasedRuntime)._tag, "ProviderAdapterTurnStartError");

        // Nor may it leave its turn busy on a replacement opened under the same id.
        yield* manager.open({
          threadId: sibling,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        assert.equal((yield* startOnReleasedRuntime)._tag, "ProviderAdapterTurnStartError");
        assert.isTrue(yield* release(sibling));
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60 * 60_000 })));
    }),
);

it.effect("ProviderSessionManagerV2 stops a session still opening when its layer shuts down", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const handshakeStarted = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-shutdown-during-open");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.forkDetach);
      yield* Deferred.await(handshakeStarted);
      assert.equal((yield* Ref.get(state)).closeCount, 0);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen: () =>
            Deferred.succeed(handshakeStarted, undefined).pipe(Effect.andThen(Effect.never)),
          spawnBeforeOpen: true,
        }),
      ),
    );

    assert.equal((yield* Ref.get(state)).closeCount, 1);
  }),
);

it.effect(
  "ProviderSessionManagerV2 projects idle extension statuses and rejects a retired runtime's updates",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("thread-extension-status");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const firstClient = yield* runtime.subscribeEvents!;
        const secondClient = yield* runtime.subscribeEvents!;
        const oldQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(oldQueue);
        const statuses = [{ key: "watch", text: "Watching 4 files" }];
        yield* Queue.offer(oldQueue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: { ...runtime.providerSession, extensionStatuses: statuses },
        });
        yield* Effect.all([
          firstClient.events.pipe(Stream.runHead),
          secondClient.events.pipe(Stream.runHead),
        ]);
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
            ?.extensionStatuses,
          statuses,
        );
        const reused = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        assert.deepEqual(reused.providerSession.extensionStatuses, statuses);
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
              type: "provider-session.updated",
              threadId,
              driver: CODEX_DRIVER,
              providerInstanceId: modelSelection.instanceId,
              occurredAt: yield* DateTime.now,
              payload: reused.providerSession,
            },
          ],
        });
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
            ?.extensionStatuses,
          statuses,
        );
        yield* manager.close(providerSessionId);
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
            ?.extensionStatuses,
          [],
        );
        const replacement = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const replacementClient = yield* replacement.subscribeEvents!;
        const newQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(newQueue);
        yield* Queue.offer(oldQueue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: {
            ...runtime.providerSession,
            extensionStatuses: [{ key: "stale", text: "Old session" }],
          },
        });
        yield* Queue.offer(newQueue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: {
            ...replacement.providerSession,
            extensionStatuses: [{ key: "new", text: "New session" }],
          },
        });
        yield* replacementClient.events.pipe(Stream.runHead);
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
            ?.extensionStatuses,
          [{ key: "new", text: "New session" }],
        );
        assert.lengthOf((yield* projectionStore.getThreadProjection(threadId)).messages, 0);
        assert.lengthOf((yield* projectionStore.getThreadProjection(threadId)).turnItems, 0);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            extensionStatuses: [{ key: "initial", text: "Watching" }],
          }),
        ),
      );
    }),
);

it.effect.each(["session metadata", "session status changes", "provider work"] as const)(
  "ProviderSessionManagerV2 expires idle sessions according to %s",
  (activity) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("thread-session-metadata-idle");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const subscriber = yield* runtime.subscribeEvents!;
        const observed = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* subscriber.events.pipe(
          Stream.runForEach((event) => Queue.offer(observed, event)),
          Effect.ignore,
          Effect.forkScoped,
        );
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        const waitingSession = { ...runtime.providerSession, status: "waiting" as const };
        yield* Queue.offer(queue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: waitingSession,
        });
        yield* Queue.take(observed);

        for (const text of ["Watching 1 file", "Watching 2 files"]) {
          yield* TestClock.adjust("300 millis");
          yield* Queue.offer(queue!, {
            type: "provider_session.updated",
            driver: CODEX_DRIVER,
            providerSession: {
              ...waitingSession,
              extensionStatuses: [{ key: "watch", text }],
            },
          });
          yield* Queue.take(observed);
        }
        yield* TestClock.adjust("300 millis");
        const statuses = [{ key: "watch", text: "Watching 3 files" }];
        yield* Queue.offer(
          queue!,
          activity === "provider work"
            ? {
                type: "provider_thread.updated",
                driver: CODEX_DRIVER,
                providerThread: makeProviderThread({
                  idAllocator,
                  threadId,
                  providerSessionId,
                  now: yield* DateTime.now,
                }),
              }
            : {
                type: "provider_session.updated",
                driver: CODEX_DRIVER,
                providerSession: {
                  ...waitingSession,
                  status: activity === "session status changes" ? "ready" : "waiting",
                  extensionStatuses: statuses,
                },
              },
        );
        yield* Queue.take(observed);
        if (activity !== "provider work") {
          assert.deepEqual(
            (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
              ?.extensionStatuses,
            statuses,
          );
        }
        const afterSequence = yield* eventSink.latestSequence({ threadId });
        yield* TestClock.adjust("100 millis");
        assert.equal(yield* manager.isLive(providerSessionId), activity !== "session metadata");
        if (activity !== "session metadata") {
          yield* TestClock.adjust("900 millis");
        }
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        yield* eventSink
          .stream({ threadId, afterSequence, eventType: "provider-session.updated" })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "provider-session.updated" &&
                stored.event.payload.status === "stopped",
            ),
            Stream.runHead,
          );
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions.at(-1)
            ?.extensionStatuses,
          [],
        );
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000 })));
    }),
);

it.effect.each([
  "a resumable session at the 10-minute setting",
  "a non-resumable session at 30 minutes when the resumable setting is short",
] as const)("ProviderSessionManagerV2 releases %s", (label) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const resumable = label.startsWith("a resumable");
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const threadId = ThreadId.make("thread-idle-release-by-resumability");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
        ],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      yield* TestClock.adjust(
        Duration.millis(resumable ? 9 * 60_000 + 59_000 : 29 * 60_000 + 59_000),
      );
      assert.isTrue(yield* manager.isLive(providerSessionId));
      yield* TestClock.adjust(Duration.seconds(2));
      assert.isFalse(yield* manager.isLive(providerSessionId));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 30 * 60_000,
          ...(resumable ? { canResumeAfterRestart: true } : {}),
          // A short resumable setting must not shorten a non-resumable session's wait.
          ...(resumable
            ? {}
            : {
                serverSettingsLayer: ServerSettings.layerTest({
                  releaseIdleAgentSessionsAfter: Duration.minutes(1),
                }),
              }),
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 keeps an idle session for the time its runtime asks for", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const threadId = ThreadId.make("thread-idle-release-runtime-timeout");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
        ],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      // The 10-minute release setting would already have closed it.
      yield* TestClock.adjust(Duration.millis(29 * 60_000 + 59_000));
      assert.isTrue(yield* manager.isLive(providerSessionId));
      yield* TestClock.adjust(Duration.seconds(2));
      assert.isFalse(yield* manager.isLive(providerSessionId));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          canResumeAfterRestart: true,
          runtimeIdleTimeoutMs: 30 * 60_000,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 applies a release-time setting change to the next idle window",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const settings = yield* ServerSettings.ServerSettingsService;
        const threadId = ThreadId.make("thread-idle-release-setting");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
          ],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        yield* TestClock.adjust(Duration.minutes(1));
        assert.isTrue(yield* manager.isLive(providerSessionId));

        yield* settings.updateSettings({ releaseIdleAgentSessionsAfter: Duration.minutes(2) });
        // Any activity re-arms the window, reading the setting as it is now.
        yield* manager.get(providerSessionId);
        yield* TestClock.adjust(Duration.millis(1 * 60_000 + 59_000));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        yield* TestClock.adjust(Duration.seconds(2));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 30 * 60_000,
            canResumeAfterRestart: true,
            serverSettingsLayer: ServerSettings.layerTest({
              releaseIdleAgentSessionsAfter: Duration.minutes(4),
            }),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 resumes a released session on the next turn", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-idle-release-resume");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });

      const firstRuntime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const releasedSession = firstRuntime.providerSession;
      yield* TestClock.adjust("1 second");
      assert.isFalse(yield* manager.isLive(providerSessionId));
      assert.equal((yield* Ref.get(state)).closeCount, 1);

      // What the next turn does: open again from the released projection, then resume its thread.
      const resumedRuntime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
        resumeFromSession: releasedSession,
        initialNativeThreadId: providerThread.nativeThreadRef?.nativeId ?? "native-thread",
      });
      const resumedThread = yield* resumedRuntime.resumeThread({
        providerThread,
        threadId,
        modelSelection,
        runtimePolicy,
      });
      assert.equal(
        resumedThread.nativeThreadRef?.nativeId,
        providerThread.nativeThreadRef?.nativeId,
      );
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      yield* resumedRuntime.startTurn({
        appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread: resumedThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
          text: "turn",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });

      const resumedState = yield* Ref.get(state);
      assert.equal(resumedState.openCount, 2);
      assert.equal(resumedState.resumeCount, 1);
      assert.isTrue(yield* manager.isLive(providerSessionId));
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 30 * 60_000,
          resumableIdleTimeoutMs: 500,
          canResumeAfterRestart: true,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a process-bound session past the pin cap while roster work runs",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const probe = yield* Ref.make(true);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-roster");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [
            { taskId: "background-sleep", kind: "command", description: "sleep 300" },
          ],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        // Five hours is past the default four-hour pin cap; the running task holds the session.
        yield* TestClock.adjust(Duration.hours(5));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        // Released at the first check after the probe reports no pending work.
        yield* Ref.set(probe, false);
        yield* TestClock.adjust(Duration.seconds(61));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            hasPendingBackgroundWork: Ref.get(probe),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 rechecks an exempt pin without nesting a call and span per window",
  () => {
    const recording = RecordingTracer.make();
    return Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const probe = yield* Ref.make(true);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-recheck-span");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [{ taskId: "background-sleep", kind: "command" }],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        // Five windows, each exempt: one loop keeps one call and one open span.
        yield* TestClock.adjust(Duration.minutes(5));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.equal(
          recording.started.filter(
            (span) => span.name === "ProviderSessionManager.releaseIfStillIdle",
          ).length,
          1,
          "the recheck reuses the same call and span instead of nesting one per window",
        );

        yield* Ref.set(probe, false);
        yield* TestClock.adjust(Duration.seconds(61));
        assert.isFalse(yield* manager.isLive(providerSessionId));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            hasPendingBackgroundWork: Ref.get(probe),
          }),
        ),
      );
    }).pipe(Effect.withTracer(recording.tracer));
  },
);

it.effect(
  "ProviderSessionManagerV2 keeps a process-bound session past the pin cap while a native subagent turn item runs",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const probe = yield* Ref.make(true);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-native-subagent");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        // Claude background subagents are projected as turn items, not on the roster.
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
        });
        yield* seedSubagentTurnItem({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        yield* TestClock.adjust(Duration.hours(5));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        yield* Ref.set(probe, false);
        yield* TestClock.adjust(Duration.seconds(61));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            hasPendingBackgroundWork: Ref.get(probe),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a process-bound session past the pin cap while a scheduled wake-up waits",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const probe = yield* Ref.make(true);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-scheduled-wakeup");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [
            {
              taskId: "claude-schedule-wakeup",
              kind: "background_task",
              description: "Wake-up at 2026-12-14T18:32:00.000Z: Check the deploy",
              awaited: true,
            },
          ],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        // Five hours is far past the pin cap; the scheduled wake-up holds the session.
        yield* TestClock.adjust(Duration.hours(5));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        // The wake fires: the entry leaves the roster and the window applies again.
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
        });
        yield* Ref.set(probe, false);
        yield* TestClock.adjust(Duration.seconds(61));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 60_000,
            hasPendingBackgroundWork: Ref.get(probe),
          }),
        ),
      );
    }),
);

it.effect.each([
  "a completed subagent turn item",
  "an app-owned subagent turn item",
  "another session's roster",
  "a running native subagent on another session's provider thread",
] as const)("ProviderSessionManagerV2 releases at the pin cap when the only work is %s", (only) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-idle-pin-not-exempt");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const anotherSession = only === "another session's roster";
      const otherSessionSubagent =
        only === "a running native subagent on another session's provider thread";
      const providerThread = yield* seedAttachedProviderThread({
        idAllocator,
        eventSink,
        threadId,
        providerSessionId,
        now,
      });
      if (anotherSession || otherSessionSubagent) {
        const otherThreadId = ThreadId.make("thread-idle-pin-not-exempt-other");
        const otherProviderThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId: yield* idAllocator.allocate.providerSession({
            providerInstanceId: modelSelection.instanceId,
            threadId: otherThreadId,
          }),
          now,
          nativeThreadId: "native-thread-other-session",
          ...(anotherSession
            ? {
                pendingBackgroundTasks: [
                  { taskId: "other-session-task", kind: "command" as const },
                ],
              }
            : {}),
        });
        if (otherSessionSubagent) {
          yield* seedSubagentTurnItem({
            idAllocator,
            eventSink,
            threadId,
            providerThreadId: otherProviderThread.id,
            now,
          });
        }
      } else {
        yield* seedSubagentTurnItem({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
          ...(only === "a completed subagent turn item"
            ? { status: "completed" as const }
            : { origin: "app_owned" as const }),
        });
      }
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      // The probe is true throughout, but none of these is running process-bound work.
      yield* TestClock.adjust(Duration.minutes(4));
      assert.isFalse(
        yield* manager.isLive(providerSessionId),
        "work that is not running for this session keeps the cap",
      );
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          maxIdlePinMs: 120_000,
          hasPendingBackgroundWork: Effect.succeed(true),
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 pins on a probe failure, logs it, and still releases at the cap",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const logs: Array<string> = [];
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-probe-failure");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          // Running roster work must not exempt a window whose probe failed.
          pendingBackgroundTasks: [{ taskId: "roster-during-probe-failure", kind: "command" }],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        yield* TestClock.adjust(Duration.seconds(60));
        assert.isTrue(
          yield* manager.isLive(providerSessionId),
          "a failed probe pins the session for the window",
        );
        assert.isTrue(
          logs.some((line) =>
            line.includes("orchestration-v2.driver-session.idle-release-probe-failed"),
          ),
          `the failure is logged: ${JSON.stringify(logs)}`,
        );

        // A failing probe never exempts the pin from the cap.
        yield* TestClock.adjust(Duration.seconds(121));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerTest({
              state,
              idleTimeoutMs: 60_000,
              maxIdlePinMs: 120_000,
              hasPendingBackgroundWork: Effect.die("probe failed"),
            }),
            Logger.layer([
              Logger.make((options) => {
                logs.push(String(options.message));
              }),
            ]),
          ),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 releases at the pin cap when the runtime outlives its process",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-non-process-bound");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [{ taskId: "shared-server-task", kind: "command" }],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        yield* TestClock.adjust(Duration.minutes(4));
        assert.isFalse(
          yield* manager.isLive(providerSessionId),
          "work that outlives the process keeps the cap",
        );
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            backgroundTasksEndWithProcess: false,
            hasPendingBackgroundWork: Effect.succeed(true),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps the pin and roster when a turn fails while background work runs",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-failed-turn-keeps-pin");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const task: OrchestrationV2PendingBackgroundTask = {
          taskId: "failed-turn-sleep",
          kind: "command",
          description: "sleep 300",
          awaited: true,
        };
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [task],
        });
        const run = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const subscription = yield* runtime.subscribeEvents!;
        const observed = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* subscription.events.pipe(
          Stream.runForEach((event) => Queue.offer(observed, event)),
          Effect.ignore,
          Effect.forkScoped,
        );
        const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "failed-turn-keeps-pin-turn",
        });
        // Waits until the pump has handled the event, so clock moves start after it.
        const offer = (event: ProviderAdapter.ProviderAdapterV2Event) =>
          Queue.offer(adapterQueue, event).pipe(Effect.andThen(Queue.take(observed)));

        // The idle window ends with the probe still reporting the running task:
        // the session pins, and the 2-minute cap runs from here.
        yield* TestClock.adjust(Duration.seconds(60));
        assert.isTrue(yield* manager.isLive(providerSessionId), "the session pins on pending work");

        // The turn fails on its still-live process and settles: provider turn,
        // provider thread (roster kept) and the terminal event, in adapter order.
        const failedAt = yield* DateTime.now;
        yield* offer({
          type: "provider_turn.updated",
          driver: CODEX_DRIVER,
          threadId,
          providerTurn: {
            id: providerTurnId,
            providerThreadId: providerThread.id,
            nodeId: idAllocator.derive.rootNode({ runId: run.id }),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "failed",
            startedAt: now,
            completedAt: failedAt,
          },
        });
        yield* offer({
          type: "provider_thread.updated",
          driver: CODEX_DRIVER,
          providerThread: {
            ...providerThread,
            status: "idle",
            pendingBackgroundTasks: [task],
          },
        });
        yield* offer({
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThread.id,
          providerTurnId,
          runOrdinal: 1,
          failureItemOrdinal: 0,
          status: "failed",
          failure: makeProviderFailure({
            message: "Provider failed",
            code: "provider_failed",
            class: "transport_error",
            retryable: false,
          }),
          threadDisposition: "reusable",
        });

        const rosterAndRecord = projectionStore.getThreadProjection(threadId).pipe(
          Effect.map((projection) => ({
            tasks: projection.providerThreads[0]?.pendingBackgroundTasks ?? [],
            recorded: projection.runs.find((candidate) => candidate.id === run.id)
              ?.restartCancelledBackgroundWork,
          })),
        );
        const settled = yield* rosterAndRecord;
        assert.deepEqual(settled.tasks, [task], "the failed turn keeps the roster it still runs");
        assert.equal(settled.recorded, undefined, "a failed turn records no lost work");
        assert.lengthOf(yield* Ref.get(effects), 0, "a failed turn queues no continuation");

        // One more idle window: still pinned on the same budget, roster intact.
        yield* TestClock.adjust(Duration.seconds(60));
        assert.isTrue(yield* manager.isLive(providerSessionId));
        assert.deepEqual((yield* rosterAndRecord).tasks, [task]);

        // The cap runs from the original pin, so the failed turn does not extend it.
        yield* TestClock.adjust(Duration.seconds(61));
        assert.isFalse(
          yield* manager.isLive(providerSessionId),
          "the pin cap releases at its original deadline after a failed turn",
        );
        assert.equal((yield* Ref.get(state)).closeCount, 1);
        assert.equal((yield* rosterAndRecord).recorded, undefined);
        assert.lengthOf(yield* Ref.get(effects), 0);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            backgroundTasksEndWithProcess: false,
            hasPendingBackgroundWork: Effect.succeed(true),
            capturedEffects: effects,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 restarts the pin budget when a running turn reports activity",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-running-turn-restarts-pin");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [{ taskId: "running-turn-sleep", kind: "command" }],
        });
        const run = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const subscription = yield* runtime.subscribeEvents!;
        const observed = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* subscription.events.pipe(
          Stream.runForEach((event) => Queue.offer(observed, event)),
          Effect.ignore,
          Effect.forkScoped,
        );
        const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;

        yield* TestClock.adjust(Duration.seconds(60));
        assert.isTrue(yield* manager.isLive(providerSessionId), "the session pins on pending work");

        // A running turn's progress restarts the pin budget, as it always has.
        yield* Queue.offer(adapterQueue, {
          type: "provider_turn.updated",
          driver: CODEX_DRIVER,
          threadId,
          providerTurn: {
            id: idAllocator.derive.providerTurn({
              driver: CODEX_DRIVER,
              nativeTurnId: "running-turn-restarts-pin-turn",
            }),
            providerThreadId: providerThread.id,
            nodeId: idAllocator.derive.rootNode({ runId: run.id }),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running",
            startedAt: now,
            completedAt: null,
          },
        }).pipe(Effect.andThen(Queue.take(observed)));

        yield* TestClock.adjust(Duration.seconds(121));
        assert.isTrue(
          yield* manager.isLive(providerSessionId),
          "running activity restarts the pin budget past the original cap",
        );
        yield* TestClock.adjust(Duration.seconds(61));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            backgroundTasksEndWithProcess: false,
            hasPendingBackgroundWork: Effect.succeed(true),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 releases at the pin cap when a process-bound pin has no running roster work",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-pin-empty-roster");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        // A probe true on delivery-only state (wake frames, a buffered notice) is not exempt.
        yield* TestClock.adjust(Duration.minutes(4));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            hasPendingBackgroundWork: Effect.succeed(true),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 records awaited work an idle release clears and continues the run once",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const eventStore = yield* EventStore.EventStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-release-records");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [
            { taskId: "awaited-sleep", kind: "command", description: "sleep 300", awaited: true },
          ],
        });
        const run = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        // The probe fails for the whole cap, so the pin releases with the roster still set.
        yield* TestClock.adjust(Duration.minutes(3));
        assert.isFalse(yield* manager.isLive(providerSessionId));

        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.deepEqual(
          projection.runs
            .find((candidate) => candidate.id === run.id)
            ?.restartCancelledBackgroundWork?.map((work) => [work.id, work.awaited, work.cause]),
          [["awaited-sleep", true, "idle_release"]],
          "the run records the released task with the release cause",
        );
        assert.equal(
          projection.providerThreads[0]?.pendingBackgroundTasks?.length ?? 0,
          0,
          "the roster is cleared after the record",
        );
        const stored = [...(yield* eventStore.read({ threadId }).pipe(Stream.runCollect))];
        const cancelledSequence = stored.find(
          ({ event }) => event.type === "run.background-work-cancelled",
        )?.sequence;
        const clearedSequence = stored.find(
          ({ event }) =>
            event.type === "provider-thread.updated" &&
            (event.payload.pendingBackgroundTasks?.length ?? 0) === 0,
        )?.sequence;
        assert.isDefined(cancelledSequence);
        assert.isDefined(clearedSequence);
        assert.isBelow(
          cancelledSequence!,
          clearedSequence!,
          "the record is committed before the roster clear, so a crash between them loses nothing",
        );
        const captured = yield* Ref.get(effects);
        assert.lengthOf(captured, 1, "exactly one continuation is queued");
        assert.equal(captured[0]?.commandId, `command:provider-exit-continuation:${run.id}`);
        assert.deepEqual(captured[0]?.request, {
          type: "provider-runtime.continue",
          sourceRunId: run.id,
        });
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            hasPendingBackgroundWork: Effect.die("probe failed"),
            capturedEffects: effects,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 records idle-released work on the run current at the release, not a later one",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const flaky: FlakyReleaseWrites = {
        failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
        failures: yield* Queue.unbounded<void>(),
        pauseSessionWrites: {
          paused: yield* Deferred.make<void>(),
          resume: yield* Deferred.make<void>(),
        },
      };
      const pause = flaky.pauseSessionWrites!;
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-release-not-after");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [
            { taskId: "awaited-sleep", kind: "command", description: "sleep 300", awaited: true },
          ],
        });
        const releasedRun = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        // Hold the release at its first record write, after the release time is taken.
        const releasing = yield* manager
          .release({ providerSessionId, reason: "idle_timeout" })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.await(pause.paused);
        yield* TestClock.adjust(Duration.seconds(1));
        const laterRun = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now: yield* DateTime.now,
          ordinal: 2,
        });
        yield* Deferred.succeed(pause.resume, undefined);
        yield* Fiber.join(releasing);

        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.deepEqual(
          projection.runs
            .find((candidate) => candidate.id === releasedRun.id)
            ?.restartCancelledBackgroundWork?.map((work) => [work.id, work.cause]),
          [["awaited-sleep", "idle_release"]],
          "the run current at the release records the work",
        );
        assert.isUndefined(
          projection.runs.find((candidate) => candidate.id === laterRun.id)
            ?.restartCancelledBackgroundWork,
          "a run requested while the release was being written does not record it",
        );
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            flakyReleaseWrites: flaky,
          }),
        ),
      );
    }),
);

it.effect.each(["idle_timeout", "manual_shutdown", "server_shutdown", "late_completion"] as const)(
  "ProviderSessionManagerV2 ends the commands a release leaves running (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      const before = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`thread-release-commands-${scenario}`);
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
        });
        const finishedRun = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
          status: "completed",
        });
        const liveRun = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
          ordinal: 2,
          status: "running",
        });
        const otherThread = {
          ...providerThread,
          id: ProviderThreadId.make(`${providerThread.id}:other`),
          providerSessionId: ProviderSessionId.make(`${providerSessionId}:other`),
        };
        const command = (
          name: string,
          runId: RunId,
          providerThreadId: ProviderThreadId,
          ordinal: number,
        ) => ({
          id: TurnItemId.make(`${threadId}:${name}`),
          threadId,
          runId,
          nodeId: null,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "running" as const,
          title: name,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution" as const,
          input: `sleep 3600 # ${name}`,
        });
        const left = command("left", finishedRun.id, providerThread.id, 1);
        const items = [
          left,
          command("live", liveRun.id, providerThread.id, 2),
          command("other", finishedRun.id, otherThread.id, 3),
        ];
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "provider-thread.updated",
              threadId,
              occurredAt: now,
              payload: otherThread,
            },
            ...(yield* Effect.forEach(items, (payload) =>
              Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({
                id,
                type: "turn-item.updated" as const,
                threadId,
                occurredAt: now,
                payload,
              })),
            )),
          ],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        if (scenario === "late_completion") {
          const completedId = yield* idAllocator.allocate.event({ threadId });
          yield* Ref.set(
            before,
            eventSink
              .write({
                events: [
                  {
                    id: completedId,
                    type: "turn-item.updated",
                    threadId,
                    occurredAt: now,
                    payload: { ...left, status: "completed", completedAt: now },
                  },
                ],
              })
              .pipe(Effect.orDie),
          );
        }

        yield* manager.release({
          providerSessionId,
          reason: scenario === "late_completion" ? "manual_shutdown" : scenario,
        });

        const projection = yield* projectionStore.getThreadProjection(threadId);
        const status = (name: string) =>
          projection.turnItems.find((item) => item.id === `${threadId}:${name}`)?.status;
        assert.deepEqual(
          [status("left"), status("live"), status("other")],
          [
            scenario === "server_shutdown"
              ? "running"
              : scenario === "late_completion"
                ? "completed"
                : "cancelled",
            "running",
            "running",
          ],
        );
        assert.deepEqual(
          projection.runs.flatMap((candidate) =>
            (candidate.restartCancelledBackgroundWork ?? []).map((work) => [
              work.id,
              work.kind,
              work.cause,
            ]),
          ),
          scenario === "idle_timeout" ? [[left.id, "shell", "idle_release"]] : [],
        );
        assert.lengthOf(yield* Ref.get(effects), 0, "a lost command starts no turn");
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            backgroundTasksEndWithProcess: false,
            idleTimeoutMs: 60_000,
            ...(scenario === "late_completion"
              ? { beforeUnchangedWrite: before }
              : { capturedEffects: effects }),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 continues a run once for the native sub-agents idle releases lose",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-release-subagents");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
        });
        const subagent = (name: string, runId: RunId, ordinal: number) => ({
          id: TurnItemId.make(`${threadId}:${name}`),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "running" as const,
          title: name,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "subagent" as const,
          subagentId: NodeId.make(`${threadId}:${name}`),
          origin: "provider_native" as const,
          driver: CODEX_DRIVER,
          providerInstanceId: modelSelection.instanceId,
          childThreadId: null,
          prompt: name,
          result: null,
        });
        const loseToIdleRelease = (items: ReadonlyArray<ReturnType<typeof subagent>>) =>
          Effect.gen(function* () {
            yield* eventSink.write({
              events: yield* Effect.forEach(items, (payload) =>
                Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({
                  id,
                  type: "turn-item.updated" as const,
                  threadId,
                  occurredAt: now,
                  payload,
                })),
              ),
            });
            yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
            yield* manager.release({ providerSessionId, reason: "idle_timeout" });
          });

        const source = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
          status: "completed",
        });
        yield* loseToIdleRelease([
          subagent("first", source.id, 1),
          subagent("second", source.id, 2),
        ]);
        const followUp = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
          ordinal: 2,
          status: "completed",
          restartContinuationOfRunId: source.id,
        });
        yield* loseToIdleRelease([subagent("third", followUp.id, 3)]);

        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.deepEqual(
          projection.turnItems
            .filter((item) => item.type === "subagent")
            .map((item) => item.status),
          ["cancelled", "cancelled", "cancelled"],
        );
        assert.deepEqual(
          projection.runs.map((run) =>
            (run.restartCancelledBackgroundWork ?? []).map((work) => [work.kind, work.cause]),
          ),
          [
            [
              ["subagent", "idle_release"],
              ["subagent", "idle_release"],
            ],
            [["subagent", "idle_release"]],
          ],
        );
        assert.deepEqual(
          (yield* Ref.get(effects)).map((effect) => effect.request),
          [{ type: "provider-runtime.continue", sourceRunId: source.id }],
        );
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            backgroundTasksEndWithProcess: false,
            idleTimeoutMs: 60_000,
            capturedEffects: effects,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 records unawaited work an idle release clears without continuing the run",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-release-unawaited");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [
            { taskId: "unawaited-sleep", kind: "command", description: "sleep 300" },
          ],
        });
        const run = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        yield* TestClock.adjust(Duration.minutes(3));
        assert.isFalse(yield* manager.isLive(providerSessionId));

        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.deepEqual(
          projection.runs
            .find((candidate) => candidate.id === run.id)
            ?.restartCancelledBackgroundWork?.map((work) => [work.id, work.awaited, work.cause]),
          [["unawaited-sleep", undefined, "idle_release"]],
          "the run still records the released task",
        );
        assert.lengthOf(
          yield* Ref.get(effects),
          0,
          "unawaited work waits for the next user message instead of waking the agent",
        );
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            hasPendingBackgroundWork: Effect.die("probe failed"),
            capturedEffects: effects,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 clears the roster without a cancelled-work record on a manual shutdown",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-manual-shutdown-records");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [
            { taskId: "awaited-sleep", kind: "command", description: "sleep 300", awaited: true },
          ],
        });
        const run = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        yield* manager.release({ providerSessionId, reason: "manual_shutdown" });

        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.isUndefined(
          projection.runs.find((candidate) => candidate.id === run.id)
            ?.restartCancelledBackgroundWork,
          "a user's shutdown writes no cancelled-work record",
        );
        assert.equal(projection.providerThreads[0]?.pendingBackgroundTasks?.length ?? 0, 0);
        assert.lengthOf(yield* Ref.get(effects), 0, "and queues no continuation");
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            capturedEffects: effects,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 queues one continuation for two consecutive idle releases",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effects = yield* Ref.make<ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-idle-release-continuation-chain");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const providerThread = yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now,
          pendingBackgroundTasks: [{ taskId: "awaited-sleep-1", kind: "command", awaited: true }],
        });
        const firstRun = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        yield* TestClock.adjust(Duration.minutes(3));
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.lengthOf(yield* Ref.get(effects), 1);

        // The continuation run does the same work and hits the same capped pin.
        yield* seedAttachedProviderThread({
          idAllocator,
          eventSink,
          threadId,
          providerSessionId,
          now: yield* DateTime.now,
          pendingBackgroundTasks: [{ taskId: "awaited-sleep-2", kind: "command", awaited: true }],
        });
        const secondRun = yield* seedRun({
          idAllocator,
          eventSink,
          threadId,
          providerThreadId: providerThread.id,
          now: yield* DateTime.now,
          ordinal: 2,
          restartContinuationOfRunId: firstRun.id,
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        yield* TestClock.adjust(Duration.minutes(3));
        assert.isFalse(yield* manager.isLive(providerSessionId));

        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.deepEqual(
          projection.runs
            .find((candidate) => candidate.id === secondRun.id)
            ?.restartCancelledBackgroundWork?.map((work) => work.cause),
          ["idle_release"],
          "the second release is recorded on the continuation run",
        );
        assert.lengthOf(
          yield* Ref.get(effects),
          1,
          "a continuation of an idle-released run wakes no one again",
        );
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            maxIdlePinMs: 120_000,
            hasPendingBackgroundWork: Effect.die("probe failed"),
            capturedEffects: effects,
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 interrupts event subscriptions on server shutdown", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-shutdown-subscription");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const bufferedSubscription = yield* runtime.subscribeEvents!;
      const activeSubscription = yield* runtime.subscribeEvents!;
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: runtime.providerSession,
      });
      assert.isTrue(Option.isSome(yield* activeSubscription.events.pipe(Stream.runHead)));

      yield* manager.shutdown;

      const exit = yield* bufferedSubscription.events.pipe(Stream.runCollect, Effect.exit);
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
  }),
);

it.effect("ProviderSessionManagerV2 drains subscribers when the provider stops", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-provider-stop");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const subscription = yield* runtime.subscribeEvents!;
      const collected = yield* subscription.events.pipe(Stream.runCollect, Effect.forkScoped);
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      const providerThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "provider-stop-thread",
      });
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: CODEX_DRIVER,
        nativeTurnId: "provider-stop-turn",
      });
      yield* Queue.offer(adapterQueue!, {
        type: "turn.terminal",
        driver: CODEX_DRIVER,
        providerThreadId,
        providerTurnId,
        runOrdinal: 1,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: {
          ...runtime.providerSession,
          status: "stopped",
          updatedAt: now,
        },
      });
      yield* Queue.end(adapterQueue!);

      const events = Array.from(yield* Fiber.join(collected));
      assert.deepEqual(
        events.map((event) => event.type),
        ["turn.terminal", "provider_session.updated"],
      );
      // The provider's stop is recorded first; the release records its own after closing the scope.
      yield* eventSink.stream({ threadId, eventType: "provider-session.updated" }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "provider-session.updated" &&
            stored.event.payload.status === "stopped",
        ),
        Stream.take(2),
        Stream.runDrain,
      );
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
  }),
);

// Composed fixture: provider events written by hand in the shape every adapter gives its retry
// row (one error item per provider turn, running while the provider retries).
const openRetryBudgetScenario = (state: Ref.Ref<TestProviderRuntimeState>, name: string) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make(`thread-provider-session-manager-${name}`);
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: modelSelection.instanceId,
      threadId,
    });
    const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
    yield* eventSink.write({
      events: [
        yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
        {
          id: yield* idAllocator.allocate.event({ threadId }),
          type: "provider-thread.updated",
          threadId,
          occurredAt: now,
          payload: providerThread,
        },
      ],
    });
    const runtime = yield* manager.open({
      threadId,
      providerSessionId,
      modelSelection,
      runtimePolicy,
    });
    const subscription = yield* runtime.subscribeEvents!;
    const published = yield* Queue.unbounded<void>();
    const collected = yield* subscription.events.pipe(
      Stream.tap(() => Queue.offer(published, undefined)),
      Stream.runCollect,
      Effect.forkScoped,
    );
    const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
    const providerTurnId = idAllocator.derive.providerTurn({
      driver: CODEX_DRIVER,
      nativeTurnId: `${name}-turn`,
    });
    // Waits until the pump has handled the event, so clock moves start after it.
    const offer = (event: ProviderAdapter.ProviderAdapterV2Event) =>
      Queue.offer(adapterQueue, event).pipe(Effect.andThen(Queue.take(published)));
    const retryItem = (input: {
      readonly status: "running" | "completed" | "failed" | "interrupted";
      readonly attempt: number;
      readonly failure: OrchestrationV2ProviderFailure;
      readonly updatedAt: DateTime.Utc;
      readonly retryDelayMs?: number;
    }) =>
      makeProviderRetryTurnItem({
        driver: CODEX_DRIVER,
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: providerThread.id,
        providerTurnId,
        itemOrdinal: 3,
        failure: input.failure,
        retry: {
          attempt: input.attempt,
          maxAttempts: 10,
          retryDelayMs: input.retryDelayMs ?? null,
        },
        status: input.status,
        startedAt: now,
        updatedAt: input.updatedAt,
      });
    const turnItem = (
      item:
        | { readonly type: "command_execution"; readonly input: string }
        | {
            readonly type: "approval_request";
            readonly requestId: RuntimeRequestId;
            readonly requestKind: "command";
          },
      updatedAt: DateTime.Utc,
    ): ProviderAdapter.ProviderAdapterV2Event => ({
      type: "turn_item.updated",
      driver: CODEX_DRIVER,
      turnItem: {
        id: idAllocator.derive.turnItemFromProviderItem({
          driver: CODEX_DRIVER,
          nativeItemId: `${name}-${item.type}`,
        }),
        threadId,
        // A run-scoped request; the pump stores runless ones without publishing them.
        runId: idAllocator.derive.run({ threadId, ordinal: 1 }),
        nodeId: null,
        providerThreadId: providerThread.id,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 4,
        status: item.type === "approval_request" ? "waiting" : "running",
        title: null,
        startedAt: updatedAt,
        completedAt: null,
        updatedAt,
        ...item,
      },
    });
    // What an adapter reports once a stop ends its turn.
    const endInterrupted = (completedAt: DateTime.Utc) =>
      Effect.forEach(
        [
          {
            type: "provider_turn.updated",
            driver: CODEX_DRIVER,
            threadId,
            providerTurn: {
              id: providerTurnId,
              providerThreadId: providerThread.id,
              nodeId: idAllocator.derive.rootNode({
                runId: idAllocator.derive.run({ threadId, ordinal: 1 }),
              }),
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "interrupted",
              startedAt: now,
              completedAt,
            },
          },
          {
            type: "turn.terminal",
            driver: CODEX_DRIVER,
            providerThreadId: providerThread.id,
            providerTurnId,
            runOrdinal: 1,
            status: "interrupted",
            failure: null,
            threadDisposition: "reusable",
          },
        ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
        offer,
        { discard: true },
      );
    const finish = Effect.gen(function* () {
      yield* Queue.offer(adapterQueue, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: { ...runtime.providerSession, status: "stopped", updatedAt: now },
      });
      yield* Queue.end(adapterQueue);
      return Array.from(yield* Fiber.join(collected));
    });
    const interruptCount = Ref.get(state).pipe(Effect.map((current) => current.interruptCount));
    return {
      endInterrupted,
      finish,
      interruptCount,
      now,
      offer,
      providerThread,
      providerTurnId,
      retryItem,
      runtime,
      turnItem,
    };
  });

const transportRetryFailure = makeProviderFailure({
  message: "Connection failed: error sending request",
  code: "responseStreamConnectionFailed",
  class: "transport_error",
  retryable: true,
});

it.effect("ProviderSessionManagerV2 fails a turn whose provider retries outlast the budget", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const interrupted = yield* Deferred.make<void>();
    const effect = Effect.gen(function* () {
      const scenario = yield* openRetryBudgetScenario(state, "retry-budget-exceeded");
      yield* scenario.offer({
        type: "turn_item.updated",
        driver: CODEX_DRIVER,
        turnItem: scenario.retryItem({
          status: "running",
          attempt: 1,
          failure: transportRetryFailure,
          updatedAt: scenario.now,
        }),
      });
      yield* TestClock.adjust("5 minutes");
      // A later attempt that states no delay does not move the deadline.
      yield* scenario.offer({
        type: "turn_item.updated",
        driver: CODEX_DRIVER,
        turnItem: scenario.retryItem({
          status: "running",
          attempt: 2,
          failure: transportRetryFailure,
          updatedAt: yield* DateTime.now,
        }),
      });
      yield* TestClock.adjust("4 minutes");
      assert.equal(yield* scenario.interruptCount, 0);
      yield* TestClock.adjust("1 minute");
      yield* TestClock.withLive(Deferred.await(interrupted).pipe(Effect.timeout("5 seconds")));
      const stoppedAt = yield* DateTime.now;
      yield* scenario.offer({
        type: "turn_item.updated",
        driver: CODEX_DRIVER,
        turnItem: scenario.retryItem({
          status: "interrupted",
          attempt: 2,
          failure: transportRetryFailure,
          updatedAt: stoppedAt,
        }),
      });
      yield* scenario.endInterrupted(stoppedAt);
      const events = yield* scenario.finish;

      const failure = {
        ...transportRetryFailure,
        message:
          "Connection failed: error sending request. The provider retried for 10 minutes without recovering; the retry limit is 10 minutes, so the turn was stopped.",
        retryable: false,
      };
      const retryRow = events.findLast(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      assert.deepInclude(retryRow?.type === "turn_item.updated" ? retryRow.turnItem : {}, {
        status: "failed",
        title: "Provider error",
        failure,
      });
      const providerTurn = events.find((event) => event.type === "provider_turn.updated");
      assert.equal(
        providerTurn?.type === "provider_turn.updated" ? providerTurn.providerTurn.status : null,
        "failed",
      );
      assert.deepEqual(
        events.find((event) => event.type === "turn.terminal"),
        {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: scenario.providerThread.id,
          providerTurnId: scenario.providerTurnId,
          runOrdinal: 1,
          failureItemOrdinal: 3,
          status: "failed",
          failure,
          retry: { attempt: 2, maxAttempts: 10, retryDelayMs: null },
          retryStartedAt: scenario.now,
          threadDisposition: "reusable",
        },
      );
      assert.equal(yield* scenario.interruptCount, 1);
    });

    yield* effect.pipe(
      Effect.scoped,
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60 * 60_000,
          interruptTurn: () => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
        }),
      ),
    );
  }),
);

// The adapter classifies the failure when the budget stops the turn; its row and terminal stand.
it.effect(
  "ProviderSessionManagerV2 keeps the adapter's classified failure when the budget stops the turn",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const interrupted = yield* Deferred.make<void>();
      const adapterFailure = makeProviderFailure({
        message: "The provider rate-limited the request and the retry timed out.",
        code: "responseStreamDisconnected",
        class: "usage_limit",
        retryable: false,
        resetAt: "2033-05-19T07:20:00.000Z",
      });
      const effect = Effect.gen(function* () {
        const scenario = yield* openRetryBudgetScenario(state, "retry-budget-adapter-classified");
        yield* scenario.offer({
          type: "turn_item.updated",
          driver: CODEX_DRIVER,
          turnItem: scenario.retryItem({
            status: "running",
            attempt: 1,
            failure: transportRetryFailure,
            updatedAt: scenario.now,
          }),
        });
        yield* TestClock.adjust("9 minutes");
        yield* TestClock.withLive(Effect.sleep("20 millis"));
        assert.equal(yield* scenario.interruptCount, 0);
        // The running row carried no reset, so the budget counts its 10 minutes, not reset + 10.
        yield* TestClock.adjust("1 minute");
        yield* TestClock.withLive(Deferred.await(interrupted).pipe(Effect.timeout("5 seconds")));
        const events = yield* scenario.finish;
        const retryRow = events.findLast(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
        );
        assert.deepInclude(retryRow?.type === "turn_item.updated" ? retryRow.turnItem : {}, {
          status: "failed",
          failure: adapterFailure,
        });
        const terminal = events.find((event) => event.type === "turn.terminal");
        assert.deepEqual(
          terminal?.type === "turn.terminal" ? terminal.failure : null,
          adapterFailure,
        );
        assert.equal(yield* scenario.interruptCount, 1);
      });

      yield* effect.pipe(
        Effect.scoped,
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60 * 60_000,
            // The adapter classifies its retry failure and ends the turn failed.
            interruptTurn: (input) =>
              Effect.gen(function* () {
                const threadId = input.providerThread.appThreadId;
                if (threadId === null) return;
                yield* Deferred.succeed(interrupted, undefined);
                const now = yield* DateTime.now;
                yield* Queue.offer((yield* Ref.get(state)).eventQueues.values().next().value!, {
                  type: "turn_item.updated",
                  driver: CODEX_DRIVER,
                  turnItem: makeProviderRetryTurnItem({
                    driver: CODEX_DRIVER,
                    threadId,
                    runId: null,
                    nodeId: null,
                    providerThreadId: input.providerThread.id,
                    providerTurnId: input.providerTurnId,
                    itemOrdinal: 3,
                    failure: adapterFailure,
                    retry: { attempt: 2, maxAttempts: 10, retryDelayMs: null },
                    status: "failed",
                    startedAt: now,
                    updatedAt: now,
                  }),
                });
                yield* Queue.offer((yield* Ref.get(state)).eventQueues.values().next().value!, {
                  type: "turn.terminal",
                  driver: CODEX_DRIVER,
                  providerThreadId: input.providerThread.id,
                  providerTurnId: input.providerTurnId,
                  runOrdinal: 1,
                  failureItemOrdinal: 3,
                  status: "failed",
                  failure: adapterFailure,
                  threadDisposition: "reusable",
                });
              }),
          }),
        ),
      );
    }),
);

// A retry row without a retryable flag is still budgeted: only an explicit false ends it.
it.effect.each([
  { name: "keeps a non-retryable failure", retryable: false },
  { name: "budgets a failure with no retryable flag", retryable: null },
] as const)("ProviderSessionManagerV2 $name when the budget passes", ({ retryable }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const interrupted = yield* Deferred.make<void>();
    const effect = Effect.gen(function* () {
      const scenario = yield* openRetryBudgetScenario(state, `retry-budget-retryable-${retryable}`);
      const message = "The provider rate-limited the request and the retry timed out.";
      const failure = { ...transportRetryFailure, message, retryable };
      yield* scenario.offer({
        type: "turn_item.updated",
        driver: CODEX_DRIVER,
        turnItem: scenario.retryItem({
          status: "running",
          attempt: 1,
          failure,
          updatedAt: scenario.now,
        }),
      });
      yield* TestClock.adjust("10 minutes");
      yield* TestClock.withLive(Deferred.await(interrupted).pipe(Effect.timeout("5 seconds")));
      yield* scenario.endInterrupted(yield* DateTime.now);
      const terminal = (yield* scenario.finish).find((event) => event.type === "turn.terminal");
      assert.equal(
        terminal?.type === "turn.terminal" && terminal.status === "failed"
          ? terminal.failure.message
          : null,
        retryable === false
          ? message
          : `${message} The provider retried for 10 minutes without recovering; the retry limit is 10 minutes, so the turn was stopped.`,
      );
    });

    yield* effect.pipe(
      Effect.scoped,
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60 * 60_000,
          interruptTurn: () => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
        }),
      ),
    );
  }),
);

const usageLimitRetryFailure = (resetAt: string | null) =>
  makeProviderFailure({
    message: "exceeded retry limit, last status: 429 Too Many Requests",
    code: "responseStreamDisconnected",
    class: "usage_limit",
    retryable: true,
    resetAt,
  });

const withSentenceEnd = (message: string) => (message.endsWith(".") ? message : `${message}.`);

// Each notice: minutes after the first one, its attempt and its stated delay in minutes.
it.effect.each([
  {
    name: "a first attempt's stated delay",
    notices: [{ atMinute: 0, attempt: 1, delayMinutes: 20 }],
    resetInMinutes: null,
    stopMinute: 30,
    waited: "20 minutes",
  },
  {
    name: "a later attempt's stated delay",
    notices: [
      { atMinute: 0, attempt: 1, delayMinutes: 5 },
      { atMinute: 4, attempt: 2, delayMinutes: 5 },
    ],
    resetInMinutes: null,
    stopMinute: 20,
    waited: "10 minutes",
  },
  {
    name: "one delay, not a repeated notice's copy of it",
    notices: [
      { atMinute: 0, attempt: 1, delayMinutes: 5 },
      { atMinute: 2, attempt: 1, delayMinutes: 5 },
    ],
    resetInMinutes: null,
    stopMinute: 15,
    waited: "5 minutes",
  },
  {
    name: "a usage-limit retry's reset time",
    notices: [{ atMinute: 0, attempt: 1, delayMinutes: 0 }],
    resetInMinutes: 30,
    stopMinute: 40,
    waited: "30 minutes",
  },
] as const)(
  "ProviderSessionManagerV2 waits out $name before the retry budget counts",
  ({ notices, resetInMinutes, stopMinute, waited }) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const interrupted = yield* Deferred.make<void>();
      const effect = Effect.gen(function* () {
        const scenario = yield* openRetryBudgetScenario(
          state,
          `retry-budget-wait-${stopMinute}-${notices.length}`,
        );
        const failure =
          resetInMinutes === null
            ? transportRetryFailure
            : usageLimitRetryFailure(
                DateTime.formatIso(DateTime.add(scenario.now, { minutes: resetInMinutes })),
              );
        let minute = 0;
        for (const notice of notices) {
          yield* TestClock.adjust(`${notice.atMinute - minute} minutes`);
          minute = notice.atMinute;
          yield* scenario.offer({
            type: "turn_item.updated",
            driver: CODEX_DRIVER,
            turnItem: scenario.retryItem({
              status: "running",
              attempt: notice.attempt,
              failure,
              updatedAt: yield* DateTime.now,
              retryDelayMs: notice.delayMinutes * 60_000,
            }),
          });
        }
        yield* TestClock.adjust(`${stopMinute - 1 - minute} minutes`);
        yield* TestClock.withLive(Effect.sleep("20 millis"));
        assert.equal(yield* scenario.interruptCount, 0);
        yield* TestClock.adjust("1 minute");
        yield* TestClock.withLive(Deferred.await(interrupted).pipe(Effect.timeout("5 seconds")));
        assert.equal(yield* scenario.interruptCount, 1);
        yield* scenario.endInterrupted(yield* DateTime.now);
        const terminal = (yield* scenario.finish).find((event) => event.type === "turn.terminal");
        assert.deepInclude(terminal?.type === "turn.terminal" ? terminal : {}, {
          status: "failed",
          failure: {
            ...failure,
            message: `${withSentenceEnd(failure.message)} The provider retried for ${stopMinute} minutes without recovering, ${waited} of it waiting as the provider asked; the retry limit is 10 minutes beyond that wait, so the turn was stopped.`,
            retryable: false,
          },
        });
      });

      yield* effect.pipe(
        Effect.scoped,
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 2 * 60 * 60_000,
            interruptTurn: () => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
          }),
        ),
      );
    }),
);

it.effect.each(["recovers", "starts a tool call", "asks for approval"] as const)(
  "ProviderSessionManagerV2 leaves a turn whose provider retry %s at minute 9 running",
  (outcome) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const scenario = yield* openRetryBudgetScenario(
          state,
          `retry-budget-${outcome.replaceAll(" ", "-")}`,
        );
        yield* scenario.offer({
          type: "turn_item.updated",
          driver: CODEX_DRIVER,
          turnItem: scenario.retryItem({
            status: "running",
            attempt: 1,
            failure: transportRetryFailure,
            updatedAt: scenario.now,
          }),
        });
        yield* TestClock.adjust("9 minutes");
        const at = yield* DateTime.now;
        yield* scenario.offer(
          outcome === "recovers"
            ? {
                type: "turn_item.updated",
                driver: CODEX_DRIVER,
                turnItem: scenario.retryItem({
                  status: "completed",
                  attempt: 1,
                  failure: transportRetryFailure,
                  updatedAt: at,
                }),
              }
            : outcome === "starts a tool call"
              ? scenario.turnItem({ type: "command_execution", input: "pnpm test" }, at)
              : scenario.turnItem(
                  {
                    type: "approval_request",
                    requestId: RuntimeRequestId.make("retry-budget-approval"),
                    requestKind: "command",
                  },
                  at,
                ),
        );
        // A long tool call or a wait for the user is not retrying.
        yield* TestClock.adjust("1 hour");
        yield* TestClock.withLive(Effect.sleep("20 millis"));
        assert.equal(yield* scenario.interruptCount, 0);
        yield* scenario.endInterrupted(yield* DateTime.now);
        const terminal = (yield* scenario.finish).find((event) => event.type === "turn.terminal");
        assert.equal(terminal?.type === "turn.terminal" ? terminal.status : null, "interrupted");
      });

      yield* effect.pipe(
        Effect.scoped,
        Effect.provide(layerTest({ state, idleTimeoutMs: 2 * 60 * 60_000 })),
      );
    }),
);

// The stall that otherwise hangs: a 429 retry notice with no reset time or delay, then silence.
it.effect(
  "ProviderSessionManagerV2 fails a usage-limit retry with no reset at the budget as limited",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const interrupted = yield* Deferred.make<void>();
      const effect = Effect.gen(function* () {
        const scenario = yield* openRetryBudgetScenario(state, "retry-budget-usage-limit");
        const failure = usageLimitRetryFailure(null);
        yield* scenario.offer({
          type: "turn_item.updated",
          driver: CODEX_DRIVER,
          turnItem: scenario.retryItem({
            status: "running",
            attempt: 1,
            failure,
            updatedAt: scenario.now,
          }),
        });
        yield* TestClock.adjust("9 minutes");
        yield* TestClock.withLive(Effect.sleep("20 millis"));
        assert.equal(yield* scenario.interruptCount, 0);
        yield* TestClock.adjust("1 minute");
        yield* TestClock.withLive(Deferred.await(interrupted).pipe(Effect.timeout("5 seconds")));
        yield* scenario.endInterrupted(yield* DateTime.now);
        const terminal = (yield* scenario.finish).find((event) => event.type === "turn.terminal");
        assert.deepInclude(terminal?.type === "turn.terminal" ? terminal : {}, {
          status: "failed",
          failure: {
            ...failure,
            message:
              "exceeded retry limit, last status: 429 Too Many Requests. The provider retried for 10 minutes without recovering; the retry limit is 10 minutes, so the turn was stopped.",
            retryable: false,
          },
        });
      });

      yield* effect.pipe(
        Effect.scoped,
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60 * 60_000,
            interruptTurn: () => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a user Stop interrupted when the retry budget passes",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const scenario = yield* openRetryBudgetScenario(state, "retry-budget-user-stop");
        yield* scenario.offer({
          type: "turn_item.updated",
          driver: CODEX_DRIVER,
          turnItem: scenario.retryItem({
            status: "running",
            attempt: 1,
            failure: transportRetryFailure,
            updatedAt: scenario.now,
          }),
        });
        yield* TestClock.adjust("9 minutes");
        // The provider has not confirmed the user's Stop when the budget passes.
        yield* scenario.runtime.interruptTurn({
          providerThread: scenario.providerThread,
          providerTurnId: scenario.providerTurnId,
        });
        yield* TestClock.adjust("1 minute");
        yield* TestClock.withLive(Effect.sleep("20 millis"));
        assert.equal(yield* scenario.interruptCount, 1);
        yield* scenario.endInterrupted(yield* DateTime.now);
        const terminal = (yield* scenario.finish).find((event) => event.type === "turn.terminal");
        assert.equal(terminal?.type === "turn.terminal" ? terminal.status : null, "interrupted");
      });

      yield* effect.pipe(
        Effect.scoped,
        Effect.provide(layerTest({ state, idleTimeoutMs: 60 * 60_000 })),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 issues MCP credentials before opening and revokes them on close",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-mcp");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.threadId, threadId);
        assert.equal(captured?.providerInstanceId, modelSelection.instanceId);
        assert.equal(captured?.endpoint, "http://127.0.0.1:43123/mcp");
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(token);
        const resolved = yield* registry.resolve(token!);
        assert.equal(resolved?.thread.threadId, threadId);
        assert.deepEqual(
          resolved?.capabilities,
          new Set(["preview", "orchestration", "worktree", "pull-requests", "issues"]),
        );

        yield* manager.close(providerSessionId);
        assert.isUndefined(yield* mcpSessions.read(threadId));
        assert.isUndefined(yield* registry.resolve(token!));
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
          }),
        ),
      );
    }),
);

it.effect.each([
  { relationshipToParent: null, subagent: false },
  { relationshipToParent: "subagent", subagent: true },
] as const)(
  "ProviderSessionManagerV2 marks MCP credentials of delegated children ($relationshipToParent)",
  ({ relationshipToParent, subagent }) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-mcp-lineage");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
        const parentThreadId = ThreadId.make("thread-provider-session-manager-mcp-parent");
        yield* eventSink.write({
          events: [
            {
              ...created,
              payload: {
                ...created.payload,
                lineage:
                  relationshipToParent === null
                    ? created.payload.lineage
                    : { parentThreadId, relationshipToParent, rootThreadId: parentThreadId },
              },
            },
          ],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

        const token = (yield* Ref.get(mcpConfigs))[0]?.authorizationHeader.replace(
          /^Bearer\s+/,
          "",
        );
        assert.isDefined(token);
        assert.equal((yield* registry.resolve(token!))?.thread.subagent, subagent);
        yield* manager.close(providerSessionId);
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000, mcpConfigs })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 withholds the preview capability when agent browser access is off",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-no-browser");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.browserToolsAvailable, false);
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        const resolved = yield* registry.resolve(token!);
        assert.deepEqual(
          resolved?.capabilities,
          new Set(["orchestration", "worktree", "pull-requests", "issues"]),
        );

        yield* manager.close(providerSessionId);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
            serverSettingsLayer: ServerSettings.layerTest({
              enableAgentBrowserAccess: false,
            }).pipe(Layer.orDie),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 honors a project browser-access opt-out", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: false,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, false);
  }),
);

it.effect("ProviderSessionManagerV2 fails browser access closed for a missing project", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: true,
      projectExists: false,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, false);
  }),
);

it.effect(
  "ProviderSessionManagerV2 refreshes a reused session's tools so a change applies on the next turn",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const docs = {
        enabled: true,
        transport: { type: "stdio" as const, command: "docs-mcp", args: [], env: [] },
      };
      const settingsRef = yield* Ref.make<ServerSettingsType>({
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: { docs },
      });
      const layerSettings = Layer.effect(
        ServerSettings.ServerSettingsService,
        Effect.gen(function* () {
          const service = yield* ServerSettings.ServerSettingsService;
          return ServerSettings.ServerSettingsService.of({
            ...service,
            getSettings: Ref.get(settingsRef),
          });
        }),
      ).pipe(Layer.provide(ServerSettings.layerTest()));

      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-tools-refresh");
        const firstId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId: firstId,
          modelSelection,
          runtimePolicy,
        });
        const first = (yield* Ref.get(mcpConfigs))[0];
        assert.deepEqual(
          first?.tools?.servers.map((server) => server.name),
          ["docs"],
        );

        const secondId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* Ref.set(settingsRef, {
          ...DEFAULT_SERVER_SETTINGS,
          mcpServers: { docs: { ...docs, enabled: false } },
        });
        yield* manager.open({
          threadId,
          providerSessionId: secondId,
          modelSelection,
          runtimePolicy,
        });

        const second = (yield* Ref.get(mcpConfigs))[1];
        assert.deepEqual(second?.tools?.servers, []);
        assert.notEqual(second?.tools?.fingerprint, first?.tools?.fingerprint);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
            serverSettingsLayer: layerSettings,
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 reopens an idle session whose tools or sign-ins changed", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const secrets = makeMemorySecretStore();
    const docs = {
      enabled: true,
      transport: { type: "stdio" as const, command: "docs-mcp", args: [], env: [] },
    };
    const remote = {
      enabled: true,
      transport: {
        type: "http" as const,
        url: "https://mcp.example.test/mcp",
        headers: [],
        oauth: true,
      },
    };
    const settingsRef = yield* Ref.make<ServerSettingsType>({
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: { docs, remote },
    });
    const layerSettings = Layer.effect(
      ServerSettings.ServerSettingsService,
      Effect.gen(function* () {
        const service = yield* ServerSettings.ServerSettingsService;
        return ServerSettings.ServerSettingsService.of({
          ...service,
          getSettings: Ref.get(settingsRef),
        });
      }),
    ).pipe(Layer.provide(ServerSettings.layerTest()));

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-tools-reopen");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      yield* open;
      yield* open;
      assert.equal((yield* Ref.get(state)).openCount, 1);

      yield* McpOAuthStorage.writeAccess(secrets.service, "environment", "remote", {
        token: "signed-in-token",
        expiresAtMs: null,
        tokenType: "Bearer",
        resource: remote.transport.url,
      });
      yield* open;
      assert.equal((yield* Ref.get(state)).openCount, 2);

      // Signing in again over a token the server rejected keeps a token stored, so the
      // sign-in time is what tells the two apart.
      yield* McpOAuthStorage.writeAccess(secrets.service, "environment", "remote", {
        token: "second-token",
        expiresAtMs: null,
        tokenType: "Bearer",
        resource: remote.transport.url,
        signedInAtMs: 1_000,
      });
      yield* open;
      assert.equal((yield* Ref.get(state)).openCount, 3);

      yield* Ref.set(settingsRef, {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: { docs: { ...docs, enabled: false }, remote },
      });
      yield* open;
      assert.equal((yield* Ref.get(state)).openCount, 4);
      const reopened = (yield* Ref.get(mcpConfigs)).at(-1);
      assert.deepEqual(
        reopened?.tools?.servers.map((server) => server.name),
        ["remote"],
      );

      yield* open;
      assert.equal((yield* Ref.get(state)).openCount, 4);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          mcpConfigs,
          serverSettingsLayer: layerSettings,
        }),
      ),
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets.service),
    );
  }).pipe(Effect.provideService(HostProcess.Environment, {})),
);

it.effect(
  "ProviderSessionManagerV2 keeps a session with background work on the tools it started with",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const docs = {
        enabled: true,
        transport: { type: "stdio" as const, command: "docs-mcp", args: [], env: [] },
      };
      const settingsRef = yield* Ref.make<ServerSettingsType>({
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: { docs },
      });
      const layerSettings = Layer.effect(
        ServerSettings.ServerSettingsService,
        Effect.gen(function* () {
          const service = yield* ServerSettings.ServerSettingsService;
          return ServerSettings.ServerSettingsService.of({
            ...service,
            getSettings: Ref.get(settingsRef),
          });
        }),
      ).pipe(Layer.provide(ServerSettings.layerTest()));

      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-tools-pinned");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        yield* open;
        yield* Ref.set(settingsRef, {
          ...DEFAULT_SERVER_SETTINGS,
          mcpServers: { docs: { ...docs, enabled: false } },
        });
        yield* open;
        assert.equal((yield* Ref.get(state)).openCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            serverSettingsLayer: layerSettings,
            hasPendingBackgroundWork: Effect.succeed(true),
          }),
        ),
      );
    }).pipe(Effect.provideService(HostProcess.Environment, {})),
);

it.effect(
  "ProviderSessionManagerV2 gives a read-only thread no servers and still applies disabled skills",
  () =>
    Effect.gen(function* () {
      const captured = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: true,
        projectOverride: true,
        readOnly: true,
        mcpServers: {
          docs: {
            enabled: true,
            transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
          },
        },
        disabledSkills: ["grill-me"],
      });
      assert.isDefined(captured);
      assert.deepEqual(captured?.tools?.servers, []);
      assert.deepEqual(captured?.tools?.disabledSkills, ["grill-me"]);
    }).pipe(Effect.provideService(HostProcess.Environment, {})),
);

it.effect("ProviderSessionManagerV2 gives a side thread no user MCP servers", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: true,
      side: {
        kind: "aside",
        sourceThreadId: ThreadId.make("thread-source"),
        sourceRunId: RunId.make("run-source"),
      },
      mcpServers: {
        docs: {
          enabled: true,
          transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
        },
      },
    });
    assert.isUndefined(captured);
  }),
);

it.effect(
  "ProviderSessionManagerV2 fills MCP servers' environment variables and leaves out one that isn't set",
  () =>
    Effect.gen(function* () {
      const captured = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: true,
        projectOverride: true,
        mcpServers: {
          linear: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.linear.app/${LINEAR_PATH:-mcp}",
              headers: [
                { name: "Authorization", value: "Bearer ${LINEAR_TOKEN}", sensitive: false },
              ],
            },
          },
          tracker: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "tracker-mcp",
              args: [],
              env: [{ name: "TOKEN", value: "${env:TRACKER_TOKEN}", sensitive: false }],
            },
          },
        },
      }).pipe(
        Effect.provideService(HostProcess.Environment, { LINEAR_TOKEN: "lin-123" }),
        // No login shell to read on Windows, so only the environment counts.
        Effect.provideService(HostProcess.Platform, "win32"),
      );
      assert.deepEqual(captured?.tools?.servers, [
        {
          name: "linear",
          transport: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            headers: [{ name: "Authorization", value: "Bearer lin-123", sensitive: false }],
          },
        },
      ]);
    }),
);

it.effect("ProviderSessionManagerV2 revokes MCP credentials when release persistence fails", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-mcp-release-failure");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      const captured = (yield* Ref.get(mcpConfigs))[0];
      const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      assert.isDefined(yield* registry.resolve(token!));

      const closeError = yield* manager.close(providerSessionId).pipe(Effect.flip);
      assert.equal(closeError._tag, "ProviderSessionCloseError");
      assert.isUndefined(yield* mcpSessions.read(threadId));
      assert.isUndefined(yield* registry.resolve(token!));
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          failReleaseEventWrites: true,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a thread attached when an earlier attach of it is interrupted",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const armed = yield* Ref.make(false);
      const paused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const owner = ThreadId.make("thread-provider-session-manager-attach-race-owner");
        const threadId = ThreadId.make("thread-provider-session-manager-attach-race");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: owner,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const resume = runtime.resumeThread({
          threadId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: "native-attach-race",
          }),
        });

        yield* Ref.set(armed, true);
        const first = yield* resume.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(paused);
        const second = yield* resume.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Fiber.interrupt(first);
        yield* Fiber.join(second);

        const config = yield* mcpSessions.read(threadId);
        assert.isDefined(config);
        const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.equal((yield* registry.resolve(token))?.thread.threadId, threadId);
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, pauseAttachWrite: { armed, paused } }),
        ),
      );
    }),
);

// regression: #15571 an interrupted session start did not clean up
it.effect(
  "ProviderSessionManagerV2 keeps a replacement session's attachment when a stale attach is interrupted",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const armed = yield* Ref.make(false);
      const paused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const eventStore = yield* EventStore.EventStoreV2;
        const now = yield* DateTime.now;
        const owner = ThreadId.make("thread-provider-session-manager-stale-attach-owner");
        const threadId = ThreadId.make("thread-provider-session-manager-stale-attach");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: owner,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        yield* Ref.set(armed, true);
        const stale = yield* runtime
          .resumeThread({
            threadId,
            providerThread: makeProviderThread({
              idAllocator,
              threadId,
              providerSessionId,
              now,
              nativeThreadId: "native-stale-attach",
            }),
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(paused);

        yield* manager.release({ providerSessionId, reason: "runtime_error" });
        const replacement = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const config = yield* mcpSessions.read(threadId);
        assert.isDefined(config);

        yield* Fiber.interrupt(stale);

        assert.equal(
          (yield* mcpSessions.read(threadId))?.providerSessionId,
          config!.providerSessionId,
        );
        const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.equal((yield* registry.resolve(token))?.thread.threadId, threadId);
        const attachedEvents = eventStore
          .read({ threadId, eventType: "provider-session.attached" })
          .pipe(
            Stream.runCollect,
            Effect.map((events) => events.length),
          );
        const attachedBefore = yield* attachedEvents;
        yield* replacement.resumeThread({
          threadId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: "native-stale-attach",
          }),
        });
        assert.equal(yield* attachedEvents, attachedBefore);
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, pauseAttachWrite: { armed, paused } }),
        ),
      );
    }),
);

// regression: #15571 an interrupted session start did not clean up
it.effect(
  "ProviderSessionManagerV2 revokes a reused credential after a resume stopped while checking it",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const armed = yield* Ref.make(false);
      const paused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const owner = ThreadId.make("thread-provider-session-manager-resolve-stop-owner");
        const threadId = ThreadId.make("thread-provider-session-manager-resolve-stop");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: owner,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const resume = runtime.resumeThread({
          threadId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: "native-resolve-stop",
          }),
        });
        yield* resume;
        yield* manager.detach({ providerSessionId, threadId });
        const config = yield* mcpSessions.read(threadId);
        assert.isDefined(config);
        const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");

        yield* Ref.set(armed, true);
        const stopped = yield* resume.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(paused);
        yield* Fiber.interrupt(stopped);

        yield* manager.release({ providerSessionId, reason: "manual_shutdown" });
        assert.isUndefined(yield* registry.resolve(token));
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, pauseResolve: { armed, paused } }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 duplicate detach preserves replacement MCP credentials", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-replacement-mcp");
      const oldSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const replacementSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId: oldSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.detach({ providerSessionId: oldSessionId, threadId });
      yield* manager.open({
        threadId,
        providerSessionId: replacementSessionId,
        modelSelection,
        runtimePolicy,
      });

      const replacement = (yield* Ref.get(mcpConfigs)).at(-1);
      assert.isDefined(replacement);
      const replacementToken = replacement?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(replacementToken);
      assert.equal(
        (yield* mcpSessions.read(threadId))?.providerSessionId,
        replacement?.providerSessionId,
      );

      yield* manager.detach({ providerSessionId: oldSessionId, threadId });

      assert.equal(
        (yield* mcpSessions.read(threadId))?.providerSessionId,
        replacement?.providerSessionId,
      );
      assert.equal((yield* registry.resolve(replacementToken!))?.thread.threadId, threadId);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          capabilities: ExclusiveCapabilities,
          mcpConfigs,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a thread's MCP credential stable across detach and re-attach on a shared session",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-stable-mcp");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const original = (yield* Ref.get(mcpConfigs)).at(-1);
        assert.isDefined(original);
        const originalToken = original?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(originalToken);

        yield* manager.detach({ providerSessionId, threadId, detail: "Workspace changed." });
        assert.equal(
          (yield* registry.resolve(originalToken!))?.thread.threadId,
          threadId,
          "detach must not revoke the credential the live provider process still holds",
        );

        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        assert.equal(
          (yield* mcpSessions.read(threadId))?.providerSessionId,
          original?.providerSessionId,
          "re-attach must reuse the existing credential, not rotate it",
        );
        assert.equal((yield* registry.resolve(originalToken!))?.thread.threadId, threadId);

        yield* manager.close(providerSessionId);
        assert.isUndefined(yield* registry.resolve(originalToken!));
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 protects a reused credential from a predecessor release during open",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const duringOpen = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-open-race");
        const s1 = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const s2 = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({ threadId, providerSessionId: s1, modelSelection, runtimePolicy });
        const original = (yield* Ref.get(mcpConfigs)).at(-1);
        const originalToken = original?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(originalToken);
        yield* manager.detach({ providerSessionId: s1, threadId });

        // ACP and OpenCode consume credentials during openSession; predecessor release must not revoke them before entry publication.
        yield* Ref.set(duringOpen, manager.close(s1).pipe(Effect.orDie));
        yield* manager.open({ threadId, providerSessionId: s2, modelSelection, runtimePolicy });

        const slot = yield* mcpSessions.read(threadId);
        assert.equal(
          slot?.providerSessionId,
          original?.providerSessionId,
          "the credential the adapter was configured with must remain current",
        );
        assert.equal(
          (yield* registry.resolve(originalToken!))?.thread.threadId,
          threadId,
          "the predecessor release must not revoke a credential reserved by an in-flight open",
        );
        yield* manager.close(s2);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
            beforeOpen: (input) =>
              input.providerSessionId === undefined
                ? Effect.void
                : Ref.get(duringOpen).pipe(
                    Effect.flatten,
                    Effect.tap(() => Ref.set(duringOpen, Effect.void)),
                  ),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 terminal detach revokes the thread's MCP credential", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-terminal-detach");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(yield* registry.resolve(token!));

      yield* manager.detach({
        providerSessionId,
        threadId,
        detail: "Thread deleted.",
        revokeMcpCredential: true,
      });
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId));
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000, mcpConfigs })));
  }),
);

it.effect(
  "ProviderSessionManagerV2 stops serving prompt suggestions once a thread is deleted",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-suggestion");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
        yield* eventSink.write({ events: [created] });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
        const suggest = (text: string) =>
          Queue.offer(queue!, {
            type: "prompt_suggestion.updated",
            driver: CODEX_DRIVER,
            threadId,
            runId,
            text,
          });
        const received = yield* Queue.unbounded<OrchestrationV2PromptSuggestion>();
        yield* manager.subscribePromptSuggestion(threadId).pipe(
          Stream.runForEach((suggestion) => Queue.offer(received, suggestion)),
          Effect.forkScoped,
        );
        assert.isNull(yield* Queue.take(received));

        yield* suggest("add tests");
        assert.deepEqual(yield* Queue.take(received), { runId, text: "add tests" });

        yield* eventSink.write({
          events: [
            {
              ...created,
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.deleted",
              payload: { ...created.payload, deletedAt: now },
            },
          ],
        });
        // A late Codex sample can land after deletion; the open subscription must drop it.
        yield* suggest("ship it");
        assert.isNull(yield* Queue.take(received));
      });

      yield* effect.pipe(Effect.scoped, Effect.provide(layerTest({ state, idleTimeoutMs: 1_000 })));
    }),
);

const openSessionWithBackgroundCommand = (fixtureName: string) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const now = yield* DateTime.now;
    const threadId = yield* idAllocator.allocate.thread({
      fixtureName,
      projectId: yield* idAllocator.allocate.project({ fixtureName }),
    });
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: modelSelection.instanceId,
      threadId,
    });
    const otherProviderSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: modelSelection.instanceId,
      threadId,
    });
    const pendingBackgroundTasks = [
      { taskId: "dev-server", kind: "command", description: "python3 -m http.server" },
    ] as const;
    const providerThreads = [
      {
        ...makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
        pendingBackgroundTasks,
      },
      {
        ...makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId: otherProviderSessionId,
          now,
          nativeThreadId: "native-thread-other-session",
        }),
        pendingBackgroundTasks,
      },
    ];
    const writeProviderThread = (payload: OrchestrationV2ProviderThread) =>
      Effect.gen(function* () {
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "provider-thread.updated",
              threadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload,
            },
          ],
        });
      });
    yield* eventSink.write({
      events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
    });
    yield* Effect.forEach(providerThreads, writeProviderThread);
    yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
    const rosters = Effect.gen(function* () {
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const projection = yield* projectionStore.getThreadProjection(threadId);
      return providerThreads.map((seeded) =>
        (
          projection.providerThreads.find((thread) => thread.id === seeded.id)
            ?.pendingBackgroundTasks ?? []
        ).map((task) => task.taskId),
      );
    });
    return { threadId, providerSessionId, providerThreads, writeProviderThread, rosters };
  });

it.effect(
  "ProviderSessionManagerV2 clears the background roster of a session a detach releases",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const { threadId, providerSessionId, rosters } = yield* openSessionWithBackgroundCommand(
          "provider-session-manager-detach-roster",
        );
        assert.deepStrictEqual(yield* rosters, [["dev-server"], ["dev-server"]]);

        yield* manager.detach({ providerSessionId, threadId, detail: "Thread settled." });

        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.deepStrictEqual(yield* rosters, [[], ["dev-server"]]);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, capabilities: ExclusiveCapabilities }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 keeps the roster of a runtime whose tasks can outlive it", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const { providerSessionId, rosters } = yield* openSessionWithBackgroundCommand(
        "provider-session-manager-outliving-roster",
      );

      yield* manager.close(providerSessionId);

      assert.deepStrictEqual(yield* rosters, [["dev-server"], ["dev-server"]]);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({ state, idleTimeoutMs: 60_000, backgroundTasksEndWithProcess: false }),
      ),
    );
  }),
);

// regression: #19355 settled and idle-released threads stayed Waiting
it.effect("ProviderSessionManagerV2 keeps a provider update that lands while release clears", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const beforeUnchangedWrite = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const effect = Effect.gen(function* () {
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const { providerSessionId, providerThreads, writeProviderThread, rosters } =
        yield* openSessionWithBackgroundCommand("provider-session-manager-raced-roster");
      const seeded = providerThreads[0]!;
      yield* Ref.set(
        beforeUnchangedWrite,
        writeProviderThread({
          ...seeded,
          pendingBackgroundTasks: [
            ...seeded.pendingBackgroundTasks,
            { taskId: "replacement-task", kind: "command" },
          ],
        }).pipe(Effect.orDie),
      );

      yield* manager.close(providerSessionId);

      assert.deepStrictEqual(yield* rosters, [["replacement-task"], ["dev-server"]]);
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, beforeUnchangedWrite })),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 does not idle-release a session that turns busy during the pending-work check",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const firstCheck = yield* Ref.make(true);
      const checkEntered = yield* Deferred.make<void>();
      const checkGate = yield* Deferred.make<void>();
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-busy-during-check",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-busy-during-check",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "native-turn-busy-during-check",
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.events.pipe(Stream.runDrain, Effect.forkScoped);
        const appThread = (yield* projectionStore.getThreadProjection(threadId)).thread;

        yield* TestClock.adjust("1 second");
        yield* Deferred.await(checkEntered);

        const turnFiber = yield* runtime
          .startTurn({
            appThread,
            threadId,
            runId,
            runOrdinal: 1,
            providerTurnOrdinal: 1,
            attemptId,
            rootNodeId,
            providerThread,
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
              text: "hello",
              attachments: [],
            },
            modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.forkDetach);
        for (let i = 0; i < 10; i += 1) {
          yield* Effect.yieldNow;
        }
        yield* Deferred.succeed(checkGate, undefined);
        yield* Fiber.join(turnFiber);
        yield* Effect.yieldNow;

        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThread.id,
          providerTurnId,
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            hasPendingBackgroundWork: Effect.uninterruptible(
              Effect.gen(function* () {
                if (yield* Ref.getAndSet(firstCheck, false)) {
                  yield* Deferred.succeed(checkEntered, undefined);
                  yield* Deferred.await(checkGate);
                }
                return false;
              }),
            ),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 releases sessions when provider event streams fail", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-stream-error",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-stream-error",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.events.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
      // The release records the error only after it has closed the session's scope.
      yield* eventSink.stream({ threadId, eventType: "provider-session.updated" }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "provider-session.updated" &&
            stored.event.payload.status === "error",
        ),
        Stream.runHead,
      );

      const liveSession = yield* manager.get(providerSessionId);
      const runtimeState = yield* Ref.get(state);
      const projection = yield* projectionStore.getThreadProjection(threadId);

      assert.isTrue(Option.isNone(liveSession));
      assert.equal(runtimeState.closeCount, 1);
      assert.equal(projection.providerSessions.at(-1)?.status, "error");
      assert.equal(
        projection.providerSessions.at(-1)?.lastError,
        "The provider event stream closed unexpectedly. Retry the turn; if it keeps failing, check the provider and server logs.",
      );
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          failEventStream: true,
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 marks pending runtime requests non-live on release", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-request-expire",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-request-expire",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      yield* eventSink.write({ events: pendingRequest.events });
      const historical = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      yield* eventSink.write({
        events: historical.events.map((event) =>
          event.type === "runtime-request.updated"
            ? { ...event, payload: { ...event.payload, status: "resolved", resolvedAt: now } }
            : event,
        ),
      });
      assert.deepEqual(
        (yield* projectionStore.getThreadRecords(threadId, ["nodes", "turnItems"], {
          nodeIds: [pendingRequest.nodeId],
          turnItemRequestIds: [pendingRequest.requestId],
        })).turnItems.map((item) => item.id),
        [pendingRequest.events.find((event) => event.type === "turn-item.updated")!.payload.id],
      );
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.release({
        providerSessionId,
        reason: "runtime_error",
        detail: "process exited",
      });

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find(
        (request) => request.id === pendingRequest.requestId,
      );
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === historical.requestId)?.status,
        "resolved",
      );
      const requestNode = projection.nodes.find((node) => node.id === request?.nodeId);
      const requestTurnItem = projection.turnItems.find(
        (item) => item.type === "approval_request" && item.requestId === request?.id,
      );

      assert.equal(request?.status, "expired");
      assert.equal(request?.responseCapability.type, "not_resumable");
      assert.equal(requestNode?.status, "failed");
      assert.equal(requestTurnItem?.status, "failed");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);
it.effect("ProviderSessionManagerV2 retries release records that failed to persist", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("session"),
      failures: yield* Queue.unbounded<void>(),
    };
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-release-retry");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      yield* eventSink.write({ events: pendingRequest.events });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      assert.isTrue(Exit.isFailure(yield* Effect.exit(manager.close(providerSessionId))));
      yield* Queue.take(flaky.failures);
      const afterClose = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(afterClose.runtimeRequests.at(-1)?.responseCapability.type, "not_resumable");
      assert.equal(afterClose.providerSessions.at(-1)?.status, "ready");

      yield* TestClock.adjust("1 second");
      yield* Queue.take(flaky.failures);
      yield* Ref.set(flaky.failing, "none");
      const stopped = yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* eventSink.latestSequence({ threadId }),
          eventType: "provider-session.updated",
        })
        .pipe(Stream.runHead, Effect.forkScoped);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(stopped);

      const afterRetry = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(afterRetry.providerSessions.at(-1)?.status, "stopped");
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

// regression: #15048 runs got stuck after a failed session release
it.effect("ProviderSessionManagerV2 release retries leave a replacement session alone", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
      failures: yield* Queue.unbounded<void>(),
    };
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread-provider-session-manager-release-replacement");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const writePendingRequest = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const request = yield* makePendingRuntimeRequestEvents({
          idAllocator,
          threadId,
          providerSessionId,
          providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
          now,
        });
        yield* eventSink.write({ events: request.events });
        return request.requestId;
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
        ],
      });
      const oldRequestId = yield* writePendingRequest;
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      yield* Ref.set(flaky.failing, "session-and-requests");
      assert.isTrue(Exit.isFailure(yield* Effect.exit(manager.close(providerSessionId))));
      yield* Queue.take(flaky.failures);
      yield* Queue.take(flaky.failures);
      yield* Ref.set(flaky.failing, "none");

      yield* TestClock.adjust("500 millis");
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const newRequestId = yield* writePendingRequest;
      const replacementStatus = (yield* projectionStore.getThreadProjection(
        threadId,
      )).providerSessions.at(-1)?.status;
      const settled = yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* eventSink.latestSequence({ threadId }),
          eventType: "runtime-request.updated",
        })
        .pipe(Stream.runHead, Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(settled);

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = (id: typeof oldRequestId) =>
        projection.runtimeRequests.find((candidate) => candidate.id === id);
      assert.equal(request(oldRequestId)?.responseCapability.type, "not_resumable");
      assert.equal(request(newRequestId)?.responseCapability.type, "live");
      assert.equal(projection.providerSessions.at(-1)?.status, replacementStatus);
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

// regression: #15048 runs got stuck after a failed session release
it.effect("ProviderSessionManagerV2 keeps each failed release's cleanup", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
      failures: yield* Queue.unbounded<void>(),
    };
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-release-each-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-release-each-b");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      const secondThreadRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId: secondThreadId,
        providerSessionId,
        providerThread: makeProviderThread({
          idAllocator,
          threadId: secondThreadId,
          providerSessionId,
          now,
        }),
        now,
      });
      yield* eventSink.write({ events: secondThreadRequest.events });
      const failRelease = (failedWrites: number) =>
        Effect.gen(function* () {
          yield* Ref.set(flaky.failing, "session-and-requests");
          assert.isTrue(Exit.isFailure(yield* Effect.exit(manager.close(providerSessionId))));
          yield* Effect.repeat(Queue.take(flaky.failures), { times: failedWrites - 1 });
          yield* Ref.set(flaky.failing, "none");
        });

      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.open({
        threadId: secondThreadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* failRelease(2);
      yield* TestClock.adjust("500 millis");
      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* failRelease(1);

      const settled = yield* eventSink
        .stream({
          threadId: secondThreadId,
          afterSequence: yield* eventSink.latestSequence({ threadId: secondThreadId }),
          eventType: "runtime-request.updated",
        })
        .pipe(Stream.runHead, Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(settled);

      const projection = yield* projectionStore.getThreadProjection(secondThreadId);
      assert.equal(projection.runtimeRequests.at(-1)?.responseCapability.type, "not_resumable");
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

it.effect("ProviderSessionManagerV2 settles a request the event pump persists during release", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
      failures: yield* Queue.unbounded<void>(),
      pauseRequestWrites: {
        paused: yield* Deferred.make<void>(),
        resume: yield* Deferred.make<void>(),
      },
    };
    const pause = flaky.pauseRequestWrites!;
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-release-pump");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const createdAt = DateTime.add(now, { seconds: 1 });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread: makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now: createdAt,
        }),
        now: createdAt,
      });
      const adapterEvents = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterEvents);
      yield* Queue.offerAll(adapterEvents!, pendingRequest.providerEvents);
      yield* Deferred.await(pause.paused);
      const closed = yield* manager
        .close(providerSessionId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(pause.resume, undefined);
      yield* Fiber.join(closed);

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find(
        (candidate) => candidate.id === pendingRequest.requestId,
      );
      assert.equal(request?.responseCapability.type, "not_resumable");
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

it.effect.each(["manual_shutdown", "server_shutdown"] as const)(
  "ProviderSessionManagerV2 preserves questions only for server shutdown (%s)",
  (reason) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-request-expire",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-request-expire",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const pendingRequest = yield* makePendingRuntimeRequestEvents({
          idAllocator,
          threadId,
          providerSessionId,
          providerThread,
          now,
        });
        yield* eventSink.write({
          events: pendingRequest.events.map((event) =>
            event.type === "turn-item.updated"
              ? {
                  ...event,
                  payload: {
                    ...event.payload,
                    type: "user_input_request",
                    questions: [
                      { id: "color", header: "Color", question: "Which color?", options: [] },
                    ],
                  },
                }
              : event.type === "runtime-request.updated"
                ? { ...event, payload: { ...event.payload, kind: "user_input" } }
                : event,
          ),
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.release({
          providerSessionId,
          reason,
        });

        const projection = yield* projectionStore.getThreadProjection(threadId);
        const request = projection.runtimeRequests.at(-1);
        const requestNode = projection.nodes.find((node) => node.id === request?.nodeId);
        const requestTurnItem = projection.turnItems.find(
          (item) => item.type === "user_input_request" && item.requestId === request?.id,
        );

        const preserved = reason === "server_shutdown";
        assert.equal(request?.status, preserved ? "pending" : "cancelled");
        assert.equal(request?.responseCapability.type, preserved ? "live" : "not_resumable");
        assert.equal(requestNode?.status, preserved ? "waiting" : "cancelled");
        assert.equal(requestTurnItem?.status, preserved ? "waiting" : "cancelled");
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect("ProviderSessionManagerV2 persists session-scoped runtime requests without a run", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-session-request",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-session-request",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      const afterSequence = yield* eventSink.latestSequence({ threadId });
      const persistedFiber = yield* eventSink.stream({ threadId, afterSequence }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "runtime-request.updated" ||
            stored.event.type === "node.updated" ||
            stored.event.type === "turn-item.updated",
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const adapterEvents = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterEvents);
      yield* Queue.offerAll(adapterEvents!, pendingRequest.providerEvents);
      const persisted = Array.from(yield* Fiber.join(persistedFiber));

      assert.sameMembers(
        persisted.map((stored) => stored.event.type),
        ["runtime-request.updated", "node.updated", "turn-item.updated"],
      );
      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find(
        (candidate) => candidate.id === pendingRequest.requestId,
      );
      const node = projection.nodes.find((candidate) => candidate.id === pendingRequest.nodeId);
      const turnItem = projection.turnItems.find(
        (candidate) =>
          candidate.type === "approval_request" && candidate.requestId === pendingRequest.requestId,
      );
      assert.equal(request?.status, "pending");
      assert.equal(request?.providerTurnId, null);
      assert.equal(node?.runId, null);
      assert.equal(node?.status, "waiting");
      assert.equal(turnItem?.runId, null);
      assert.equal(turnItem?.status, "waiting");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);

it.effect(
  "ProviderSessionManagerV2 opens one shared runtime, broadcasts events, and detaches threads independently",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-shared-runtime",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-shared-runtime-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-shared-runtime-b",
          projectId,
        });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });

        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });
        const firstProviderThread = makeProviderThread({
          idAllocator,
          threadId: firstThreadId,
          providerSessionId,
          now,
        });
        const secondProviderThread = makeProviderThread({
          idAllocator,
          threadId: secondThreadId,
          providerSessionId,
          now,
        });
        const firstRunId = idAllocator.derive.run({ threadId: firstThreadId, ordinal: 1 });
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId: firstThreadId }),
              type: "provider-thread.updated",
              threadId: firstThreadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: firstProviderThread,
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: firstThreadId }),
              type: "provider-turn.updated",
              threadId: firstThreadId,
              runId: firstRunId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: {
                id: idAllocator.derive.providerTurn({
                  driver: CODEX_DRIVER,
                  nativeTurnId: "native-turn-shared-runtime-a",
                }),
                providerThreadId: firstProviderThread.id,
                nodeId: idAllocator.derive.rootNode({ runId: firstRunId }),
                runAttemptId: null,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
          ],
        });
        const firstRuntime = yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const secondRuntime = yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        assert.strictEqual(firstRuntime, secondRuntime);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        const resumeSecondThread = secondRuntime.resumeThread({
          providerThread: secondProviderThread,
          threadId: secondThreadId,
          modelSelection,
          runtimePolicy,
        });
        yield* resumeSecondThread;
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 1);
        yield* secondRuntime.resumeThread({
          providerThread: secondProviderThread,
          threadId: secondThreadId,
          modelSelection: { ...modelSelection, model: "gpt-5.4-mini" },
          runtimePolicy,
        });
        assert.equal((yield* Ref.get(state)).resumeCount, 2);
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 3);
        const subscribe = firstRuntime.subscribeEvents;
        assert.isDefined(subscribe);
        if (subscribe === undefined) return;
        const firstSubscription = yield* subscribe;
        const secondSubscription = yield* subscribe;
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: firstRuntime.providerSession,
        });
        const received = yield* Effect.all([
          firstSubscription.events.pipe(Stream.runHead),
          secondSubscription.events.pipe(Stream.runHead),
        ]);
        assert.isTrue(received.every(Option.isSome));
        assert.isTrue(
          received.every(
            (event) => Option.isSome(event) && event.value.type === "provider_session.updated",
          ),
        );

        yield* manager.detach({ providerSessionId, threadId: secondThreadId });
        yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 4);

        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, []);

        yield* manager.detach({ providerSessionId, threadId: firstThreadId });
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.equal((yield* Ref.get(state)).interruptCount, 1);
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-thread"]);

        yield* manager.detach({ providerSessionId, threadId: secondThreadId });
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 detaching a parent keeps an attached delegated child's thread loaded",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-delegated-child",
        });
        const parentThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-delegated-child-parent",
          projectId,
        });
        const childThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-delegated-child-child",
          projectId,
        });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const parentProviderThread = makeProviderThread({
          idAllocator,
          threadId: parentThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-parent",
        });
        const childProviderThread = makeProviderThread({
          idAllocator,
          threadId: childThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-child",
        });
        const childRunId = idAllocator.derive.run({ threadId: childThreadId, ordinal: 2 });
        const parentRunId = idAllocator.derive.run({ threadId: parentThreadId, ordinal: 1 });
        const subagentId = idAllocator.derive.rootNode({ runId: childRunId });

        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: parentThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: childThreadId, now }),
            {
              id: yield* idAllocator.allocate.event({ threadId: parentThreadId }),
              type: "provider-thread.updated",
              threadId: parentThreadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: parentProviderThread,
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: childThreadId }),
              type: "provider-thread.updated",
              threadId: childThreadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: childProviderThread,
            },
            // The delegated task record already finished; the child was then sent a
            // follow-up and is running a later turn of its own.
            {
              id: yield* idAllocator.allocate.event({ threadId: parentThreadId }),
              type: "subagent.updated",
              threadId: parentThreadId,
              nodeId: subagentId,
              providerInstanceId: modelSelection.instanceId,
              occurredAt: now,
              payload: {
                id: subagentId,
                threadId: parentThreadId,
                runId: null,
                parentNodeId: idAllocator.derive.rootNode({ runId: parentRunId }),
                origin: "app_owned",
                createdBy: "agent",
                driver: CODEX_DRIVER,
                providerInstanceId: modelSelection.instanceId,
                providerThreadId: childProviderThread.id,
                childThreadId,
                nativeTaskRef: null,
                prompt: "Delegated work",
                title: "Delegated child",
                model: modelSelection.model,
                status: "completed",
                result: "first result",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: childThreadId }),
              type: "provider-turn.updated",
              threadId: childThreadId,
              runId: childRunId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: {
                id: idAllocator.derive.providerTurn({
                  driver: CODEX_DRIVER,
                  nativeTurnId: "native-child-turn",
                }),
                providerThreadId: childProviderThread.id,
                nodeId: idAllocator.derive.rootNode({ runId: childRunId }),
                runAttemptId: null,
                nativeTurnRef: null,
                ordinal: 2,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
          ],
        });
        yield* manager.open({
          threadId: parentThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: childThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        yield* manager.detach({ providerSessionId, threadId: parentThreadId });

        const afterParentDetach = yield* Ref.get(state);
        assert.equal(afterParentDetach.interruptCount, 0);
        assert.deepEqual(afterParentDetach.unloadedNativeThreadIds, ["native-parent"]);

        yield* manager.detach({ providerSessionId, threadId: childThreadId });
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, [
          "native-parent",
          "native-child",
        ]);
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 invalidates only errored threads and keeps reusable session errors cached",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const openCachedRuntime = Effect.fnUntraced(function* (
          threadId: ThreadId,
          sharedSessionId?: ProviderSessionId,
        ) {
          const providerSessionId =
            sharedSessionId ??
            (yield* idAllocator.allocate.providerSession({
              providerInstanceId: modelSelection.instanceId,
              threadId,
            }));
          yield* eventSink.write({
            events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
          });
          const runtime = yield* manager.open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          const providerThread = makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: String(threadId),
          });
          const resume = runtime.resumeThread({
            providerThread,
            threadId,
            modelSelection,
            runtimePolicy,
          });
          yield* resume;
          yield* resume;
          return { runtime, providerThread, resume };
        });
        const failed = yield* openCachedRuntime(ThreadId.make("idle-failed-runtime"));
        const healthy = yield* openCachedRuntime(ThreadId.make("idle-healthy-runtime"));
        const sibling = yield* openCachedRuntime(
          ThreadId.make("idle-healthy-sibling"),
          failed.runtime.providerSessionId,
        );
        assert.strictEqual(sibling.runtime, failed.runtime);
        assert.equal((yield* Ref.get(state)).openCount, 2);
        assert.equal((yield* Ref.get(state)).resumeCount, 3);

        const queue = (yield* Ref.get(state)).eventQueues.get(
          String(failed.runtime.providerSessionId),
        );
        assert.isDefined(queue);
        const publish = Effect.fnUntraced(function* (
          event: ProviderAdapter.ProviderAdapterV2Event,
        ) {
          const subscription = yield* failed.runtime.subscribeEvents!;
          yield* Queue.offer(queue!, event);
          // Observing the exact event ensures the manager has handled it before resuming.
          assert.deepEqual(yield* subscription.events.pipe(Stream.runHead), Option.some(event));
        });
        const countRawResumes = Effect.fnUntraced(function* (cached: typeof failed) {
          const before = (yield* Ref.get(state)).resumeCount;
          yield* cached.resume;
          return (yield* Ref.get(state)).resumeCount - before;
        });
        yield* publish({
          type: "provider_thread.updated",
          driver: CODEX_DRIVER,
          providerThread: failed.providerThread,
        });
        yield* publish({
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: {
            ...failed.runtime.providerSession,
            status: "error",
            lastError: "Reusable turn failure",
          },
        });
        const afterSessionError = {
          reusableThread: yield* countRawResumes(failed),
          siblingThread: yield* countRawResumes(sibling),
        };

        yield* publish({
          type: "provider_thread.updated",
          driver: CODEX_DRIVER,
          providerThread: { ...failed.providerThread, status: "error" },
        });
        const afterThreadError = {
          healthyRuntime: yield* countRawResumes(healthy),
          siblingThread: yield* countRawResumes(sibling),
          failedThread: yield* countRawResumes(failed),
          failedThreadAgain: yield* countRawResumes(failed),
        };
        assert.deepEqual(
          { afterSessionError, afterThreadError },
          {
            afterSessionError: { reusableThread: 0, siblingThread: 0 },
            afterThreadError: {
              healthyRuntime: 0,
              siblingThread: 0,
              failedThread: 1,
              failedThreadAgain: 0,
            },
          },
        );
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps an attached native child loaded when its parent detaches",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const { manager, parent, resumeChild } = yield* makeNativeChildFixture();
        yield* resumeChild;
        yield* manager.detach(parent);

        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, []);
        // The child's next turn trusts the manager's loaded cache, so the
        // native thread must still be loaded for that turn to be heard.
        yield* resumeChild;
        assert.equal((yield* Ref.get(state)).resumeCount, 1);
        assert.isTrue(yield* manager.isLive(parent.providerSessionId));
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })), Effect.scoped);
    }),
);

it.effect(
  "ProviderSessionManagerV2 unloads an unattached native child when its parent detaches",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const { manager, parent } = yield* makeNativeChildFixture();
        yield* manager.detach(parent);

        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-child-thread"]);
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })), Effect.scoped);
    }),
);

it.effect(
  "ProviderSessionManagerV2 re-attaching a thread waits for its in-flight unload, then reloads it",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const unloadStarted = yield* Deferred.make<void>();
      const releaseUnload = yield* Deferred.make<void>();
      let resumesBeforeUnload: number | undefined;
      const beforeUnload = Effect.gen(function* () {
        yield* Deferred.succeed(unloadStarted, undefined);
        yield* Deferred.await(releaseUnload);
        resumesBeforeUnload = (yield* Ref.get(state)).resumeCount;
      });
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-unload-race",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-unload-race-a",
          projectId,
        });
        const otherThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-unload-race-b",
          projectId,
        });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: otherThreadId, now }),
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "provider-thread.updated",
              threadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: providerThread,
            },
          ],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: otherThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const resume = runtime.resumeThread({
          providerThread,
          threadId,
          modelSelection,
          runtimePolicy,
        });
        yield* resume;

        const detach = yield* manager
          .detach({ providerSessionId, threadId })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(unloadStarted);
        const reattach = yield* resume.pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseUnload, undefined);
        yield* Fiber.join(detach);
        yield* Fiber.join(reattach);

        assert.equal(resumesBeforeUnload, 1);
        assert.equal((yield* Ref.get(state)).resumeCount, 2);
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-thread"]);
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 1000, beforeUnload })),
        Effect.scoped,
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 rejects a second thread when the provider runtime is exclusive",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-exclusive-runtime",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-exclusive-runtime-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-exclusive-runtime-b",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: firstThreadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });

        yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const error = yield* manager
          .open({
            threadId: secondThreadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.flip);

        assert.equal(error._tag, "ProviderSessionOpenError");
        assert.equal((yield* Ref.get(state)).openCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 1000, capabilities: ExclusiveCapabilities }),
        ),
      );
    }),
);

it.effect.each(["missing", "file"] as const)(
  "rejects a %s workspace before opening a provider session",
  (workspaceState) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const cwd = `${root}/workspace`;
      if (workspaceState === "file") yield* fileSystem.writeFileString(cwd, "not a directory");
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const threadId = ThreadId.make(`thread-${workspaceState}-workspace`);
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now: yield* DateTime.now,
            }),
          ],
        });
        const error = yield* manager
          .open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy: { ...runtimePolicy, cwd },
          })
          .pipe(Effect.flip);
        assert.instanceOf(error, ProviderWorkspaceMissingError);
        assert.include(error.message, cwd);
        assert.include(error.message, "Restore the folder at this path before retrying.");
        assert.equal((yield* Ref.get(state)).openCount, 0);
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions,
          [],
        );
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "rejects a deleted workspace before reusing a live session without changing its state",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const cwd = `${root}/workspace`;
      yield* fileSystem.makeDirectory(cwd);
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const threadId = ThreadId.make("thread-deleted-live-workspace");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now: yield* DateTime.now,
            }),
          ],
        });
        const input = {
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy: { ...runtimePolicy, cwd },
        };
        const runtime = yield* manager.open(input);
        const before = yield* projectionStore.getThreadProjection(threadId);
        yield* fileSystem.remove(cwd, { recursive: true });
        const error = yield* manager.open(input).pipe(Effect.flip);
        assert.instanceOf(error, ProviderWorkspaceMissingError);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.strictEqual(Option.getOrThrow(yield* manager.get(providerSessionId)), runtime);
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions,
          before.providerSessions,
        );
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "ProviderSessionManagerV2 applies project device access independently of browser access",
  () =>
    Effect.gen(function* () {
      const enabled = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: false,
        projectOverride: false,
        deviceOverride: true,
      });
      assert.isTrue(enabled?.capabilities?.has("device"));
      assert.isFalse(enabled?.browserToolsAvailable);
      const denied = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: false,
        projectOverride: false,
        deviceOverride: true,
        projectExists: false,
      });
      assert.isFalse(denied?.capabilities?.has("device"));
    }),
);

// Device instructions reach delegated children only because their own sessions hold `device`.
it.effect("ProviderSessionManagerV2 gives a delegated child its project's device access", () =>
  Effect.gen(function* () {
    const child = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: false,
      projectOverride: false,
      deviceOverride: true,
      delegatedBy: ThreadId.make("thread-provider-session-manager-parent"),
    });
    assert.isTrue(child?.capabilities?.has("device"));
  }),
);
