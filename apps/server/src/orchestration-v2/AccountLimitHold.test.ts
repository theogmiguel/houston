import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as LimitWindowRegistryModule from "../houston/runStart/LimitWindowRegistry.ts";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const projectId = ProjectId.make("project:account-limit");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const layerWithSettings = (settings: Record<string, unknown>) => {
  const layerDatabase = SqlitePersistence.layerMemory;
  return ThreadManagementService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerDatabase,
        ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "account-limit-hold" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { databaseLayer: layerDatabase, runEffectWorker: false, settings },
        ),
      ),
    ),
    Layer.provideMerge(ServerSettings.layerTest(settings)),
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  );
};

const layerWithRecovery = (
  settings: Record<string, unknown>,
  sweeps: Map<string, Effect.Effect<void>>,
) => {
  const base = layerWithSettings(settings);
  const scheduler = Layer.succeed(Scheduler.Scheduler, {
    register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        sweeps.set(
          name,
          work.pipe(Effect.provideContext(context), Effect.orDie) as Effect.Effect<void>,
        );
      }),
  });
  const recovery = UsageLimitRecoveryWorker.layer.pipe(Layer.provide(Layer.merge(base, scheduler)));
  return Layer.merge(base, recovery);
};

const layerTestSettings = {
  snoozeLimitedThreads: true,
  holdUnlimitedThreads: true,
  holdAgentMessagesAfterStop: true,
};

const layerTest = layerWithSettings(layerTestSettings);

const createThread = (threadId: ThreadId) =>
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
      worktreePath: "/srv/account-limit",
      createdBy: "user",
      creationSource: "web",
    });
  });

/** A running user turn with two messages typed behind it. */
const queueBehindTurn = (threadId: ThreadId, firstAuthor: "user" | "agent" = "user") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* createThread(threadId);
    for (const key of ["active", "first", "second"]) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${key}:${threadId}`),
        threadId,
        messageId: MessageId.make(`${key}:${threadId}`),
        text: key,
        attachments: [],
        dispatchMode: { type: key === "active" ? "start_immediately" : "queue_after_active" },
        createdBy: key === "first" ? firstAuthor : "user",
        creationSource: "web",
      });
    }
  });

/** Ends the thread's running turn on a usage limit that resets in an hour by default. */
const hitLimit = (
  threadId: ThreadId,
  attempt: number,
  resetIn = { hours: 1 },
  failureClass: "usage_limit" | "provider_error" = "usage_limit",
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (candidate) => candidate.status === "starting",
    )!;
    const now = yield* DateTime.now;
    const resetAt = DateTime.formatIso(DateTime.add(now, resetIn));
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`error:${attempt}:${threadId}`),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`error:${attempt}:${threadId}`),
            type: "error",
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: run.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: attempt * 10,
            status: "failed",
            title: "Usage limit",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            failure: {
              class: failureClass,
              message: "Usage limit reached",
              code: "usage_limit",
              retryable: null,
              resetAt,
            },
          },
        },
        {
          id: EventId.make(`failed:${attempt}:${threadId}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "failed", completedAt: now },
        },
      ],
    });
    yield* orchestrator.resumeQueuedRuns;
    return resetAt;
  });

/** Ends one starting run well and lets the queue drain. */
const completeRun = (threadId: ThreadId, runId: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (candidate) => candidate.id === runId,
    )!;
    const completedAt = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`completed:${runId}`),
          type: "run.updated",
          threadId,
          occurredAt: completedAt,
          payload: { ...run, status: "completed", completedAt },
        },
      ],
    });
    yield* orchestrator.resumeQueuedRuns;
  });

/** The fields a held run must keep while another message is queued and started. */
const heldOrderSnapshot = (
  runs: ReadonlyArray<{
    readonly id: string;
    readonly queueHeld?: boolean | undefined;
    readonly queueHeldReason?: unknown;
    readonly queuePosition?: number | null | undefined;
    readonly ordinal: number;
  }>,
) =>
  runs
    .toSorted(
      (left, right) =>
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
    )
    .map((run) => ({
      id: run.id,
      queueHeld: run.queueHeld,
      queueHeldReason: run.queueHeldReason,
      queuePosition: run.queuePosition,
      ordinal: run.ordinal,
    }));

