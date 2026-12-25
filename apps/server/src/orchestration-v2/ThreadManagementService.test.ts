import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ProviderThread,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderSessionId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@houston-app/contracts";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { AgentScope } from "@houston-app/shared/AgentScope";

import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { RUN_OUTPUT_MAX_REJECTIONS } from "../houston/runOutput.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@houston-app/provider-testing/replayWorkspace";

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    // A client cannot claim a linked environment's origin, or a parent there.
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
});

const layerReceiptsTest = CommandReceiptStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
);

const layerDispatchChokepointTest =
  (settingsLayer: ReturnType<typeof ServerSettings.layerTest>) => (dispatched: Array<string>) =>
    ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: ThreadId.make("thread:thread-management:chokepoint"),
                projectId: ProjectId.make("project:thread-management:chokepoint"),
                deletedAt: null,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex_work"),
                  model: "test",
                },
              },
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(settingsLayer),
      Layer.provideMerge(layerReceiptsTest),
    );

it.effect(
  "the dispatch chokepoint refuses a continuation message.dispatch on a project-disabled instance before reaching the orchestrator",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-disabled");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId,
          threadId,
          messageId: MessageId.make("message:thread-management:chokepoint-disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );

      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect(
  "the dispatch chokepoint checks a delegated task's provider against the project it runs in",
  () => {
    const otherProjectId = ProjectId.make("project:thread-management:other");
    const instanceId = ProviderInstanceId.make("codex_work");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [otherProjectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const error = yield* Effect.flip(
        threads.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("command:thread-management:delegate-other"),
          parentThreadId: ThreadId.make("thread:thread-management:chokepoint"),
          parentRunId: RunId.make("run:thread-management:chokepoint"),
          parentNodeId: NodeId.make("node:thread-management:chokepoint"),
          task: "Review the other repository.",
          projectId: otherProjectId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        }),
      );

      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId: otherProjectId, instanceId });
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect(
  "a replay of an already-accepted command id dispatches despite the instance now being disabled",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-replay");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      yield* receipts.insertIfAbsent({
        commandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId: MessageId.make("message:thread-management:chokepoint-replay"),
        text: "Background task completed.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });

      expect(dispatched).toEqual(["message.dispatch"]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("waitForThread follows a restart continuation instead of the cut run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-restart");
    const threadId = ThreadId.make("thread:thread-management:wait-restart");
    const runId = RunId.make("run:thread-management:wait-restart");
    const continuationId = RunId.make("run:thread-management:wait-restart:2");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    let runs: Array<{
      id: RunId;
      status: OrchestrationV2Run["status"];
      restartContinuationOfRunId?: RunId;
    }> = [{ id: runId, status: "cancelled" }];
    let pending = true;
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: (run) => Effect.succeed(pending && run.id === runId),
          awaitRestartContinuation: () => Effect.never,
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    const continuation = { id: continuationId, restartContinuationOfRunId: runId };
    runs = [...runs, { ...continuation, status: "running" }];
    pending = false;
    yield* Queue.offer(
      events,
      stored(1, { type: "run.updated", payload: { ...continuation, status: "running" } }),
    );
    runs = [runs[0]!, { ...continuation, status: "completed" }];
    yield* Queue.offer(
      events,
      stored(2, { type: "run.updated", payload: { ...continuation, status: "completed" } }),
    );
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: continuationId, status: "completed" },
    });
  }),
);

it.effect("waitForThread can wait past an ended run for the thread's delegated work", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-delegated");
    const threadId = ThreadId.make("thread:thread-management:wait-delegated");
    const runId = RunId.make("run:thread-management:wait-delegated");
    const wakeRunId = RunId.make("run:thread-management:wait-delegated:wake");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
      ({
        id,
        ordinal,
        status,
        startedAt: at(end - 1),
        completedAt: status === "running" ? null : at(end),
      }) as unknown as OrchestrationV2Run;
    // The run ended, but a task it delegated still runs and will wake the thread.
    let runs = [run(runId, 1, "completed", 1)];
    let subagents = [{ status: "running" }];
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "subagent.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                  messages: [],
                  subagents,
                  providerThreads: [],
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    // Without the option, the ended run is the answer, as before.
    expect(
      yield* service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).toMatchObject({ timedOut: false, run: { id: runId } });
    expect(
      yield* service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).not.toHaveProperty("resultRun");

    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60 * 60 * 1_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // A wait that returns early fails below instead of hanging here.
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    // The task finishes; its delivery wakes the thread, whose next run answers.
    subagents = [{ status: "completed" }];
    runs = [...runs, run(wakeRunId, 2, "completed", 3)];
    yield* Queue.offer(events, stored(1, { type: "subagent.updated", payload: {} }));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "completed" },
      resultRun: { id: wakeRunId, status: "completed" },
    });
  }),
);

