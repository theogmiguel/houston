import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2RestartCancelledBackgroundWork,
  type OrchestrationV2Run,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import { writeLostBackgroundWork } from "./lostBackgroundWork.ts";

const threadId = ThreadId.make("thread:lost-background-work-unit");
const providerThreadId = ProviderThreadId.make("provider-thread:lost-background-work-unit");
const instanceId = ProviderInstanceId.make("codex");
const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`);

function run(input: {
  readonly id: string;
  readonly ordinal: number;
  readonly status: OrchestrationV2Run["status"];
  readonly requestedAt: DateTime.Utc;
  readonly restartContinuationOfRunId?: RunId;
  readonly restartCancelledBackgroundWork?: OrchestrationV2Run["restartCancelledBackgroundWork"];
}): OrchestrationV2Run {
  return {
    id: RunId.make(input.id),
    threadId,
    ordinal: input.ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5.4" },
    providerThreadId,
    userMessageId: MessageId.make(`message:${input.id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: input.status,
    requestedAt: input.requestedAt,
    startedAt: input.requestedAt,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.restartContinuationOfRunId === undefined
      ? {}
      : { restartContinuationOfRunId: input.restartContinuationOfRunId }),
    ...(input.restartCancelledBackgroundWork === undefined
      ? {}
      : { restartCancelledBackgroundWork: input.restartCancelledBackgroundWork }),
  };
}

const awaitedTask = { taskId: "awaited-sleep", kind: "command" as const, awaited: true as const };

const writeLoss = (input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly notAfter?: DateTime.Utc;
  readonly cause?: "idle_release" | "provider_exit" | "runtime_error";
  readonly cancelledWork?: ReadonlyArray<OrchestrationV2RestartCancelledBackgroundWork>;
}) => {
  const writes: Array<Parameters<EventSink.EventSinkV2Shape["writeWithEffects"]>[0]> = [];
  return Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    yield* writeLostBackgroundWork(
      {
        readRuns: () => Effect.succeed(input.runs),
        eventSink,
        allocateEventId: Effect.succeed(EventId.make("event:lost-background-work")),
      },
      {
        threadId,
        providerThreadId,
        ...(input.cancelledWork === undefined
          ? { tasks: [awaitedTask] }
          : { cancelledWork: input.cancelledWork }),
        cause: input.cause ?? "idle_release",
        ...(input.notAfter === undefined ? {} : { notAfter: input.notAfter }),
      },
    );
  }).pipe(
    Effect.provide(
      Layer.mock(EventSink.EventSinkV2)({
        writeWithEffects: (write) =>
          Effect.sync(() => {
            writes.push(write);
            return [];
          }),
      }),
    ),
    Effect.as(writes),
  );
};

it.effect("records the work on the run that existed at the release time", () =>
  Effect.gen(function* () {
    const released = run({ id: "released", ordinal: 1, status: "waiting", requestedAt: at(0) });
    const later = run({ id: "later", ordinal: 2, status: "waiting", requestedAt: at(10) });
    const writes = yield* writeLoss({ runs: [released, later], notAfter: at(5) });

    assert.lengthOf(writes, 1);
    assert.equal(writes[0]?.events[0]?.type, "run.background-work-cancelled");
    assert.equal(
      writes[0]?.events[0]?.type === "run.background-work-cancelled"
        ? writes[0].events[0].payload.runId
        : undefined,
      released.id,
      "a run the user requested after the release is not the run that lost the work",
    );
    assert.deepEqual(
      writes[0]?.effects.map((effect) => effect.commandId),
      [`command:provider-exit-continuation:${released.id}`],
    );
  }),
);

it.effect("queues no continuation for a run that is still active", () =>
  Effect.gen(function* () {
    const active = run({ id: "active", ordinal: 1, status: "running", requestedAt: at(0) });
    const writes = yield* writeLoss({ runs: [active] });

    assert.lengthOf(writes, 1);
    assert.equal(writes[0]?.events[0]?.type, "run.background-work-cancelled");
    assert.deepEqual(
      writes[0]?.effects,
      [],
      "a live turn continues itself; a queued continuation would race it",
    );
  }),
);

