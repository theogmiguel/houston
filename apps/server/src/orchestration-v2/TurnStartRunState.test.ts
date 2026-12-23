import { assert, describe, it } from "@effect/vitest";
import {
  ContextHandoffId,
  EventId,
  isCompactionCommandMessage,
  MessageId,
  NodeId,
  parseGoalCommand,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
} from "@houston-app/contracts";
import { latestNativeContextUsage } from "@houston-app/provider-core/server/handoffBudget";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  isRestartNoteContinuation,
  pendingRestartCancelledBackgroundWork,
} from "./RestartBackgroundNote.ts";
import * as TurnStartReads from "./TurnStartReads.ts";

const layerDatabase = () =>
  Layer.fresh(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)));

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "test" };
const at = (seconds: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, 0, seconds));

type State = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "attempts"
  | "providerTurns"
  | "providerThreads"
  | "messages"
  | "contextHandoffs"
  | "contextTransfers"
>;

/** Every value the turn start takes from the runs, attempts and provider turns. */
const decide = (state: State, runId: RunId) => {
  const run = state.runs.find((candidate) => candidate.id === runId)!;
  const providerThread = state.providerThreads.find(
    (candidate) => candidate.id === run.providerThreadId,
  )!;
  const providerThreadId = providerThread.id;
  const handoffInput = {
    handoffs: state.contextHandoffs,
    run,
    runs: state.runs,
    messages: state.messages,
    thread: state.thread,
  };
  const abandoned = TurnStartReads.selectAbandonedTurns({
    projection: state,
    providerThreadId,
    beforeRunOrdinal: run.ordinal,
  });
  // The loaded session reports the stored native thread, another one the attempts reached, or a new one.
  const accepted = [providerThread.nativeThreadRef?.nativeId, "native:other", "native:new"].map(
    (nativeThreadId) => {
      const input = TurnStartReads.acceptedInputFor({
        attempts: state.attempts,
        providerTurns: state.providerTurns,
        providerThreadId,
        nativeThreadId,
      });
      return [
        input.nativeInputRunIds.size > 0,
        input.legacyInputRunIds.size > 0,
        input.recordsNativeThreads,
      ];
    },
  );
  const restartNotes = [false, true].map((goalDriver) =>
    pendingRestartCancelledBackgroundWork({
      runs: state.runs,
      providerTurns: state.providerTurns,
      compactionMessageIds: new Set(
        state.messages
          .filter(
            (message) =>
              isCompactionCommandMessage(message) ||
              (goalDriver && parseGoalCommand(message) !== null),
          )
          .map((message) => message.id),
      ),
      run,
      attempts: state.attempts,
    }),
  );
  return {
    run,
    attempt: state.attempts.find((candidate) => candidate.id === run.activeAttemptId),
    handoffs: TurnStartReads.handoffsToDeliver({
      ...handoffInput,
      subagentResultTransferIds: TurnStartReads.subagentResultTransferIdsOf(state.contextTransfers),
    }).map((handoff) => handoff.id),
    sideChatHandoff: TurnStartReads.sideChatHandoffFor(handoffInput)?.id,
    previousNativeRun: TurnStartReads.previousNativeRunFor({
      runs: state.runs,
      run,
      nativeThreads: TurnStartReads.nativeRootThreadsOf(state.providerThreads),
    }),
    hasEarlierRun: TurnStartReads.hasEarlierRun(state.runs, run),
    previousStartedRun: TurnStartReads.previousStartedRunOn({
      runs: state.runs,
      run,
      providerThreadId,
    }),
    abandoned,
    lastTurnOrdinal: TurnStartReads.lastTurnOrdinalOn(state.providerTurns, providerThreadId),
    contextUsage: latestNativeContextUsage(state, providerThread),
    missedRuns: TurnStartReads.missedRunsFor({
      runs: state.runs,
      run,
      providerThreadId,
      providerTurns: state.providerTurns,
    }),
    accepted,
    noteContinuation: isRestartNoteContinuation(
      run,
      state.runs,
      state.providerTurns,
      state.attempts,
    ),
    restartNotes,
  };
};