it.effect("waitForThread settles delegated work on a thread rolled back past its only run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-rolled-back");
    const threadId = ThreadId.make("thread:thread-management:wait-rolled-back");
    const runId = RunId.make("run:thread-management:wait-rolled-back");
    const rolledBack = {
      id: runId,
      ordinal: 1,
      status: "rolled_back",
      startedAt: DateTime.makeUnsafe(0),
      completedAt: DateTime.makeUnsafe(1_000),
    } as unknown as OrchestrationV2Run;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [rolledBack],
              messages: [],
              subagents: [],
              providerThreads: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // Nothing will ever run there again, so a wait still open runs out here.
    yield* TestClock.adjust(Duration.millis(60_000));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "rolled_back" },
      resultRun: { id: runId, status: "rolled_back" },
    });
  }),
);

it.effect("waitForThread returns the cut run once its continuation is declined", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-declined");
    const threadId = ThreadId.make("thread:thread-management:wait-declined");
    const runId = RunId.make("run:thread-management:wait-declined");
    const subscribed = yield* Deferred.make<void>();
    const declined = yield* Deferred.make<void>();
    let pending = true;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(pending),
          awaitRestartContinuation: () => Deferred.await(declined),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.never),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [{ id: runId, status: "cancelled" }],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    pending = false;
    yield* Deferred.succeed(declined, undefined);
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({ timedOut: false, run: { id: runId, status: "cancelled" } });
  }),
);

it.effect.each(["live", "no-session", "unsupported-runtime"] as const)(
  "marks background work awaited on the thread's active provider thread with state %s",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:background-wait");
      const providerThreadId = ProviderThreadId.make("provider-thread:background-wait");
      const providerSessionId = ProviderSessionId.make("provider-session:background-wait");
      const driver = ProviderDriverKind.make("claudeAgent");
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [{ taskId: "tests", kind: "command" }],
        contextUsage: null,
        nativeMetadata: null,
        createdAt: now,
        updatedAt: now,
      };
      const calls: Array<{ providerThreadId: ProviderThreadId; awaited: boolean }> = [];
      const runtime = {
        driver,
        providerSessionId,
        ...(state === "unsupported-runtime"
          ? {}
          : {
              awaitBackgroundTasks: (input: {
                readonly providerThread: OrchestrationV2ProviderThread;
                readonly taskIds: ReadonlyArray<string>;
                readonly awaited: boolean;
              }) =>
                Effect.sync(() => {
                  calls.push({
                    providerThreadId: input.providerThread.id,
                    awaited: input.awaited,
                  });
                  return { matched: input.taskIds.filter((taskId) => taskId === "tests") };
                }),
            }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    deletedAt: null,
                    activeProviderThreadId: providerThreadId,
                  },
                  providerThreads: [providerThread],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () =>
                Effect.succeed(state === "no-session" ? Option.none() : Option.some(runtime)),
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service
          .awaitBackgroundTasks({ threadId, taskIds: ["tests", "finished"], awaited: true })
          .pipe(Effect.result);
      }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

      if (state === "live") {
        expect(result).toMatchObject({
          success: { matched: ["tests"], unmatched: ["finished"] },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else {
        expect(result).toMatchObject({
          failure: {
            _tag: "ThreadManagementBackgroundWaitError",
            reason: state === "no-session" ? "unavailable" : "unsupported",
          },
        });
        expect(calls).toEqual([]);
      }
    }),
);

