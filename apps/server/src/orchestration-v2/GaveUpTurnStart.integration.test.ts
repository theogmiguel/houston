import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@houston-app/contracts";
import * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@houston-app/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("codex");
/** One conversation per process, so closing a session ends its process. */
const capabilities = {
  ...CodexProviderCapabilitiesV2,
  sessions: {
    ...CodexProviderCapabilitiesV2.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
type Turn = ProviderAdapter.ProviderAdapterV2TurnInput;
type DispatchMode = Extract<
  Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  { readonly type: "message.dispatch" }
>["dispatchMode"];

/** A provider that refuses a turn while one runs, and ends it only when it confirms a stop. */
const makeProvider = (cwd: string) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const now = yield* DateTime.now;
    const provider = {
      confirmsStop: true,
      stopRequests: 0,
      accepted: [] as Array<string>,
      active: null as Turn | null,
      closedSessions: 0,
    };
    const turnIdOf = (turn: Turn) => ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
    const turnUpdate = (
      turn: Turn,
      status: "running" | "interrupted",
    ): ProviderAdapter.ProviderAdapterV2Event => ({
      type: "provider_turn.updated",
      driver,
      providerTurn: {
        id: turnIdOf(turn),
        providerThreadId: turn.providerThread.id,
        nodeId: turn.rootNodeId,
        runAttemptId: turn.attemptId,
        nativeTurnRef: { driver, nativeId: `native:${turn.attemptId}`, strength: "strong" },
        ordinal: turn.providerTurnOrdinal,
        status,
        startedAt: now,
        completedAt: status === "running" ? null : now,
      },
    });
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(capabilities),
      planSelectionTransition: () => Effect.succeed({ type: "restart_session" }),
      openSession: (session) =>
        Effect.gen(function* () {
          // Closing a session ends the process, and with it any turn it was running.
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              provider.closedSessions += 1;
              provider.active = null;
            }),
          );
          return {
            instanceId,
            driver,
            providerSessionId: session.providerSessionId,
            providerSession: {
              id: session.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready" as const,
              cwd,
              model: modelSelection.model,
              capabilities,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: session.providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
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
            startTurn: (turn) =>
              Effect.gen(function* () {
                if (provider.active !== null) {
                  return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                    driver,
                    detail: "The previous provider turn is still active.",
                    reason: "previous_turn_active",
                  });
                }
                provider.active = turn;
                provider.accepted.push(turn.message.text);
                yield* Queue.offer(events, turnUpdate(turn, "running"));
              }),
            steerTurn: () => Effect.die("unused"),
            interruptTurn: (interrupt) =>
              Effect.gen(function* () {
                provider.stopRequests += 1;
                if (!provider.confirmsStop) {
                  return yield* new ProviderAdapter.ProviderAdapterInterruptTimeoutError({
                    driver,
                    providerThreadId: interrupt.providerThread.id,
                    providerTurnId: interrupt.providerTurnId,
                    timeoutMs: 15_000,
                  });
                }
                const active = provider.active;
                if (active === null) return;
                provider.active = null;
                yield* Queue.offer(events, turnUpdate(active, "interrupted"));
                yield* Queue.offer(events, {
                  type: "turn.terminal",
                  driver,
                  providerThreadId: active.providerThread.id,
                  providerTurnId: turnIdOf(active),
                  runOrdinal: active.runOrdinal,
                  status: "interrupted",
                  failure: null,
                  threadDisposition: "reusable",
                });
              }),
            respondToRuntimeRequest: () => Effect.die("unused"),
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    return { provider, registry: ProviderAdapterRegistry.layerSingle(adapter) };
  });
type Provider = Effect.Success<ReturnType<typeof makeProvider>>["provider"];