/** A small seeded generator, so a failing history can be replayed. */
const randomFrom = (seed: number) => {
  let state = seed + 1;
  const next = () => {
    state = (Math.imul(state, 48271) >>> 0) % 2147483647;
    return state / 2147483647;
  };
  return {
    chance: (probability: number) => next() < probability,
    int: (bound: number) => Math.floor(next() * bound),
    pick: <T>(values: ReadonlyArray<T>): T => values[Math.floor(next() * values.length)]!,
  };
};

const seedThread = Effect.fn("seedThread")(function* (seed: number) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const random = randomFrom(seed);
  const threadId = ThreadId.make(`thread:${seed}`);
  let sequence = 0;
  const put = (event: Record<string, unknown>) =>
    store.apply({
      id: EventId.make(`event:${seed}:${sequence++}`),
      threadId,
      occurredAt: at(0),
      ...event,
    } as OrchestrationV2DomainEvent);

  yield* put({
    type: "thread.created",
    payload: {
      id: threadId,
      projectId: ProjectId.make("project:turn-start-run-state"),
      title: "Thread",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
        sideChat: random.chance(0.2),
      },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  // Two native providers and one without a native thread, to switch between.
  const providerThreadIds = ["a", "b", "c"].map((name) =>
    ProviderThreadId.make(`provider-thread:${seed}:${name}`),
  );
  for (const [index, id] of providerThreadIds.entries()) {
    const providerThread: OrchestrationV2ProviderThread = {
      id,
      driver,
      providerInstanceId: instanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef:
        index === 2 ? null : { driver, nativeId: `native:${index}`, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: at(0),
      updatedAt: at(0),
    };
    yield* put({ type: "provider-thread.updated", payload: providerThread });
  }

  const runIds: Array<RunId> = [];
  const turnOrdinals = new Map<ProviderThreadId, number>();
  const runCount = 1 + random.int(12);
  // Some histories lose background work or continue after a restart; most do neither.
  const restarts = random.chance(0.6);
  for (let ordinal = 1; ordinal <= runCount; ordinal++) {
    const runId = RunId.make(`run:${seed}:${ordinal}`);
    const providerThreadId = random.pick([
      providerThreadIds[0]!,
      providerThreadIds[0]!,
      providerThreadIds[0]!,
      providerThreadIds[1]!,
      providerThreadIds[2]!,
    ]);
    const attemptCount = random.int(4);
    const messageId = MessageId.make(`message:${seed}:${ordinal}`);
    const attemptIds = Array.from({ length: attemptCount }, (_, index) =>
      RunAttemptId.make(`attempt:${seed}:${ordinal}:${index}`),
    );
    const run: OrchestrationV2Run = {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: random.pick(["small", "large"]) },
      providerThreadId,
      userMessageId: messageId,
      rootNodeId: NodeId.make(`node:${seed}:${ordinal}:0`),
      activeAttemptId: attemptIds.at(-1) ?? null,
      status: random.pick([
        "completed",
        "completed",
        "completed",
        "failed",
        "interrupted",
        "cancelled",
        "rolled_back",
        "waiting",
      ]),
      requestedAt: at(ordinal),
      startedAt: random.chance(0.7) ? at(ordinal) : null,
      completedAt: random.chance(0.8) ? at(ordinal + random.int(4)) : null,
      checkpointId: null,
      contextHandoffId: null,
      ...(restarts && runIds.length > 0 && random.chance(0.2)
        ? { restartContinuationOfRunId: random.pick(runIds) }
        : {}),
      ...(restarts && random.chance(0.15)
        ? {
            restartCancelledBackgroundWork: [
              { kind: "shell" as const, label: `work ${ordinal}`, id: `work:${seed}:${ordinal}` },
            ],
          }
        : {}),
    };
    runIds.push(runId);
    yield* put({ type: "run.updated", runId, payload: run });
    const message: OrchestrationV2ConversationMessage = {
      id: messageId,
      threadId,
      runId,
      nodeId: null,
      role: "user",
      text: random.pick(["continue", "continue", "continue", "/compact", "/goal ship it"]),
      attachments: [],
      streaming: false,
      createdBy: "user",
      creationSource: "web",
      createdAt: at(ordinal),
      updatedAt: at(ordinal),
    };
    yield* put({ type: "message.updated", runId, payload: message });
    for (const [index, attemptId] of attemptIds.entries()) {
      const rootNodeId = NodeId.make(`node:${seed}:${ordinal}:${index}`);
      const attemptThread = random.chance(0.85) ? providerThreadId : providerThreadIds[0]!;
      const nativeThreadId = random.pick(["native:0", "native:1", "native:other", undefined]);
      const attempt: OrchestrationV2RunAttempt = {
        id: attemptId,
        ...(nativeThreadId === undefined ? {} : { nativeThreadId }),
        runId,
        attemptOrdinal: index + 1,
        rootNodeId,
        providerInstanceId: instanceId,
        providerThreadId: attemptThread,
        providerTurnId: null,
        reason: index === 0 ? "initial" : random.pick(["retry", "steering_restart"]),
        status: index + 1 === attemptCount ? "completed" : "superseded",
        startedAt: at(ordinal),
        completedAt: at(ordinal),
      };
      yield* put({ type: "run-attempt.updated", runId, payload: attempt });
      for (let turn = random.int(3); turn > 0; turn--) {
        const turnOrdinal = (turnOrdinals.get(attemptThread) ?? 0) + 1;
        turnOrdinals.set(attemptThread, turnOrdinal);
        const providerTurn: OrchestrationV2ProviderTurn = {
          id: ProviderTurnId.make(`turn:${seed}:${attemptThread}:${turnOrdinal}`),
          providerThreadId: attemptThread,
          nodeId: random.chance(0.85) ? rootNodeId : NodeId.make(`node:${seed}:child`),
          runAttemptId: random.chance(0.95) ? attemptId : null,
          nativeTurnRef: null,
          ordinal: turnOrdinal,
          status: random.pick(["completed", "completed", "completed", "running", "cancelled"]),
          startedAt: at(ordinal),
          completedAt: null,
          ...(random.chance(0.6)
            ? {
                tokenUsage: {
                  usedTokens: random.int(1000),
                  updatedAt: DateTime.formatIso(at(random.int(20))),
                },
              }
            : {}),
        };
        yield* put({ type: "provider-turn.updated", runId, payload: providerTurn });
      }
    }
  }
  for (let index = random.int(3); index > 0; index--) {
    const handoff: OrchestrationV2ContextHandoff = {
      id: ContextHandoffId.make(`handoff:${seed}:${index}`),
      transferId: null,
      threadId,
      targetRunId: random.pick(runIds),
      fromProviderThreadIds: [providerThreadIds[1]!],
      toProviderThreadId: random.pick(providerThreadIds),
      coveredRunOrdinals: { from: 1, to: 1 },
      strategy: random.pick(["delta_since_target_last_seen", "full_thread_summary"]),
      status: "ready",
      summaryMessageId: null,
      summaryText: "summary",
      createdByProviderInstanceId: null,
      createdAt: at(index),
      updatedAt: at(index),
    };
    yield* put({ type: "context-handoff.updated", payload: handoff });
  }
  return { threadId, runIds };
});

describe("the turn-start run state", () => {
  it.effect(
    "answers every turn-start question like the whole history",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        let narrowedRuns = 0;
        for (let seed = 0; seed < 300; seed++) {
          const { threadId, runIds } = yield* seedThread(seed);
          const full = yield* store.getThreadProjection(threadId);
          assert.deepEqual(
            yield* store.getTurnStartRunHistory(threadId),
            { runs: full.runs, attempts: full.attempts, providerTurns: full.providerTurns },
            `seed ${seed} history`,
          );
          for (const runId of runIds) {
            const narrowed = yield* store.getTurnStartContext(threadId, runId);
            // A run on no provider thread fails before any of these decisions.
            assert.deepEqual(decide(narrowed, runId), decide(full, runId), `${runId}`);
            if (narrowed.runs.length < full.runs.length) narrowedRuns++;
          }
        }
        // The histories have to exercise the narrowed read, not only its full fallback.
        assert.isAbove(narrowedRuns, 500);
      }).pipe(Effect.provide(layerDatabase())),
    120_000,
  );

  it.effect("reads the same few rows however long the history is", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:long");
      const providerThreadId = ProviderThreadId.make("provider-thread:long");
      const events = yield* seedCompletedHistory(threadId, providerThreadId, 60);
      const context = yield* store.getTurnStartContext(threadId, events.lastRunId);
      assert.deepEqual(
        context.runs.map((run) => run.ordinal),
        // The first run stands for the accepted native thread, then the previous and current runs.
        [1, 59, 60],
      );
      // The last run's own attempt, and the turn and attempt that answer for the history.
      assert.isAtMost(context.attempts.length, 3);
      assert.isAtMost(context.providerTurns.length, 3);
    }).pipe(Effect.provide(layerDatabase())),
  );
});