it.effect.each([
  { status: "completed" as const, followUp: "none", settles: true },
  { status: "failed" as const, followUp: "none", settles: false },
  { status: "interrupted" as const, followUp: "none", settles: false },
  { status: "completed" as const, followUp: "notification", settles: true },
  { status: "completed" as const, followUp: "replayed-notification", settles: true },
  { status: "completed" as const, followUp: "delegated", settles: true },
  { status: "completed" as const, followUp: "failed-notification", settles: false },
  { status: "completed" as const, followUp: "held-notification", settles: true },
  { status: "completed" as const, followUp: "user", settles: false },
  { status: "completed" as const, followUp: "steered-notification", settles: false },
])("settleAfterRun handles $status with $followUp follow-up", ({ status, followUp, settles }) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:settle-after-run");
    const threadId = ThreadId.make("thread:thread-management:settle-after-run");
    const runId = RunId.make("run:thread-management:settle-after-run");
    const followUpId = RunId.make(`${runId}:follow-up`);
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const replayRejected = yield* Deferred.make<void>();
    let sequence = 0;
    let sequenceReads = 0;
    let rejectedCommandId: CommandId | undefined;
    const runs = [{ id: runId, ordinal: 1, status, userMessageId: MessageId.make("original") }];
    const nextRun = {
      id: followUpId,
      ordinal: 2,
      status: "running" as OrchestrationV2Run["status"],
      userMessageId: MessageId.make("follow-up"),
    };
    const dispatched: Array<string> = [];
    // The notification starts after the completed run was observed, before settlement commits.
    let raced = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () =>
            Effect.sync(() => {
              if (followUp === "replayed-notification" && sequenceReads++ === 2) sequence = 1;
              return sequence;
            }),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () =>
            Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.fromQueue(events)),
            ),
          getThreadRecords: (_threadId, _fields, filter) =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: raced ? [...runs, nextRun] : runs,
                  messages: [
                    { id: MessageId.make("original"), runId, role: "user" as const },
                    {
                      id: nextRun.userMessageId,
                      runId: followUpId,
                      role: "user" as const,
                      ...(followUp.endsWith("notification") ? { notification: {} } : {}),
                      ...(followUp === "delegated" ? { delegatedCompletion: {} } : {}),
                    },
                    { id: MessageId.make("reply"), runId: followUpId, role: "assistant" as const },
                    ...(followUp === "steered-notification"
                      ? [
                          {
                            id: MessageId.make("user-steer"),
                            runId: followUpId,
                            role: "user" as const,
                          },
                        ]
                      : []),
                  ].filter(
                    (message) =>
                      (filter?.messageIds === undefined ||
                        filter.messageIds.includes(message.id)) &&
                      (filter?.messageRunIds === undefined ||
                        filter.messageRunIds.includes(message.runId)) &&
                      (filter?.messageRoles === undefined ||
                        filter.messageRoles.includes(message.role)),
                  ),
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
          dispatch: (command) =>
            Effect.gen(function* () {
              if (followUp !== "none" && !raced) {
                raced = true;
                rejectedCommandId = command.commandId;
                return yield* new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Thread is still running",
                });
              }
              if (followUp === "replayed-notification" && command.commandId === rejectedCommandId) {
                yield* Deferred.succeed(replayRejected, undefined);
                return yield* new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: "Thread is still running",
                });
              }
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .settleAfterRun({ projectId, threadId, runId })
      .pipe(Effect.forkChild);
    if (followUp !== "none") {
      yield* Deferred.await(subscribed);
      expect(dispatched).toEqual([]);
      nextRun.status =
        followUp === "failed-notification"
          ? "failed"
          : followUp === "held-notification"
            ? "queued"
            : "completed";
      yield* Queue.offer(events, {
        sequence: 1,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    if (followUp === "replayed-notification") {
      yield* Deferred.await(replayRejected);
      expect(dispatched).toEqual([]);
      sequence = 2;
      yield* Queue.offer(events, {
        sequence,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    yield* Fiber.join(fiber);
    expect(dispatched).toEqual(settles ? ["thread.settle"] : []);
  }),
);

it.effect.each([
  {
    name: "kills the thread's own agent and ends its turn",
    others: [] as ReadonlyArray<string>,
    killed: true,
    expected: { outcome: "killed", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
  {
    name: "keeps a process another working thread shares and only ends this turn",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "still settles a finished run's background work in a shared process",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    settledRun: true,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "detaches when a sibling starts a turn just before the session is released",
    others: [] as ReadonlyArray<string>,
    killed: false,
    siblingBusy: true,
    expected: { outcome: "shared", sharedWithThreadIds: [] },
    teardown: ["release", "detach"],
  },
  {
    name: "reports a teardown that has not finished in time as still releasing",
    others: [] as ReadonlyArray<string>,
    killed: false,
    releaseHangs: true,
    expected: { outcome: "releasing", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
])("Force stop $name", ({ others, killed, expected, teardown, ...row }) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop");
    const providerSessionId = ProviderSessionId.make("provider-session:force-stop");
    const providerThreadId = ProviderThreadId.make("provider-thread:force-stop");
    const runId = RunId.make("run:thread-management:force-stop");
    const dispatched: Array<OrchestrationV2Command | { readonly type: string }> = [];
    const teardowns: Array<string> = [];
    const tornDown = yield* Deferred.make<void>();
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          isLive: () => Effect.succeed(true),
          otherWorkingThreads: () => Effect.succeed(others.map((id) => ThreadId.make(id))),
          releaseUnlessBusy: () =>
            Effect.sync(() => teardowns.push("release")).pipe(
              Effect.andThen(
                "releaseHangs" in row ? Effect.never : Effect.succeed(!("siblingBusy" in row)),
              ),
            ),
          detach: () =>
            Effect.sync(() => teardowns.push("detach")).pipe(
              Effect.andThen(Deferred.succeed(tornDown, undefined)),
              Effect.asVoid,
            ),
        }),
      ),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                {
                  id: runId,
                  ordinal: 1,
                  status: "settledRun" in row ? "completed" : "running",
                  activeAttemptId: "attempt",
                },
                // A queued follow-up neither supersedes the request nor becomes the target.
                { id: RunId.make("run:queued-follow-up"), ordinal: 2, status: "queued" },
              ],
              providerThreads: [{ id: providerThreadId, appThreadId: threadId, providerSessionId }],
              providerTurns: [
                {
                  id: "provider-turn:force-stop",
                  providerThreadId,
                  runAttemptId: "attempt",
                  status: "settledRun" in row ? "completed" : "running",
                },
              ],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.succeed(killed),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const stopping = yield* service.forceStopThread({ threadId, runId }).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(stopping)).toEqual(expected);
      expect(dispatched).toMatchObject([
        {
          type: "thread.background-work.settle",
          providerThreadId,
          reason: "Force stopped by user",
        },
      ]);
      if (teardown.at(-1) === "detach") yield* Deferred.await(tornDown);
      expect(teardowns).toEqual(teardown);
    }).pipe(Effect.provide(layerTest));
  }),
);