const driveThread = (name: string, cwd: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make(`thread:${name}`);
    const projection = orchestrator.getThreadProjection(threadId);
    const create = orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: name,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const send = (
      text: string,
      dispatchMode: DispatchMode = { type: "start_immediately" },
      model = modelSelection.model,
    ) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${name}:${text}`),
        threadId,
        messageId: MessageId.make(`message:${name}:${text}`),
        text,
        attachments: [],
        modelSelection: { instanceId, model },
        dispatchMode,
        createdBy: "user",
        creationSource: "web",
      });
    const until = (predicate: (current: OrchestrationV2ThreadProjection) => boolean) =>
      Effect.gen(function* () {
        // Read before the projection, so no event between the two is missed.
        const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
        const reached = yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence })
          .pipe(
            Stream.mapEffect(() => projection),
            Stream.filter(predicate),
            Stream.runHead,
            Effect.forkScoped({ startImmediately: true }),
          );
        const current = yield* projection;
        return predicate(current) ? current : Option.getOrThrow(yield* Fiber.join(reached));
      });
    const startEffect = sql<{ readonly status: string; readonly attempt_count: number }>`
      SELECT status, attempt_count FROM orchestration_v2_effect_outbox
      WHERE effect_type IN ('provider-turn.start', 'provider-turn.restart')
      ORDER BY rowid DESC LIMIT 1
    `.pipe(Effect.map((rows) => rows[0]!));
    // Runs the next attempt, then moves the clock past the longest retry delay.
    const attempt = worker.drain().pipe(Effect.andThen(TestClock.adjust("1 minute")));
    const settle = Effect.gen(function* () {
      yield* worker.drain();
      while (Option.isSome(yield* worker.nextClaimableAt)) {
        yield* attempt;
      }
    });
    const startRunning = send("first").pipe(
      Effect.andThen(worker.drain()),
      Effect.andThen(
        until((current) => current.providerTurns.some((turn) => turn.status === "running")),
      ),
    );
    // The provider took the follow-up, after whatever history it was owed, and refused nothing.
    const acceptsFollowUp = (provider: Provider, model?: string) =>
      send("follow-up", { type: "start_immediately" }, model).pipe(
        Effect.andThen(settle),
        Effect.andThen(until(() => provider.accepted.some((text) => text.endsWith("follow-up")))),
      );
    return {
      acceptsFollowUp,
      worker,
      create,
      send,
      projection,
      until,
      startEffect,
      attempt,
      settle,
      startRunning,
    };
  });
type Thread = Effect.Success<ReturnType<typeof driveThread>>;

const run = <A, E, R>(
  name: string,
  body: (thread: Thread, provider: Provider) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "houston-gave-up-start-" });
    const database = SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite")).pipe(
      Layer.provide(services),
    );
    const cwd = yield* checkpointWorkspace(name);
    const { provider, registry } = yield* makeProvider(cwd);
    return yield* Effect.gen(function* () {
      const thread = yield* driveThread(name, cwd);
      yield* thread.create;
      return yield* body(thread, provider);
    }).pipe(
      Effect.provide(
        Layer.merge(
          ProviderReplayHarness.layerWithRegistry({ name }, registry, {
            databaseLayer: database,
            runEffectWorker: false,
          }),
          database,
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(services));

const failureOf = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.flatMap((item) =>
    item.type === "error" ? [{ title: item.title, message: item.failure.message }] : [],
  );

const statusesOf = (projection: OrchestrationV2ThreadProjection) => {
  const first = projection.runs[0]!;
  return {
    run: first.status,
    attempt: projection.attempts.find((attempt) => attempt.id === first.activeAttemptId)?.status,
    node: projection.nodes.find((node) => node.id === first.rootNodeId)?.status,
  };
};
const allFailed = { run: "failed", attempt: "failed", node: "failed" } as const;

const restartFirstRun = (thread: Thread, provider: Provider, model?: string) =>
  Effect.gen(function* () {
    const running = yield* thread.startRunning;
    provider.confirmsStop = false;
    yield* thread.send(
      "steer",
      { type: "restart_active", targetRunId: running.runs[0]!.id },
      model,
    );
  });

it.effect("a steering restart that never stops the previous turn ends its run as failed", () =>
  run("gave-up-restart", (thread, provider) =>
    Effect.gen(function* () {
      yield* restartFirstRun(thread, provider);
      yield* thread.send("queued", { type: "queue_after_active" });
      yield* thread.settle;

      const failed = yield* thread.projection;
      assert.deepEqual(statusesOf(failed), allFailed);
      assert.deepEqual(failureOf(failed), [
        {
          title: "Turn failed to start",
          message:
            "Houston gave up starting this turn after 5 attempts: The codex provider did not confirm stopping turn " +
            `${failed.providerTurns[0]!.id} within 15000 ms.`,
        },
      ]);
      // As after any failed run, what was queued behind it waits for the user.
      yield* thread.until(
        (current) => current.runs[1]?.status === "queued" && current.runs[1].queueHeld === true,
      );

      // The provider still confirms nothing, so only closing its session ended that turn.
      assert.equal(provider.closedSessions, 1);
      const next = yield* thread.acceptsFollowUp(provider);
      assert.equal(failureOf(next).length, 1);
    }),
  ),
);

it.effect("a restart that was replacing the session gives up without leaving it running", () =>
  run("gave-up-replacing", (thread, provider) =>
    Effect.gen(function* () {
      yield* restartFirstRun(thread, provider, "other-model");
      yield* thread.settle;

      assert.deepEqual(statusesOf(yield* thread.projection), allFailed);
      // The replacement session was never opened, so only the old one can have closed.
      assert.equal(provider.closedSessions, 1);
      yield* thread.acceptsFollowUp(provider, "other-model");
    }),
  ),
);

const failRunWrites = (statuses: ReadonlyArray<"running" | "failed">) =>
  SqlClient.SqlClient.use((sql) =>
    Effect.forEach(statuses, (status) =>
      sql.unsafe(`
        CREATE TRIGGER fail_${status}_run BEFORE UPDATE ON orchestration_v2_projection_runs
        WHEN NEW.status = '${status}' BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END
      `),
    ),
  );
const allowRunWrites = (status: "running" | "failed") =>
  SqlClient.SqlClient.use((sql) => sql.unsafe(`DROP TRIGGER fail_${status}_run`));

it.effect("a turn start that used up its attempts ends its run as failed", () =>
  run("gave-up-start", (thread, provider) =>
    Effect.gen(function* () {
      yield* thread.send("first");
      yield* failRunWrites(["running"]);
      yield* thread.settle;
      yield* allowRunWrites("running");

      assert.deepEqual(yield* thread.startEffect, { status: "failed", attempt_count: 5 });
      const failed = yield* thread.projection;
      assert.deepEqual(statusesOf(failed), allFailed);
      const [failure] = failureOf(failed);
      assert.equal(failure?.title, "Turn failed to start");
      assert.match(
        failure!.message,
        /^Houston gave up starting this turn after 5 attempts: The Houston server could not/,
      );

      yield* thread.acceptsFollowUp(provider);
    }),
  ),
);

it.effect("a give-up that cannot be saved is retried until the run ends", () =>
  run("gave-up-unsaved", (thread) =>
    Effect.gen(function* () {
      yield* thread.send("first");
      yield* failRunWrites(["running", "failed"]);
      yield* Effect.repeat(thread.attempt, { times: 4 });

      assert.deepEqual(yield* thread.startEffect, { status: "pending", attempt_count: 5 });
      assert.equal((yield* thread.projection).runs[0]?.status, "starting");

      yield* allowRunWrites("failed");
      yield* thread.settle;
      assert.deepEqual(yield* thread.startEffect, { status: "failed", attempt_count: 6 });
      assert.deepEqual(statusesOf(yield* thread.projection), allFailed);
    }),
  ),
);
