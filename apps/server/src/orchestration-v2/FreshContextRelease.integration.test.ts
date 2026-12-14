import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@houston-app/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

// Regression (release-background-work S2 criterion 12): after a fresh-context
// run, a delegated child's completion must be delivered on the fresh provider
// thread even when the fresh provider session was released for idleness in
// between, and the thread's active provider thread must stay on the fresh one.
it.effect("delivers a delegated completion on the fresh thread after its session is released", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("fresh-context-release");
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
      let nativeCounter = 0;
      const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (input) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver,
              providerSessionId: input.providerSessionId,
              providerSession: {
                id: input.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd,
                model: modelSelection.model,
                capabilities: CodexProviderCapabilitiesV2,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ existingProviderThread }) =>
                Effect.succeed({
                  ...(existingProviderThread ?? {
                    id: ProviderThreadId.make(`provider-thread:native-${++nativeCounter}`),
                    driver,
                    providerInstanceId: instanceId,
                    providerSessionId: input.providerSessionId,
                    appThreadId: ThreadId.make("thread:fresh-context-release"),
                    ownerNodeId: null,
                    nativeThreadRef: null,
                    nativeConversationHeadRef: null,
                    status: "not_loaded" as const,
                    firstRunOrdinal: null,
                    lastRunOrdinal: null,
                    handoffIds: [],
                    forkedFrom: null,
                    createdAt: now,
                    updatedAt: now,
                  }),
                  providerSessionId: input.providerSessionId,
                  nativeThreadRef: {
                    driver,
                    nativeId: `native:${existingProviderThread?.id ?? `native-${nativeCounter}`}`,
                    strength: "strong" as const,
                  },
                  status: "idle" as const,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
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
                }),
              steerTurn: () => Effect.void,
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:fresh-context-release");
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        const send = (id: string, text: string, freshContext = false) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(id),
            threadId,
            messageId: MessageId.make(`message:${id}`),
            text,
            attachments: [],
            modelSelection,
            ...(freshContext ? { freshContext } : {}),
            dispatchMode: { type: "start_immediately" },
            deliveryIntent: "auto",
            createdBy: "user",
            creationSource: "web",
          });
        const completeTurn = (turnIndex: number) =>
          Effect.gen(function* () {
            const turn = started[turnIndex]!;
            const settled = yield* watch(
              (event) =>
                event.type === "run.updated" &&
                event.payload.id === turn.runId &&
                event.payload.status === "waiting",
            );
            const projection = yield* orchestrator.getThreadProjection(threadId);
            const providerTurn = projection.providerTurns.find(
              (candidate) => candidate.runAttemptId === turn.attemptId,
            )!;
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: {
                ...providerTurn,
                status: "completed",
                completedAt: yield* DateTime.now,
              },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal",
              driver,
              providerThreadId: providerTurn.providerThreadId,
              providerTurnId: providerTurn.id,
              runOrdinal: turn.runOrdinal,
              status: "completed",
              failure: null,
              threadDisposition: "reusable",
            });
            yield* Fiber.join(settled);
            yield* worker.drain();
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:fresh-context-release"),
          title: "Fresh context release",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const runningFirst = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* send("first", "first");
        yield* worker.drain();
        yield* Fiber.join(runningFirst);
        yield* completeTurn(0);
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        const original = yield* orchestrator.getThreadProjection(threadId);
        const originalThreadId = original.thread.activeProviderThreadId;
        assert.isNotNull(originalThreadId);
        assert.equal(started[0]?.providerThread.id, originalThreadId);

        const runningFresh = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* send("fresh", "fresh", true);
        yield* worker.drain();
        yield* Fiber.join(runningFresh);
        yield* completeTurn(1);
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        const afterFresh = yield* orchestrator.getThreadProjection(threadId);
        const freshThreadId = afterFresh.thread.activeProviderThreadId;
        assert.isNotNull(freshThreadId);
        assert.notEqual(freshThreadId, originalThreadId);
        assert.equal(started[1]?.providerThread.id, freshThreadId);
        const freshRun = afterFresh.runs.find((run) => run.id === started[1]?.runId)!;
        assert.isTrue(freshRun.freshContext);
        const freshProviderThread = afterFresh.providerThreads.find(
          (candidate) => candidate.id === freshThreadId,
        )!;
        assert.isNotNull(freshProviderThread.firstRunOrdinal);
        assert.isTrue((freshProviderThread.firstRunOrdinal ?? 0) >= freshRun.ordinal);
        if (freshRun.rootNodeId === null) return yield* Effect.die("fresh run has no root node");

        // A delegated child started from the fresh conversation completes.
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const taskId = NodeId.make("task:fresh-child");
        const messageId = MessageId.make("message:child-completion");
        yield* sink.write({
          events: [
            {
              id: EventId.make("fresh-release:cohort"),
              type: "run.updated",
              threadId,
              runId: freshRun.id,
              occurredAt: now,
              payload: {
                ...freshRun,
                delegatedCompletion: {
                  disposition: "open",
                  nextGeneration: 2,
                  delivery: { generation: 1, messageId, taskIds: [taskId] },
                },
              },
            },
            {
              id: EventId.make("fresh-release:child"),
              type: "subagent.updated",
              threadId,
              runId: freshRun.id,
              nodeId: taskId,
              occurredAt: now,
              payload: {
                id: taskId,
                threadId,
                runId: freshRun.id,
                parentNodeId: freshRun.rootNodeId,
                origin: "app_owned",
                createdBy: "agent",
                driver,
                providerInstanceId: instanceId,
                providerThreadId: null,
                childThreadId: null,
                nativeTaskRef: null,
                prompt: "Background work",
                title: "Child",
                model: null,
                completionWake: "always",
                completionDelivery: { state: "claimed", observedByRunId: null },
                status: "completed",
                result: "done",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });

        // The fresh session is released for idleness, and the release leaves
        // the thread's active provider thread back on the original
        // conversation, so the delivery dispatch sees it as active.
        const freshSession = afterFresh.providerSessions.find(
          (session) => session.id === freshProviderThread.providerSessionId,
        )!;
        const originalProviderThread = afterFresh.providerThreads.find(
          (candidate) => candidate.id === originalThreadId,
        )!;
        yield* sink.write({
          events: [
            {
              id: EventId.make("fresh-release:session"),
              type: "provider-session.updated",
              threadId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...freshSession, status: "stopped", updatedAt: now },
            },
            {
              id: EventId.make("fresh-release:original-thread"),
              type: "provider-thread.updated",
              threadId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...originalProviderThread, updatedAt: now },
            },
          ],
        });
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).thread.activeProviderThreadId,
          originalThreadId,
        );

        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("completion"),
          threadId,
          messageId,
          text: "Child completed",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
          delegatedCompletion: {
            parentRunId: freshRun.id,
            generation: 1,
            taskIds: [taskId],
          },
        });
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        assert.equal(started.length, 3);
        const deliveryTurn = started[2]!;
        assert.equal(deliveryTurn.providerThread.id, freshThreadId);
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(after.thread.activeProviderThreadId, freshThreadId);
        const deliveryRun = after.runs.find((run) => run.id === deliveryTurn.runId)!;
        const deliveryProviderThread = after.providerThreads.find(
          (candidate) => candidate.id === deliveryRun.providerThreadId,
        )!;
        assert.isNotNull(deliveryProviderThread.firstRunOrdinal);
        assert.isTrue((deliveryProviderThread.firstRunOrdinal ?? 0) >= freshRun.ordinal);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "fresh-context-release" },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);