it.effect("Force stop refuses once a newer run has started, before killing anything", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop-superseded");
    let killed = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                { id: RunId.make("run:stopped"), ordinal: 1, status: "running" },
                { id: RunId.make("run:newer"), ordinal: 2, status: "running" },
              ],
              providerThreads: [],
              providerTurns: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.sync(() => (killed = true)),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const error = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.forceStopThread({ threadId, runId: RunId.make("run:stopped") }),
      );
    }).pipe(Effect.provide(layerTest));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }),
);

it.effect("a send that cannot steer names the modes that deliver it in each thread state", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const name = "thread-management-no-steerable-run";
      const cwd = yield* checkpointWorkspace(name);
      const projectId = ProjectId.make(`project:${name}`);
      const threadId = ThreadId.make(`thread:${name}`);
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "test-model" };
      // The effect worker never runs, so no provider session opens and no turn starts.
      const adapter = {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("unused"),
      } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
      const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
        { name },
        ProviderAdapterRegistry.layerSingle(adapter),
        { runEffectWorker: false },
      );
      const layerTest = Layer.merge(
        layerOrchestrator,
        ThreadManagementService.layer.pipe(
          Layer.provide(layerOrchestrator),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(layerReceiptsTest),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const send = (id: string, mode: ThreadManagementService.ThreadManagementSendMode) =>
          threads.sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make(`command:${name}:${id}`),
            messageId: MessageId.make(`message:${name}:${id}`),
            text: id,
            attachments: [],
            mode,
            createdBy: "agent",
            creationSource: "mcp",
          });
        const refusal = (id: string, mode: ThreadManagementService.ThreadManagementSendMode) =>
          send(id, mode).pipe(
            Effect.flip,
            Effect.map((error) => error.message),
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`command:${name}:create`),
          threadId,
          projectId,
          title: "No steerable run",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });

        expect(yield* refusal("steer-no-run", "steer")).toBe(
          `Thread ${threadId} has no running turn for mode "steer" (no runs yet). Use mode "auto" to deliver now (it starts the idle thread), or mode "queue" for a new turn.`,
        );
        expect(yield* refusal("restart-no-run", "restart")).toBe(
          `Thread ${threadId} has no running turn for mode "restart" (no runs yet). Use mode "auto" to deliver now (it starts the idle thread), or mode "queue" for a new turn.`,
        );

        const first = yield* send("first", "auto");
        expect(first.delivery).toBe("started");
        // Its run is starting: no provider turn yet to steer.
        expect(first.run.status).toBe("starting");

        expect(yield* refusal("steer-not-started", "steer")).toBe(
          `Thread ${threadId} has no running turn for mode "steer": its run is starting with no turn that can be steered. Use mode "auto" or mode "queue" to deliver the message as a turn after that run.`,
        );
        expect(yield* refusal("restart-not-started", "restart")).toBe(
          `Thread ${threadId} has no running turn for mode "restart": its run is starting with no turn that can be restarted. Use mode "auto" or mode "queue" to deliver the message as a turn after that run.`,
        );
        const after = yield* send("auto-not-started", "auto");
        expect(after).toMatchObject({ delivery: "queued", run: { status: "queued" } });
        const runs = (yield* orchestrator.getThreadProjection(threadId)).runs;
        expect(runs.map((run) => [run.id, run.status])).toEqual([
          [first.run.id, "starting"],
          [after.run.id, "queued"],
        ]);
      }).pipe(Effect.provide(layerTest));
    }),
  ),
);

