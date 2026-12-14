import { assert, it } from "@effect/vitest";
import {
  CommandId,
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
