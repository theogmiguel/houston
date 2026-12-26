import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@houston-app/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AccountLimitHoldWorker from "./AccountLimitHoldWorker.ts";
import { LimitWindowRegistry, type LimitWindowRecord } from "./LimitWindowRegistry.ts";

const nowMs = Date.parse("2026-10-19T12:00:00.000Z");
const threadId = ThreadId.make("thread:no-reset");
const instanceId = ProviderInstanceId.make("codex");
const at = (offset: number) => DateTime.formatIso(DateTime.makeUnsafe(nowMs + offset));

const held = (id: string, startOrigin: "user" | "automatic") => ({
  id: RunId.make(id),
  threadId,
  status: "queued",
  queueHeld: true,
  startOrigin,
  queueHeldReason: { kind: "usage_limit", message: "held", providerInstanceId: instanceId },
  modelSelection: { instanceId, model: "gpt-5.4" },
});

it.effect("a limit with no known reset tests with automatic work, never a typed message", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const commands: OrchestrationV2ServerCommand[] = [];
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const restReleased = yield* Deferred.make<void>();
    let sweep: Effect.Effect<void> = Effect.void;
    const window: LimitWindowRecord = {
      providerInstanceId: instanceId,
      scope: "*",
      resetAt: null,
      observedAt: at(-20 * 60_000),
      testAttempt: 0,
      nextTestAt: at(-5 * 60_000),
    };
    const layer = AccountLimitHoldWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(_name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweep = work.pipe(Effect.provideContext(context), Effect.orDie);
              }),
          }),
          Layer.mock(LimitWindowRegistry)({
            list: Effect.succeed([window]),
            read: () => Effect.succeed([window]),
            recordTestAttempt: () => Effect.succeed(null),
            clear: () => Effect.void,
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([]),
            refreshInstance: () => Effect.succeed([]),
            streamChanges: Stream.never,
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getHeldQueuedRuns: () =>
              Effect.succeed([
                held("run:typed", "user"),
                held("run:result", "automatic"),
                held("run:task", "automatic"),
              ] as never),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                commands.push(command);
                return { sequence: commands.length, storedEvents: [] };
              }).pipe(
                Effect.tap(() =>
                  commands.length === 3 ? Deferred.succeed(restReleased, undefined) : Effect.void,
                ),
              ) as never,
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.fromQueue(events) }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              snoozeLimitedThreads: false,
              holdUnlimitedThreads: true,
            } as never),
          }),
        ),
      ),
    );
    const released = () => commands.map((command) => (command as { runId: RunId }).runId);

    yield* Effect.gen(function* () {
      yield* sweep;
      assert.deepEqual(released(), ["run:result"]);

      // The test succeeded: the rest of the automatic work follows, the typed message still waits.
      yield* Queue.offer(events, {
        type: "run.updated",
        payload: { id: "run:result", status: "completed" },
      } as never);
      yield* Deferred.await(restReleased);
      assert.deepEqual(released(), ["run:result", "run:result", "run:task"]);
    }).pipe(Effect.provide(layer));
  }),
);