// A thread with one running run and its provider's declared steering support, answered by a
// mock orchestrator that records the dispatch mode the send chose.
const steerOrQueueLayer = (
  scenario: { readonly running: boolean; readonly supportsActiveSteering: boolean },
  dispatched: Array<Record<string, unknown>>,
) => {
  const projectId = ProjectId.make("project:thread-management:steer-or-queue");
  const threadId = ThreadId.make("thread:thread-management:steer-or-queue");
  const runId = RunId.make("run:thread-management:steer-or-queue");
  const attemptId = "attempt:thread-management:steer-or-queue";
  const messageId = MessageId.make("message:thread-management:steer-or-queue");
  const providerThreadId = ProviderThreadId.make("provider-thread:steer-or-queue");
  const providerSessionId = ProviderSessionId.make("session:steer-or-queue");
  const projection = {
    thread: {
      id: threadId,
      projectId,
      deletedAt: null,
      archivedAt: null,
      modelSelection: { instanceId: ProviderInstanceId.make("codex_work"), model: "test" },
    },
    runs: [
      {
        id: runId,
        ordinal: 1,
        // An idle thread has no run to join; the send's own run is the only one.
        status: scenario.running ? "running" : "queued",
        activeAttemptId: scenario.running ? attemptId : null,
        providerInstanceId: ProviderInstanceId.make("codex_work"),
        providerThreadId,
      },
    ],
    providerTurns: scenario.running ? [{ runAttemptId: attemptId, status: "running" }] : [],
    providerThreads: [{ id: providerThreadId, providerSessionId }],
    providerSessions: [
      {
        id: providerSessionId,
        capabilities: {
          turns: {
            supportsActiveSteering: scenario.supportsActiveSteering,
            supportsInterrupt: true,
            supportsSteeringByInterruptRestart: true,
            supportsQueuedMessages: true,
          },
        },
      },
    ],
    messages: [{ id: messageId, runId }],
    turnItems: [
      {
        type: "user_message",
        messageId,
        inputIntent: scenario.running ? "steer" : "queued_turn",
      },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
  return {
    projectId,
    threadId,
    messageId,
    runId,
    layer: ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command as unknown as Record<string, unknown>);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(
        ServerSettings.layerTest({
          providerInstances: {
            [ProviderInstanceId.make("codex_work")]: { driver: "codex", enabled: true },
          },
        }),
      ),
      Layer.provideMerge(layerReceiptsTest),
    ),
  };
};