it.effect("queues the provider-exit continuation even for a run that still reads active", () =>
  Effect.gen(function* () {
    // A process exit lands after the turn result but before run finalization is projected, so
    // the run can still read running; the exit path keeps its earlier wake behaviour.
    const active = run({ id: "active", ordinal: 1, status: "running", requestedAt: at(0) });
    const writes = yield* writeLoss({ runs: [active], cause: "provider_exit" });

    assert.lengthOf(writes, 1);
    assert.deepEqual(
      writes[0]?.effects.map((effect) => effect.commandId),
      [`command:provider-exit-continuation:${active.id}`],
    );
  }),
);

it.effect("records unverified work with no continuation", () =>
  Effect.gen(function* () {
    const waiting = run({ id: "waiting", ordinal: 1, status: "waiting", requestedAt: at(0) });
    const writes = yield* writeLoss({
      runs: [waiting],
      cancelledWork: [
        {
          kind: "unverified",
          label: "Codex cannot report background work",
          id: "unverified:provider-thread:lost-background-work-unit",
        },
      ],
    });

    assert.lengthOf(writes, 1);
    assert.deepEqual(
      writes[0]?.events[0]?.type === "run.background-work-cancelled"
        ? writes[0].events[0].payload.restartCancelledBackgroundWork
        : undefined,
      [
        {
          kind: "unverified",
          label: "Codex cannot report background work",
          id: "unverified:provider-thread:lost-background-work-unit",
          cause: "idle_release",
        },
      ],
    );
    assert.deepEqual(writes[0]?.effects, [], "unverified work never wakes the agent");
  }),
);

it.effect("records a runtime-error loss and queues one continuation for an idle run", () =>
  Effect.gen(function* () {
    const idle = run({ id: "idle", ordinal: 1, status: "waiting", requestedAt: at(0) });
    const writes = yield* writeLoss({ runs: [idle], cause: "runtime_error" });

    assert.lengthOf(writes, 1);
    assert.deepEqual(
      writes[0]?.events[0]?.type === "run.background-work-cancelled"
        ? writes[0].events[0].payload.restartCancelledBackgroundWork
        : undefined,
      [
        {
          kind: "shell",
          label: "awaited-sleep",
          id: "awaited-sleep",
          awaited: true,
          cause: "runtime_error",
        },
      ],
    );
    assert.deepEqual(
      writes[0]?.effects.map((effect) => effect.commandId),
      [`command:provider-exit-continuation:${idle.id}`],
    );
  }),
);

it.effect("queues no continuation for a runtime-error loss on a failed run", () =>
  Effect.gen(function* () {
    const failed = run({ id: "failed", ordinal: 1, status: "failed", requestedAt: at(0) });
    const writes = yield* writeLoss({ runs: [failed], cause: "runtime_error" });

    assert.lengthOf(writes, 1, "the loss is still recorded");
    assert.deepEqual(writes[0]?.effects, [], "a failed run never wakes a continuation");
  }),
);

it.effect(
  "queues no second continuation when a runtime-error continuation's runtime also errors",
  () =>
    Effect.gen(function* () {
      const source = run({
        id: "source",
        ordinal: 1,
        status: "waiting",
        requestedAt: at(0),
        restartCancelledBackgroundWork: [
          { kind: "subagent", label: "first sleeper", id: "first-sleep", cause: "runtime_error" },
        ],
      });
      const continuation = run({
        id: "continuation",
        ordinal: 2,
        status: "waiting",
        requestedAt: at(10),
        restartContinuationOfRunId: source.id,
      });
      const writes = yield* writeLoss({ runs: [source, continuation], cause: "runtime_error" });

      assert.lengthOf(writes, 1, "the continuation's own loss is still recorded");
      assert.equal(
        writes[0]?.events[0]?.type === "run.background-work-cancelled"
          ? writes[0].events[0].payload.runId
          : undefined,
        continuation.id,
      );
      assert.deepEqual(writes[0]?.effects, [], "one wake per user message");
    }),
);

it.effect("writes nothing when every run was requested after the release", () =>
  Effect.gen(function* () {
    const later = run({ id: "later", ordinal: 1, status: "waiting", requestedAt: at(10) });
    assert.deepEqual(yield* writeLoss({ runs: [later], notAfter: at(5) }), []);
  }),
);