/** The "Continue where you left off." turn that resumes the limited thread. */
const startContinuation = (threadId: ThreadId, key: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${key}:${threadId}`),
      threadId,
      messageId: MessageId.make(`${key}:${threadId}`),
      text: "Continue where you left off.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    });
    return (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (candidate) => candidate.status === "starting",
    )!;
  });

const releaseAtReset = (threadId: ThreadId, attempt: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    for (const run of yield* queuedRuns(threadId)) {
      yield* orchestrator.dispatch({
        type: "queued-run.release",
        commandId: CommandId.make(`release:${attempt}:${run.id}`),
        threadId,
        runId: run.id,
        resetReached: true,
      });
    }
  });

const queuedRuns = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return projection.runs.filter((run) => run.status === "queued");
  });

it.layer(layerTest)("account limit hold", (it) => {
  it.effect("holds an automatic turn on a thread that has not hit the limit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-automatic");
      yield* createThread(threadId);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${threadId}`),
        threadId,
        messageId: MessageId.make(`message:${threadId}`),
        text: "Background note",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        startOrigin: "automatic",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const run = projection.runs.at(-1);
      assert.equal(run?.status, "queued");
      assert.isTrue(run?.queueHeld);
      assert.equal(run?.queueHeldReason?.kind, "usage_limit");
      assert.isNotNull(run?.queueHeldReason?.releaseAt);
    }),
  );

  it.effect("starts a user message on the same limited account", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-user");
      yield* createThread(threadId);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${threadId}`),
        threadId,
        messageId: MessageId.make(`message:${threadId}`),
        text: "A typed send",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
        startOrigin: "user",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.runs.at(-1)?.status, "starting");
    }),
  );

  it.effect("one banner start releases every held usage-limit item in queue order", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-release-all");
      yield* createThread(threadId);
      for (const key of ["first", "second", "third"]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send:${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`message:${threadId}:${key}`),
          text: key,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
        });
      }
      const held = yield* orchestrator.getThreadProjection(threadId);
      const ordered = held.runs
        .filter((run) => run.status === "queued" && run.queueHeld === true)
        .toSorted(
          (left, right) =>
            (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
        );
      assert.lengthOf(ordered, 3);

      yield* orchestrator.dispatch({
        type: "queued-run.start",
        commandId: CommandId.make(`start:${threadId}:first`),
        threadId,
        runId: ordered[0]!.id,
        releaseThreadHolds: true,
      });

      const started = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.runs.find((run) => run.id === ordered[0]!.id)?.status, "starting");
      for (const run of ordered.slice(1)) {
        const row = started.runs.find((candidate) => candidate.id === run.id);
        assert.isFalse(row?.queueHeld === true);
        assert.isTrue(row?.releasedUsageLimitHold === true);
      }

      let activeId = ordered[0]!.id;
      for (const next of ordered.slice(1)) {
        const active = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.id === activeId,
        )!;
        const completedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`done:${activeId}`),
              type: "run.updated",
              threadId,
              occurredAt: completedAt,
              payload: { ...active, status: "completed", completedAt },
            },
          ],
        });
        yield* orchestrator.resumeQueuedRuns;
        const after = yield* orchestrator.getThreadProjection(threadId);
        const startedNext = after.runs.find((run) => run.id === next.id);
        assert.equal(startedNext?.status, "starting");
        assert.isFalse(startedNext?.queueHeld === true);
        activeId = next.id;
      }
    }),
  );

  it.effect("a typed send still starts while automatic items stay held", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-user-with-holds");
      yield* createThread(threadId);
      for (const key of ["auto-one", "auto-two"]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`auto:${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`auto-message:${threadId}:${key}`),
          text: key,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
        });
      }
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`typed:${threadId}`),
        threadId,
        messageId: MessageId.make(`typed-message:${threadId}`),
        text: "A typed send",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
        startOrigin: "user",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        projection.runs.find((run) => run.userMessageId === `typed-message:${threadId}`)?.status,
        "starting",
      );
      for (const message of projection.messages.filter((row) =>
        row.id.startsWith(`auto-message:${threadId}`),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === message.runId);
        assert.equal(run?.status, "queued");
        assert.isTrue(run?.queueHeld === true);
      }
    }),
  );

  it.effect("a queued row's Send now releases only that held usage-limit item", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-send-one");
      yield* createThread(threadId);
      for (const key of ["first", "second"]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send:${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`message:${threadId}:${key}`),
          text: key,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
        });
      }
      const held = yield* orchestrator.getThreadProjection(threadId);
      const ordered = held.runs
        .filter((run) => run.status === "queued" && run.queueHeld === true)
        .toSorted(
          (left, right) =>
            (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
        );
      assert.lengthOf(ordered, 2);

      yield* orchestrator.dispatch({
        type: "queued-run.start",
        commandId: CommandId.make(`send-now:${threadId}:first`),
        threadId,
        runId: ordered[0]!.id,
      });

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(after.runs.find((run) => run.id === ordered[0]!.id)?.status, "starting");
      const remaining = after.runs.find((run) => run.id === ordered[1]!.id);
      assert.equal(remaining?.status, "queued");
      assert.isTrue(remaining?.queueHeld === true);
      assert.isFalse(remaining?.releasedUsageLimitHold === true);
    }),
  );

  it.effect("a server release leaves a Stop hold and a compaction hold in place", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-stop-and-compaction");
      yield* createThread(threadId);
      for (const key of ["first", "second", "third"]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send:${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`message:${threadId}:${key}`),
          text: key,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
        });
      }
      const held = yield* orchestrator.getThreadProjection(threadId);
      const ordered = held.runs
        .filter((run) => run.status === "queued" && run.queueHeld === true)
        .toSorted(
          (left, right) =>
            (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
        );
      assert.lengthOf(ordered, 3);
      const compactionRun = ordered[2]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`stop:${threadId}`),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: now,
            payload: { ...held.thread, heldAfterStop: true, updatedAt: now },
          },
          {
            id: EventId.make(`compaction:${threadId}`),
            type: "run.updated",
            threadId,
            runId: compactionRun.id,
            occurredAt: now,
            payload: {
              ...compactionRun,
              queueHeld: true,
              queueHeldReason: {
                kind: "context_compaction",
                message: "Compacting first.",
                providerInstanceId: instanceId,
              },
            },
          },
        ],
      });

      yield* orchestrator.dispatch({
        type: "queued-run.release",
        commandId: CommandId.make(`release:${threadId}`),
        threadId,
        runId: ordered[0]!.id,
        releaseThreadHolds: true,
      });

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.isTrue(after.thread.heldAfterStop === true);
      const first = after.runs.find((run) => run.id === ordered[0]!.id);
      assert.equal(first?.status, "queued");
      assert.equal(first?.queueHeldReason?.kind, "stopped_thread");
      const compaction = after.runs.find((run) => run.id === compactionRun.id);
      assert.equal(compaction?.status, "queued");
      assert.equal(compaction?.queueHeldReason?.kind, "context_compaction");
    }),
  );

  it.effect("a queued message keeps the start origin its producer set", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const registry = yield* LimitWindowRegistryModule.LimitWindowRegistry;
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      const threadId = ThreadId.make("thread:account-limit-queued-origin");
      yield* createThread(threadId);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`active:${threadId}`),
        threadId,
        messageId: MessageId.make(`active-message:${threadId}`),
        text: "Active",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
        startOrigin: "user",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`queued:${threadId}`),
        threadId,
        messageId: MessageId.make(`queued-message:${threadId}`),
        text: "Review findings",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "server",
        startOrigin: "automatic",
      });
      const active = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === `active-message:${threadId}`,
      )!;
      const completedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`done:${threadId}`),
            type: "run.updated",
            threadId,
            occurredAt: completedAt,
            payload: { ...active, status: "completed", completedAt },
          },
        ],
      });
      yield* orchestrator.resumeQueuedRuns;
      const after = yield* orchestrator.getThreadProjection(threadId);
      const queued = after.runs.find((run) => run.userMessageId === `queued-message:${threadId}`);
      assert.equal(queued?.startOrigin, "automatic");
      assert.equal(queued?.status, "queued");
      assert.isTrue(queued?.queueHeld === true);
    }),
  );

  it.effect("a no-reset failure keeps the whole queue held with the setting on", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:account-limit-no-reset-queue");
      yield* createThread(threadId);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`active:${threadId}`),
        threadId,
        messageId: MessageId.make(`active-message:${threadId}`),
        text: "Active",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      for (const key of ["first", "second"]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`queued:${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`queued-message:${threadId}:${key}`),
          text: key,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      const active = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === `active-message:${threadId}`,
      )!;
      const failedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`error:${threadId}`),
            type: "turn-item.updated",
            threadId,
            runId: active.id,
            nodeId: active.rootNodeId!,
            occurredAt: failedAt,
            payload: {
              id: TurnItemId.make("error-item"),
              type: "error",
              threadId,
              runId: active.id,
              nodeId: active.rootNodeId,
              providerThreadId: active.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit",
              startedAt: failedAt,
              completedAt: failedAt,
              updatedAt: failedAt,
              failure: {
                class: "usage_limit",
                message: "Usage limit reached",
                code: "usage_limit",
                retryable: null,
              },
            },
          },
          {
            id: EventId.make(`failed:${threadId}`),
            type: "run.updated",
            threadId,
            runId: active.id,
            occurredAt: failedAt,
            payload: { ...active, status: "failed", completedAt: failedAt },
          },
        ],
      });
      yield* orchestrator.resumeQueuedRuns;
      const after = yield* orchestrator.getThreadProjection(threadId);
      const queued = after.runs.filter((run) => run.status === "queued");
      assert.lengthOf(queued, 2);
      assert.isTrue(queued.every((run) => run.queueHeld === true));
      assert.isTrue(queued.every((run) => run.queueHeldReason?.kind === "usage_limit"));
      assert.isFalse(after.runs.some((run) => run.status === "starting"));
    }),
  );

  it.effect("messages behind a limited turn start at the reset and wait out a second limit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:limit-queue-release");
      yield* queueBehindTurn(threadId);
      const resetAt = yield* hitLimit(threadId, 1);
      const held = yield* queuedRuns(threadId);
      assert.deepEqual(
        held.map((run) => run.queueHeldReason?.releaseAt),
        [resetAt, resetAt],
      );

      // What the recovery worker sends once the reset has passed.
      yield* TestClock.adjust("2 hours");
      for (const run of held) {
        yield* orchestrator.dispatch({
          type: "queued-run.release",
          commandId: CommandId.make(`release:${run.id}`),
          threadId,
          runId: run.id,
          resetReached: true,
        });
      }
      const nextResetAt = yield* hitLimit(threadId, 2);
      const [second, ...rest] = yield* queuedRuns(threadId);
      assert.lengthOf(rest, 0);
      assert.isTrue(second?.queueHeld);
      assert.equal(second?.queueHeldReason?.releaseAt, nextResetAt);
    }),
  );

  it.effect("Stop leaves limit-held messages for the user", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:limit-queue-stop");
      yield* queueBehindTurn(threadId);
      yield* hitLimit(threadId, 1);
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`stop:${threadId}`),
        threadId,
        requestedBy: "user",
      });
      const held = yield* queuedRuns(threadId);
      assert.deepEqual(
        held.map((run) => [run.queueHeld, run.queueHeldReason]),
        [
          [true, undefined],
          [true, undefined],
        ],
      );
    }),
  );
  it.effect("messages wait for the continuation a server restart still has to resume", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:limit-queue-restart");
      yield* queueBehindTurn(threadId);
      yield* hitLimit(threadId, 1);
      yield* TestClock.adjust("2 hours");
      const interrupted = yield* startContinuation(threadId, "resume");
      // What startup recovery writes for a turn the restart killed.
      yield* eventSink.writeWithEffects({
        events: [
          {
            id: EventId.make(`cancelled:${threadId}`),
            type: "run.updated",
            threadId,
            runId: interrupted.id,
            occurredAt: yield* DateTime.now,
            payload: {
              ...interrupted,
              status: "cancelled",
              startedAt: interrupted.requestedAt,
              completedAt: yield* DateTime.now,
            },
          },
        ],
        effects: [
          {
            id: `effect:restart-continuation:${interrupted.id}`,
            commandId: CommandId.make(`restart:${interrupted.id}`),
            threadId,
            request: { type: "provider-runtime.continue", sourceRunId: interrupted.id },
          },
        ],
      });
      const [first] = yield* queuedRuns(threadId);
      const refused = yield* Effect.flip(
        (yield* Orchestrator.OrchestratorV2).dispatch({
          type: "queued-run.release",
          commandId: CommandId.make(`release:pending:${first!.id}`),
          threadId,
          runId: first!.id,
          resetReached: true,
        }),
      );
      assert.equal(refused._tag, "OrchestratorDispatchError");
      assert.deepEqual(
        (yield* queuedRuns(threadId)).map((run) => run.queueHeld),
        [true, true],
      );

      // The restarted turn finished, so nothing is left to resume first.
      const resumed = yield* startContinuation(threadId, "resumed");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`completed:${threadId}`),
            type: "run.updated",
            threadId,
            runId: resumed.id,
            occurredAt: yield* DateTime.now,
            payload: { ...resumed, status: "completed", completedAt: yield* DateTime.now },
          },
        ],
      });
      yield* releaseAtReset(threadId, "done");
      const after = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
      assert.isFalse(after.runs.some((run) => run.queueHeld === true));
    }),
  );

  it.effect("messages wait after the continuation fails for another reason", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:limit-queue-failed");
      // Held agent work is released as before, and starting it must not hide the failure.
      yield* queueBehindTurn(threadId, "agent");
      yield* hitLimit(threadId, 1);
      yield* TestClock.adjust("2 hours");
      const run = yield* startContinuation(threadId, "resume");
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`error:${threadId}:resume`),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`error:${threadId}:resume`),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 100,
              status: "failed",
              title: "Provider error",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "transport_error",
                message: "API Error: Connection error.",
                code: null,
                retryable: null,
              },
            },
          },
          {
            id: EventId.make(`failed:${threadId}:resume`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "failed", completedAt: now },
          },
        ],
      });
      yield* releaseAtReset(threadId, "failed");
      assert.deepEqual(
        (yield* queuedRuns(threadId)).map((queued) => [
          queued.queueHeld,
          queued.queueHeldReason?.kind,
        ]),
        [[true, "provider_switch_failed"]],
      );
    }),
  );

  it.effect("a typed message queued while a turn runs is not held behind a limit hold", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:typed-behind-limit-hold");
      yield* queueBehindTurn(threadId);
      yield* hitLimit(threadId, 1);
      const olderBefore = heldOrderSnapshot(yield* queuedRuns(threadId));
      assert.lengthOf(olderBefore, 2);

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`typed:${threadId}`),
        threadId,
        messageId: MessageId.make(`typed-message:${threadId}`),
        text: "A typed turn while limits hold",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
        startOrigin: "user",
      });
      let projection = yield* orchestrator.getThreadProjection(threadId);
      const typedRun = projection.runs.find(
        (run) => run.userMessageId === `typed-message:${threadId}`,
      )!;
      assert.equal(typedRun.status, "starting");

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`queued-typed:${threadId}`),
        threadId,
        messageId: MessageId.make(`queued-typed-message:${threadId}`),
        text: "A second typed turn",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
        startOrigin: "user",
      });
      projection = yield* orchestrator.getThreadProjection(threadId);
      const queued = projection.runs.find(
        (run) => run.userMessageId === `queued-typed-message:${threadId}`,
      )!;
      assert.equal(queued.status, "queued");
      assert.isFalse(queued.queueHeld === true);
      assert.isUndefined(queued.queueHeldReason);
      assert.deepEqual(
        heldOrderSnapshot(
          projection.runs.filter((run) => olderBefore.some((older) => older.id === run.id)),
        ),
        olderBefore,
      );

      yield* completeRun(threadId, typedRun.id);
      projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.runs.find((run) => run.id === queued.id)?.status, "starting");
      assert.deepEqual(
        heldOrderSnapshot(
          projection.runs.filter((run) => olderBefore.some((older) => older.id === run.id)),
        ),
        olderBefore,
      );
    }),
  );

  it.effect("a failed turn leaves the older limit holds waiting for their reset", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:failed-turn-behind-limit-hold");
      yield* queueBehindTurn(threadId, "agent");
      yield* hitLimit(threadId, 1);
      const olderBefore = heldOrderSnapshot(yield* queuedRuns(threadId));
      for (const [key, type] of [
        ["typed", "start_immediately"],
        ["typed-next", "queue_after_active"],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${key}:${threadId}`),
          threadId,
          messageId: MessageId.make(`${key}:${threadId}`),
          text: key,
          attachments: [],
          dispatchMode: { type },
          createdBy: "user",
          creationSource: "web",
          startOrigin: "user",
        });
      }

      yield* hitLimit(threadId, 2, { hours: 1 }, "provider_error");

      const queued = yield* queuedRuns(threadId);
      const next = queued.find((run) => run.userMessageId === `typed-next:${threadId}`);
      assert.equal(next?.queueHeldReason?.kind, "provider_switch_failed");
      assert.deepEqual(heldOrderSnapshot(queued.filter((run) => run.id !== next?.id)), olderBefore);
    }),
  );

  it.effect(
    "an automatic message queued in the same situation is not left held without a reason",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("thread:automatic-behind-limit-hold");
        yield* queueBehindTurn(threadId);
        yield* hitLimit(threadId, 1);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`typed:${threadId}`),
          threadId,
          messageId: MessageId.make(`typed-message:${threadId}`),
          text: "A typed turn while limits hold",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
          startOrigin: "user",
        });
        const typedRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === `typed-message:${threadId}`,
        )!;
        assert.equal(typedRun.status, "starting");

        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`queued-note:${threadId}`),
          threadId,
          messageId: MessageId.make(`queued-note-message:${threadId}`),
          text: "A scheduled note",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          startOrigin: "automatic",
        });
        let projection = yield* orchestrator.getThreadProjection(threadId);
        const automatic = projection.runs.find(
          (run) => run.userMessageId === `queued-note-message:${threadId}`,
        )!;
        assert.equal(automatic.status, "queued");
        assert.isFalse(automatic.queueHeld === true);
        assert.isUndefined(automatic.queueHeldReason);

        yield* completeRun(threadId, typedRun.id);
        projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(projection.runs.find((run) => run.id === automatic.id)?.status, "starting");
      }),
  );

  it.effect("a hold waiting for the user still catches a message queued behind a limit hold", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:stopped-hold-and-limit-hold");
      yield* queueBehindTurn(threadId);
      yield* hitLimit(threadId, 1);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`typed:${threadId}`),
        threadId,
        messageId: MessageId.make(`typed-message:${threadId}`),
        text: "A typed turn",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
        startOrigin: "user",
      });
      const held = (yield* queuedRuns(threadId)).toSorted(
        (left, right) =>
          (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
      );
      const [stopped, limited] = held;
      assert.equal(limited?.queueHeldReason?.kind, "usage_limit");
      const { queueHeldReason: _reason, ...stoppedWithoutReason } = stopped!;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`stop-shape:${threadId}`),
            type: "run.updated",
            threadId,
            runId: stopped!.id,
            occurredAt: now,
            payload: { ...stoppedWithoutReason, queueHeld: true },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`queued-note:${threadId}`),
        threadId,
        messageId: MessageId.make(`queued-note-message:${threadId}`),
        text: "A note behind both holds",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        startOrigin: "automatic",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const queued = projection.runs.find(
        (run) => run.userMessageId === `queued-note-message:${threadId}`,
      )!;
      assert.equal(queued.status, "queued");
      assert.isTrue(queued.queueHeld === true);
      assert.isUndefined(queued.queueHeldReason);
    }),
  );
});