it.effect.each([
  {
    name: "steers a running turn whose provider can steer",
    scenario: { running: true, supportsActiveSteering: true },
    dispatchMode: (runId: RunId) => ({ type: "steer_active", targetRunId: runId }),
    steerUnsupported: undefined,
  },
  {
    name: "queues behind a running turn whose provider cannot steer, naming the provider",
    scenario: { running: true, supportsActiveSteering: false },
    dispatchMode: () => ({ type: "queue_after_active" }),
    steerUnsupported: { providerInstanceId: "codex_work" },
  },
  {
    name: "queues, as a plain queue send does, on an idle thread",
    scenario: { running: false, supportsActiveSteering: true },
    dispatchMode: () => ({ type: "queue_after_active" }),
    steerUnsupported: undefined,
  },
])("a steer_or_queue send $name", ({ scenario, dispatchMode, steerUnsupported }) => {
  const dispatched: Array<Record<string, unknown>> = [];
  const fixture = steerOrQueueLayer(scenario, dispatched);
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sent = yield* threads.sendToThread({
      projectId: fixture.projectId,
      threadId: fixture.threadId,
      commandId: CommandId.make("command:thread-management:steer-or-queue"),
      messageId: fixture.messageId,
      text: "Scheduled prompt",
      attachments: [],
      mode: "steer_or_queue",
      createdBy: "user",
      creationSource: "server",
    });
    expect(dispatched.map((command) => command.dispatchMode)).toEqual([
      dispatchMode(fixture.runId),
    ]);
    expect(sent.steerUnsupported).toEqual(steerUnsupported);
  }).pipe(Effect.provide(fixture.layer));
});

it.effect("a steer_or_queue send that starts a fresh context queues without steering", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  const fixture = steerOrQueueLayer({ running: true, supportsActiveSteering: true }, dispatched);
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* threads.sendToThread({
      projectId: fixture.projectId,
      threadId: fixture.threadId,
      commandId: CommandId.make("command:thread-management:steer-or-queue-fresh"),
      messageId: fixture.messageId,
      text: "Scheduled prompt",
      attachments: [],
      mode: "steer_or_queue",
      freshContext: true,
      createdBy: "user",
      creationSource: "server",
    });
    expect(dispatched.map((command) => command.dispatchMode)).toEqual([
      { type: "queue_after_active" },
    ]);
  }).pipe(Effect.provide(fixture.layer));
});

const outputSchema = {
  type: "object",
  properties: { verdict: { type: "string" } },
  required: ["verdict"],
  additionalProperties: false,
} as const;

it.effect(
  "a run asked for a result takes submissions that fit, counts the ones that do not, and gives up at the limit",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = "thread-management-run-output";
        const cwd = yield* checkpointWorkspace(name);
        const projectId = ProjectId.make(`project:${name}`);
        const threadId = ThreadId.make(`thread:${name}`);
        const instanceId = ProviderInstanceId.make("codex");
        const modelSelection = { instanceId, model: "test-model" };
        // The effect worker never runs, so the run stays active without a provider turn.
        const adapter = {
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: () => Effect.die("unused"),
        } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
        const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
          { name },
          ProviderAdapterRegistry.layerSingle(adapter),
          { runEffectWorker: false },
        );
        const layerTest = Layer.merge(
          layerOrchestrator,
          ThreadManagementService.layer.pipe(
            Layer.provide(layerOrchestrator),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(layerReceiptsTest),
          ),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`command:${name}:create`),
            threadId,
            projectId,
            title: "Run output",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const asked = yield* threads.sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make(`command:${name}:send`),
            messageId: MessageId.make(`message:${name}:send`),
            text: "Review the change",
            attachments: [],
            mode: "auto",
            outputSchema,
            createdBy: "agent",
            creationSource: "mcp",
          });
          expect(asked.run.outputSchema).toEqual(outputSchema);

          let counter = 0;
          const submit = (json: string) =>
            threads.submitRunOutput({
              threadId,
              commandId: CommandId.make(`command:${name}:submit:${counter++}`),
              json,
            });
          const runOf = () =>
            orchestrator
              .getThreadProjection(threadId)
              .pipe(Effect.map((current) => current.runs[0]!));
          const limit = RUN_OUTPUT_MAX_REJECTIONS;

          // A value that does not fit is refused with what did not fit, and counted.
          const first = yield* Effect.flip(submit('{"verdict":7}'));
          expect(first).toBeInstanceOf(
            ThreadManagementService.ThreadManagementRunOutputRejectedError,
          );
          expect(first.message).toContain(`rejection 1 of ${limit}`);
          expect((yield* runOf()).outputRejections).toBe(1);

          // Text that is not JSON is refused too, quoting what it got.
          const notJson = yield* Effect.flip(submit("verdict: merge"));
          expect(notJson.message).toContain("verdict: merge");

          for (let rejected = 3; rejected < limit; rejected += 1) {
            yield* Effect.flip(submit("{}"));
          }
          const counted = yield* runOf();
          expect(counted.outputRejections).toBe(limit - 1);
          expect(counted.outputError).toBeUndefined();

          // The last attempt is refused, and the run records why it takes no more.
          const last = yield* Effect.flip(submit("{}"));
          expect(last.message).toContain(`rejection ${limit} of ${limit}`);
          const exhausted = yield* runOf();
          expect(exhausted.outputError).toMatchObject({ limit, rejections: limit });
          expect(exhausted.outputError?.message).toContain(`limit of ${limit}`);

          // A value that fits is no longer taken.
          const late = yield* Effect.flip(submit('{"verdict":"merge"}'));
          expect(late.message).toContain("takes no more submissions");
          expect((yield* runOf()).output).toBeUndefined();
        }).pipe(Effect.provide(layerTest));
      }),
    ),
);