/** A thread of completed runs, one of which lost background work that a later turn delivered. */
const seedCompletedHistory = Effect.fn("seedCompletedHistory")(function* (
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
  length: number,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  let sequence = 0;
  const put = (event: Record<string, unknown>) =>
    store.apply({
      id: EventId.make(`event:long:${sequence++}`),
      threadId,
      occurredAt: at(0),
      ...event,
    } as OrchestrationV2DomainEvent);
  yield* put({
    type: "thread.created",
    payload: {
      id: threadId,
      projectId: ProjectId.make("project:turn-start-run-state"),
      title: "Thread",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* put({
    type: "provider-thread.updated",
    payload: {
      id: providerThreadId,
      driver,
      providerInstanceId: instanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: "native:long", strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: length,
      handoffIds: [],
      forkedFrom: null,
      createdAt: at(0),
      updatedAt: at(0),
    },
  });
  for (let ordinal = 1; ordinal <= length; ordinal++) {
    const runId = RunId.make(`run:long:${ordinal}`);
    const attemptId = RunAttemptId.make(`attempt:long:${ordinal}`);
    const rootNodeId = NodeId.make(`node:long:${ordinal}`);
    yield* put({
      type: "run.updated",
      runId,
      payload: {
        id: runId,
        threadId,
        ordinal,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`message:long:${ordinal}`),
        rootNodeId,
        activeAttemptId: attemptId,
        status: ordinal === length ? "starting" : "completed",
        requestedAt: at(ordinal),
        startedAt: at(ordinal),
        completedAt: ordinal === length ? null : at(ordinal),
        checkpointId: null,
        contextHandoffId: null,
        ...(ordinal === 2
          ? { restartCancelledBackgroundWork: [{ kind: "shell", label: "server" }] }
          : {}),
      },
    });
    yield* put({
      type: "run-attempt.updated",
      runId,
      payload: {
        id: attemptId,
        nativeThreadId: "native:long",
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: instanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "completed",
        startedAt: at(ordinal),
        completedAt: at(ordinal),
      },
    });
    if (ordinal === length) continue;
    yield* put({
      type: "provider-turn.updated",
      runId,
      payload: {
        id: ProviderTurnId.make(`turn:long:${ordinal}`),
        providerThreadId,
        nodeId: rootNodeId,
        runAttemptId: attemptId,
        nativeTurnRef: null,
        ordinal,
        status: "completed",
        startedAt: at(ordinal),
        completedAt: at(ordinal),
        tokenUsage: { usedTokens: ordinal, updatedAt: DateTime.formatIso(at(ordinal)) },
      },
    });
  }
  return { lastRunId: RunId.make(`run:long:${length}`) };
});