it.effect(
  "a typed message queued behind a limit hold waits for a new limit and starts at its reset",
  () => {
    const sweeps = new Map<string, Effect.Effect<void>>();
    return Effect.scoped(
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("thread:typed-behind-limit-new-limit");
        yield* queueBehindTurn(threadId);
        const firstResetAt = yield* hitLimit(threadId, 1, { hours: 3 });
        const olderBefore = heldOrderSnapshot(yield* queuedRuns(threadId));
        assert.lengthOf(olderBefore, 2);

        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`typed:${threadId}`),
          threadId,
          messageId: MessageId.make(`typed-message:${threadId}`),
          text: "A typed turn while limits hold",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
          startOrigin: "user",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`queued-typed:${threadId}`),
          threadId,
          messageId: MessageId.make(`queued-typed-message:${threadId}`),
          text: "A second typed turn",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
          startOrigin: "user",
        });
        const nextResetAt = yield* hitLimit(threadId, 2, { hours: 1 });
        assert.notEqual(nextResetAt, firstResetAt);

        let projection = yield* orchestrator.getThreadProjection(threadId);
        const queued = projection.runs.find(
          (run) => run.userMessageId === `queued-typed-message:${threadId}`,
        )!;
        assert.equal(queued.status, "queued");
        assert.isTrue(queued.queueHeld === true);
        assert.equal(queued.queueHeldReason?.kind, "usage_limit");
        assert.equal(queued.queueHeldReason?.releaseAt, nextResetAt);
        // The older holds take the new reset too: the limit that was just hit is the current one.
        const older = projection.runs.filter((run) => olderBefore.some(({ id }) => id === run.id));
        assert.deepEqual(
          older.map((run) => run.queueHeldReason?.releaseAt),
          [nextResetAt, nextResetAt],
        );

        yield* TestClock.adjust("61 minutes");
        yield* sweeps.get("usage-limit-recovery")!;
        const startedInOrder: Array<string> = [];
        for (let turn = 0; turn < 3; turn += 1) {
          projection = yield* orchestrator.getThreadProjection(threadId);
          const started = projection.runs.find((run) => run.status === "starting");
          assert.isDefined(started);
          startedInOrder.push(started!.id);
          yield* completeRun(threadId, started!.id);
        }
        assert.deepEqual(startedInOrder, [...olderBefore.map((run) => run.id), queued.id]);
      }).pipe(Effect.provide(layerWithRecovery(layerTestSettings, sweeps))),
    );
  },
);

it.layer(layerWithSettings({}))("account limit hold at Stop", (it) => {
  // Turning a hold setting on later needs the reset the provider reported.
  it.effect("records the reported reset while limits wait for the user", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:limit-queue-stop-setting");
      yield* queueBehindTurn(threadId);
      const resetAt = yield* hitLimit(threadId, 1);
      assert.deepEqual(
        (yield* queuedRuns(threadId)).map((run) => run.queueHeldReason?.releaseAt),
        [resetAt, resetAt],
      );
    }),
  );
});