it.effect(
  "a thread takes a submission only for a run asked for one, and a send asking for a result queues",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = "thread-management-run-output-accepted";
        const cwd = yield* checkpointWorkspace(name);
        const projectId = ProjectId.make(`project:${name}`);
        const threadId = ThreadId.make(`thread:${name}`);
        const instanceId = ProviderInstanceId.make("codex");
        const adapter = {
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: () => Effect.die("unused"),
        } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
        const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
          { name },
          ProviderAdapterRegistry.layerSingle(adapter),
          { runEffectWorker: false },
        );
        const layerTest = Layer.merge(
          layerOrchestrator,
          ThreadManagementService.layer.pipe(
            Layer.provide(layerOrchestrator),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(layerReceiptsTest),
          ),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`command:${name}:create`),
            threadId,
            projectId,
            title: "Run output",
            modelSelection: { instanceId, model: "test-model" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          // Without a schema a thread takes no submission.
          yield* threads.sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make(`command:${name}:plain`),
            messageId: MessageId.make(`message:${name}:plain`),
            text: "Plain",
            attachments: [],
            mode: "auto",
            createdBy: "agent",
            creationSource: "mcp",
          });
          const unasked = yield* Effect.flip(
            threads.submitRunOutput({
              threadId,
              commandId: CommandId.make(`command:${name}:unasked`),
              json: '{"verdict":"merge"}',
            }),
          );
          expect(unasked.message).toBe(
            "This turn was not asked for a result. Reply in your message instead.",
          );

          // A command cannot be asked for a result, and nothing is queued for it.
          const refused = yield* Effect.flip(
            threads.sendToThread({
              projectId,
              threadId,
              commandId: CommandId.make(`command:${name}:compact`),
              messageId: MessageId.make(`message:${name}:compact`),
              text: "/compact",
              attachments: [],
              mode: "queue",
              outputSchema,
              createdBy: "agent",
              creationSource: "mcp",
            }),
          );
          expect(refused).toBeInstanceOf(
            ThreadManagementService.ThreadManagementRunOutputRejectedError,
          );
          expect(refused.message).toContain("/compact");

          // Asking for a result never steers a turn: it queues, whichever mode the send asked for.
          const queued = yield* threads.sendToThread({
            projectId,
            threadId,
            commandId: CommandId.make(`command:${name}:asked`),
            messageId: MessageId.make(`message:${name}:asked`),
            text: "Review the change",
            attachments: [],
            mode: "steer",
            outputSchema,
            createdBy: "agent",
            creationSource: "mcp",
          });
          expect(queued).toMatchObject({ delivery: "queued", run: { status: "queued" } });
          expect(queued.run.outputSchema).toEqual(outputSchema);
        }).pipe(Effect.provide(layerTest));
      }),
    ),
);

