import {
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Command,
} from "@houston-app/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";

const nowMs = Date.parse("2026-10-19T12:00:00.000Z");
const threadId = ThreadId.make("thread:reset-release");
const runId = RunId.make("run:reset-release");

it.effect.each([
  { name: "the account-wide hold", autoResume: false, holdUnlimited: true, dismissed: false },
  { name: "auto-resume", autoResume: true, holdUnlimited: false, dismissed: false },
  { name: "auto-resume, cancelled", autoResume: true, holdUnlimited: false, dismissed: true },
])("releases due held starts in queue order with only $name", (option) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const commands: OrchestrationV2ServerCommand[] = [];
    const sweeps = new Map<string, Effect.Effect<void>>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([]),
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getHeldQueuedRuns: () =>
              Effect.succeed(
                // Stored by ordinal; the user moved the later message to the front.
                [2, 1].map((queuePosition, index) => ({
                  id: RunId.make(`${runId}:${queuePosition}`),
                  threadId,
                  ordinal: index + 2,
                  queuePosition,
                  status: "queued",
                  queueHeld: true,
                  queueHeldReason: {
                    kind: "usage_limit",
                    message: "held",
                    providerInstanceId: "codex",
                    releaseAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - 1_000)),
                  },
                  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
                })) as never,
              ),
            getThreadShell: () =>
              Effect.succeed({
                // The continuation completed, unless auto-resume was cancelled instead.
                lastErrorClass: option.autoResume && !option.dismissed ? null : "usage_limit",
                limitRecovery: { autoResume: option.autoResume && !option.dismissed },
                usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - 1_000)),
              } as never),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                commands.push(command);
                return { sequence: commands.length, storedEvents: [] };
              }) as never,
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: option.autoResume,
              snoozeLimitedThreads: false,
              holdUnlimitedThreads: option.holdUnlimited,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      yield* sweeps.get("usage-limit-recovery")!;
      assert.deepEqual(
        commands.map((command) => (command as { runId: RunId }).runId),
        option.dismissed ? [] : [`${runId}:1`, `${runId}:2`],
      );
      assert.isTrue(commands.every((command) => command.type === "queued-run.release"));
      // A second sweep is a new command, not a replay of the first receipt.
      yield* TestClock.adjust("1 millis");
      yield* sweeps.get("usage-limit-recovery")!;
      assert.equal(new Set(commands.map((command) => command.commandId)).size, commands.length);
      assert.lengthOf(commands, option.dismissed ? 0 : 4);
    }).pipe(Effect.provide(layer));
  }),
);

const hour = 60 * 60 * 1000;

it.effect.each([
  { name: "Stop", autoResume: false, snooze: false, age: hour, released: ["automatic"] },
  { name: "hold", autoResume: false, snooze: true, age: hour, released: ["automatic", "user"] },
  { name: "resume", autoResume: true, snooze: true, age: hour, released: ["automatic", "user"] },
  {
    name: "hold, a day late",
    autoResume: false,
    snooze: true,
    age: 25 * hour,
    released: ["automatic"],
  },
])("releases typed messages only while the setting is $name", (option) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const released: string[] = [];
    const sweeps = new Map<string, Effect.Effect<void>>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([]),
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getHeldQueuedRuns: () =>
              Effect.succeed(
                (["user", "automatic"] as const).map((startOrigin, index) => ({
                  id: RunId.make(startOrigin),
                  threadId,
                  ordinal: index + 2,
                  queuePosition: index + 1,
                  status: "queued",
                  startOrigin,
                  queueHeld: true,
                  queueHeldReason: {
                    kind: "usage_limit",
                    message: "held",
                    providerInstanceId: "codex",
                    releaseAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - option.age)),
                  },
                  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
                })) as never,
              ),
            getThreadShell: () => Effect.succeed({ lastErrorClass: null } as never),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                released.push((command as { runId: RunId }).runId);
                return { sequence: released.length, storedEvents: [] };
              }) as never,
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: option.autoResume,
              snoozeLimitedThreads: option.snooze,
              // "Also hold threads that have not hit the limit" alone releases automatic work.
              holdUnlimitedThreads: true,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      yield* sweeps.get("usage-limit-recovery")!;
      assert.deepEqual(released.toSorted(), option.released);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a refused release holds back the thread's later messages", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const attempted: string[] = [];
    const sweeps = new Map<string, Effect.Effect<void>>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([]),
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getHeldQueuedRuns: () =>
              Effect.succeed(
                [1, 2].map((queuePosition) => ({
                  id: RunId.make(`${runId}:${queuePosition}`),
                  threadId,
                  ordinal: queuePosition + 1,
                  queuePosition,
                  status: "queued",
                  queueHeld: true,
                  queueHeldReason: {
                    kind: "usage_limit",
                    message: "held",
                    providerInstanceId: "codex",
                    releaseAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - 1_000)),
                  },
                  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
                })) as never,
              ),
            getThreadShell: () => Effect.succeed({ lastErrorClass: null } as never),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Effect.suspend(() => {
                attempted.push((command as { runId: RunId }).runId);
                return Effect.die("refused");
              }),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: true,
              holdUnlimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      yield* sweeps.get("usage-limit-recovery")!;
      assert.deepEqual(attempted, [`${runId}:1`]);
    }).pipe(Effect.provide(layer));
  }),
);

// Criterion 13's resume half: a child armed for its reported reset still gets its
// usage-limit continuation dispatch at the reset (its provider session having been
// released while it waited changes nothing the worker dispatches on).
it.effect("dispatches the usage-limit continuation for an armed child past its reset", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const commands: OrchestrationV2ServerCommand[] = [];
    const sweeps = new Map<string, Effect.Effect<void>>();
    const resetAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 60_000));
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Effect.succeed([
                {
                  id: threadId,
                  status: "failed",
                  lastErrorClass: "usage_limit",
                  usageLimitResetAt: resetAt,
                  latestRunId: runId,
                  latestRunCompletedAt: DateTime.makeUnsafe(nowMs - 2 * 60 * 60 * 1000),
                  updatedAt: DateTime.makeUnsafe(nowMs - 2 * 60 * 60 * 1000),
                  archivedAt: null,
                  settledOverride: null,
                  pendingRuntimeRequest: null,
                  limitRecovery: { runId, resetAt, autoResume: true, snooze: false },
                  snoozedUntil: null,
                },
              ]) as never,
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
            getRecoveryThreadIds: () => Effect.succeed([]),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                commands.push(command);
                return { sequence: commands.length, storedEvents: [] };
              }) as never,
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
              holdUnlimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      yield* sweeps.get("usage-limit-recovery")!;
      assert.lengthOf(commands, 1);
      const command = commands[0] as OrchestrationV2Command;
      assert.equal(command.type, "message.dispatch");
      assert.equal(
        (command as { usageLimitContinuationOfRunId?: RunId }).usageLimitContinuationOfRunId,
        runId,
        "the resume continues the limited run in place",
      );
    }).pipe(Effect.provide(layer));
  }),
);