function makeCodexAdapter(input: {
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly events: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>;
  readonly started: Array<ProviderAdapter.ProviderAdapterV2TurnInput>;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  let nativeCounter = 0;
  return {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession: {
            id: sessionInput.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready" as const,
            cwd: input.cwd,
            model: modelSelection.model,
            capabilities: CodexProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(input.events),
          ensureThread: ({ existingProviderThread }) =>
            Effect.succeed({
              ...(existingProviderThread ?? {
                id: ProviderThreadId.make(`provider-thread:native-${++nativeCounter}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: input.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded" as const,
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
              providerSessionId: sessionInput.providerSessionId,
              nativeThreadRef: {
                driver,
                nativeId: `native:${existingProviderThread?.id ?? `native-${nativeCounter}`}`,
                strength: "strong" as const,
              },
              status: "idle" as const,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) =>
            Effect.gen(function* () {
              input.started.push(turn);
              yield* Queue.offer(input.events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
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
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
}

/** Creates a thread, completes a first run and a fresh-context run on a new provider thread. */
const setupFreshThread = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly events: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>;
  readonly started: Array<ProviderAdapter.ProviderAdapterV2TurnInput>;
}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const sink = yield* EventSink.EventSinkV2;
    const { threadId, events, started } = input;
    const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
      orchestrator.streamDomainEvents.pipe(
        Stream.filter(predicate),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
    const send = (id: string, text: string, freshContext = false) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(`message:${id}`),
        text,
        attachments: [],
        modelSelection,
        ...(freshContext ? { freshContext } : {}),
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "auto",
        createdBy: "user",
        creationSource: "web",
      });
    const completeTurn = (turnIndex: number) =>
      Effect.gen(function* () {
        const turn = started[turnIndex]!;
        const settled = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === turn.runId &&
            event.payload.status === "waiting",
        );
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const providerTurn = projection.providerTurns.find(
          (candidate) => candidate.runAttemptId === turn.attemptId,
        )!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: {
            ...providerTurn,
            status: "completed",
            completedAt: yield* DateTime.now,
          },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: providerTurn.providerThreadId,
          providerTurnId: providerTurn.id,
          runOrdinal: turn.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
      });
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: input.projectId,
      title: "Fresh context entries",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: input.cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const runningFirst = yield* watch(
      (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
    );
    yield* send("first", "first");
    yield* worker.drain();
    yield* Fiber.join(runningFirst);
    yield* completeTurn(0);
    yield* orchestrator.resumeQueuedRuns;
    yield* worker.drain();

    const original = yield* orchestrator.getThreadProjection(threadId);
    const originalThreadId = original.thread.activeProviderThreadId;
    assert.isNotNull(originalThreadId);
    assert.equal(started[0]?.providerThread.id, originalThreadId);

    const runningFresh = yield* watch(
      (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
    );
    yield* send("fresh", "fresh", true);
    yield* worker.drain();
    yield* Fiber.join(runningFresh);
    yield* completeTurn(1);
    yield* orchestrator.resumeQueuedRuns;
    yield* worker.drain();

    const afterFresh = yield* orchestrator.getThreadProjection(threadId);
    const freshThreadId = afterFresh.thread.activeProviderThreadId;
    assert.isNotNull(freshThreadId);
    assert.notEqual(freshThreadId, originalThreadId);
    assert.equal(started[1]?.providerThread.id, freshThreadId);
    const freshRun = afterFresh.runs.find((run) => run.id === started[1]?.runId)!;
    assert.isTrue(freshRun.freshContext);
    const freshProviderThread = afterFresh.providerThreads.find(
      (candidate) => candidate.id === freshThreadId,
    )!;
    assert.isTrue((freshProviderThread.firstRunOrdinal ?? 0) >= freshRun.ordinal);
    const originalProviderThread = afterFresh.providerThreads.find(
      (candidate) => candidate.id === originalThreadId,
    )!;
    return {
      orchestrator,
      worker,
      sink,
      send,
      originalThreadId,
      freshThreadId,
      freshRun,
      originalProviderThread,
      freshProviderThread,
    };
  });

// Criterion 12 queued entry: behind a waiting parent, a delegated completion
// binds to the fresh thread at queue time even when the active thread predates
// it. Asserting the binding here is what the queued-start retarget cannot mask.
it.effect("binds a queued delegated completion behind a waiting parent to the fresh thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("fresh-context-queued");
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
      const threadId = ThreadId.make("thread:fresh-context-queued");
      const adapter = makeCodexAdapter({ threadId, cwd, events, started });
      yield* Effect.gen(function* () {
        const ctx = yield* setupFreshThread({
          threadId,
          projectId: ProjectId.make("project:fresh-context-queued"),
          cwd,
          events,
          started,
        });
        const sink = ctx.sink;
        const now = yield* DateTime.now;
        const taskId = NodeId.make("task:fresh-queued-child");
        const messageId = MessageId.make("message:child-completion-queued");
        // The fresh parent waits for its delegated child, whose completion is claimed.
        yield* sink.write({
          events: [
            {
              id: EventId.make("fresh-queued:cohort"),
              type: "run.updated",
              threadId,
              runId: ctx.freshRun.id,
              occurredAt: now,
              payload: {
                ...ctx.freshRun,
                status: "waiting" as const,
                delegatedCompletion: {
                  disposition: "open" as const,
                  nextGeneration: 2,
                  delivery: { generation: 1, messageId, taskIds: [taskId] },
                },
              },
            },
            {
              id: EventId.make("fresh-queued:child"),
              type: "subagent.updated",
              threadId,
              runId: ctx.freshRun.id,
              nodeId: taskId,
              occurredAt: now,
              payload: {
                id: taskId,
                threadId,
                runId: ctx.freshRun.id,
                parentNodeId: ctx.freshRun.rootNodeId!,
                origin: "app_owned" as const,
                createdBy: "agent" as const,
                driver,
                providerInstanceId: instanceId,
                providerThreadId: null,
                childThreadId: null,
                nativeTaskRef: null,
                prompt: "Background work",
                title: "Child",
                model: null,
                completionWake: "always" as const,
                completionDelivery: { state: "claimed" as const, observedByRunId: null },
                status: "completed" as const,
                result: "done",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        // The active provider thread is back on the predating original.
        yield* sink.write({
          events: [
            {
              id: EventId.make("fresh-queued:original-thread"),
              type: "provider-thread.updated",
              threadId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...ctx.originalProviderThread, updatedAt: now },
            },
          ],
        });
        assert.equal(
          (yield* ctx.orchestrator.getThreadProjection(threadId)).thread.activeProviderThreadId,
          ctx.originalThreadId,
        );

        yield* ctx.orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("completion-queued"),
          threadId,
          messageId,
          text: "Child completed",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
          delegatedCompletion: {
            parentRunId: ctx.freshRun.id,
            generation: 1,
            taskIds: [taskId],
          },
        });

        const queued = yield* ctx.orchestrator.getThreadProjection(threadId);
        const queuedRun = queued.runs.find((run) => run.userMessageId === messageId)!;
        assert.equal(queuedRun.status, "queued");
        assert.equal(queuedRun.providerThreadId, ctx.freshThreadId);
        const scope = queued.checkpointScopes.find((candidate) => candidate.runId === queuedRun.id);
        assert.equal(scope?.providerThreadId, ctx.freshThreadId);

        // Once the waiting parent ends, the queued completion starts on the fresh thread.
        const waitingParent = queued.runs.find((run) => run.id === ctx.freshRun.id)!;
        yield* sink.write({
          events: [
            {
              id: EventId.make("fresh-queued:parent-completed"),
              type: "run.updated",
              threadId,
              runId: ctx.freshRun.id,
              occurredAt: yield* DateTime.now,
              payload: { ...waitingParent, status: "completed" as const },
            },
          ],
        });
        yield* ctx.orchestrator.resumeQueuedRuns;
        yield* ctx.worker.drain();
        assert.equal(started.length, 3);
        assert.equal(started[2]?.providerThread.id, ctx.freshThreadId);
        assert.equal(
          (yield* ctx.orchestrator.getThreadProjection(threadId)).thread.activeProviderThreadId,
          ctx.freshThreadId,
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "fresh-context-queued" },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);

// Criterion 12 fallthrough entry: with a pending fork transfer, a send goes
// through the fallthrough resolution; with the predating original active it
// must substitute the fresh thread. Reverting that substitution binds the
// send to the original thread below the boundary.
it.effect("starts a pending-fork send on the fresh thread when the active thread predates it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("fresh-context-fork");
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
      const threadId = ThreadId.make("thread:fresh-context-fork");
      const adapter = makeCodexAdapter({ threadId, cwd, events, started });
      yield* Effect.gen(function* () {
        const ctx = yield* setupFreshThread({
          threadId,
          projectId: ProjectId.make("project:fresh-context-fork"),
          cwd,
          events,
          started,
        });
        const now = yield* DateTime.now;
        yield* ctx.sink.write({
          events: [
            {
              id: EventId.make("fresh-fork:original-thread"),
              type: "provider-thread.updated",
              threadId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { ...ctx.originalProviderThread, updatedAt: now },
            },
            {
              id: EventId.make("fresh-fork:transfer"),
              type: "context-transfer.created",
              threadId,
              occurredAt: now,
              payload: {
                id: ContextTransferId.make("transfer:fresh-fork"),
                type: "fork" as const,
                sourceThreadId: threadId,
                targetThreadId: threadId,
                sourcePoint: { threadId, runId: ctx.freshRun.id },
                basePoint: null,
                sourceProviderInstanceId: instanceId,
                targetProviderInstanceId: instanceId,
                targetRunId: null,
                status: "pending" as const,
                resolution: null,
                createdBy: "user" as const,
                error: null,
                createdAt: now,
                updatedAt: now,
                consumedAt: null,
              },
            },
          ],
        });
        assert.equal(
          (yield* ctx.orchestrator.getThreadProjection(threadId)).thread.activeProviderThreadId,
          ctx.originalThreadId,
        );

        yield* ctx.send("fork-entry", "after the fork");
        // No worker drain: the binding at dispatch is the fallthrough decision.
        const after = yield* ctx.orchestrator.getThreadProjection(threadId);
        const entryRun = after.runs.find(
          (run) => run.userMessageId === MessageId.make("message:fork-entry"),
        )!;
        assert.equal(entryRun.providerThreadId, ctx.freshThreadId);
        const entryThread = after.providerThreads.find(
          (candidate) => candidate.id === entryRun.providerThreadId,
        )!;
        assert.isTrue((entryThread.firstRunOrdinal ?? 0) >= ctx.freshRun.ordinal);
        assert.equal(after.thread.activeProviderThreadId, ctx.freshThreadId);
        const scope = after.checkpointScopes.find((candidate) => candidate.runId === entryRun.id);
        assert.equal(scope?.providerThreadId, ctx.freshThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "fresh-context-fork" },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);