const completedRun = (extra: Partial<OrchestrationV2Run> = {}) =>
  ({
    id: RunId.make("run:thread-management:wait-output"),
    ordinal: 1,
    status: "completed",
    outputSchema,
    ...extra,
  }) as unknown as OrchestrationV2Run;

it.effect.each([
  ["no result yet", {}, true],
  [
    "a result",
    { output: { value: { verdict: "merge" }, submittedAt: "2026-12-13T00:00:00.000Z" } },
    false,
  ],
  [
    "a run that used up its rejected submissions",
    {
      outputError: {
        message: "The result was rejected 5 times",
        rejections: 5,
        limit: 5,
        failedAt: "2026-12-13T00:00:00.000Z",
      },
    },
    false,
  ],
] as const)("waitForThread untilOutput on a completed run with %s", ([, extra, timesOut]) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-output");
    const threadId = ThreadId.make("thread:thread-management:wait-output");
    const run = completedRun(extra as Partial<OrchestrationV2Run>);
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          awaitRestartContinuation: () => Effect.never,
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [run],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    // Without untilOutput the completed run settles at once, whatever it owes.
    expect(yield* service.waitForThread({ projectId, threadId, timeoutMs: 1_000 })).toMatchObject({
      timedOut: false,
    });

    const fiber = yield* service
      .waitForThread({ projectId, threadId, timeoutMs: 1_000, untilOutput: true })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    const waited = yield* Fiber.join(fiber);
    expect(waited.timedOut).toBe(timesOut);
    expect(waited.run?.output).toEqual((run as { output?: unknown }).output);
  }),
);

it.effect("waitForThread untilOutput reports the result held by the run a restart cut short", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-output-restart");
    const threadId = ThreadId.make("thread:thread-management:wait-output-restart");
    const output = { value: { verdict: "merge" }, submittedAt: "2026-12-13T00:00:00.000Z" };
    const cut = completedRun({
      id: RunId.make("run:thread-management:wait-output-restart"),
      status: "cancelled",
      output,
    });
    const continuation = completedRun({
      id: RunId.make("run:thread-management:wait-output-restart:2"),
      ordinal: 2,
      restartContinuationOfRunId: cut.id,
      outputSchema: undefined,
    });
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          awaitRestartContinuation: () => Effect.never,
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [cut, continuation],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const waited = yield* service.waitForThread({
      projectId,
      threadId,
      runId: cut.id,
      timeoutMs: 1_000,
      untilOutput: true,
    });
    expect(waited.timedOut).toBe(false);
    expect(waited.run?.id).toBe(continuation.id);
    expect(waited.outputRun?.id).toBe(cut.id);
    expect(waited.outputRun?.output).toEqual(output);
  }),
);

it.effect("a submission that fits is stored as submitted on the run that was asked for it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const name = "thread-management-run-output-fits";
      const cwd = yield* checkpointWorkspace(name);
      const projectId = ProjectId.make(`project:${name}`);
      const threadId = ThreadId.make(`thread:${name}`);
      const instanceId = ProviderInstanceId.make("codex");
      const adapter = {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("unused"),
      } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
      const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
        { name },
        ProviderAdapterRegistry.layerSingle(adapter),
        { runEffectWorker: false },
      );
      const layerTest = Layer.merge(
        layerOrchestrator,
        ThreadManagementService.layer.pipe(
          Layer.provide(layerOrchestrator),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(layerReceiptsTest),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`command:${name}:create`),
          threadId,
          projectId,
          title: "Run output",
          modelSelection: { instanceId, model: "test-model" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const asked = yield* threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make(`command:${name}:send`),
          messageId: MessageId.make(`message:${name}:send`),
          text: "Review the change",
          attachments: [],
          mode: "auto",
          outputSchema,
          createdBy: "agent",
          creationSource: "mcp",
        });
        const accepted = yield* threads.submitRunOutput({
          threadId,
          commandId: CommandId.make(`command:${name}:submit`),
          json: '{"verdict":"merge"}',
        });
        expect(accepted).toEqual({ runId: asked.run.id });
        const stored = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        expect(stored.output?.value).toEqual({ verdict: "merge" });
        expect(stored.outputRejections).toBeUndefined();
      }).pipe(Effect.provide(layerTest));
    }),
  ),
);
