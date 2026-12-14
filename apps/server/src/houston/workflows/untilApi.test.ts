import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { type WorkflowRun } from "../../workflows/WorkflowStore.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { workflow } from "../../workflows/workflow.ts";
import { primitivesHarness } from "./primitives.testkit.ts";
import { until } from "./untilApi.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const Payload = Schema.Struct({
  foundAt: Schema.Number,
  timeout: Schema.optional(Schema.Literal("10 minutes")),
  maxProbes: Schema.Number,
});

/** A poll over a counter the test owns: the probe finds something on its `foundAt`th call. */
const polling = (probes: { calls: number }) =>
  workflow(
    "polling",
    { version: 1, payload: Payload, returns: Schema.String },
    Effect.fn(function* ({ foundAt, timeout, maxProbes }) {
      const found = yield* until(
        "poll",
        Effect.sync(() => {
          probes.calls++;
          return probes.calls >= foundAt
            ? Option.some(`found on call ${probes.calls}`)
            : Option.none();
        }),
        {
          returns: Schema.String,
          every: "1 minute",
          maxProbes,
          ...(timeout === undefined ? {} : { timeout }),
        },
      );
      return Option.getOrElse(found, () => "gave up");
    }),
  );

const ended = (run: WorkflowRun) => run.status === "completed";

const start = <E>(
  probes: { calls: number },
  payload: typeof Payload.Type,
  check: (workflows: Workflows.Workflows["Service"], runId: string) => Effect.Effect<void, E>,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const definition = polling(probes);
      const { boot } = yield* primitivesHarness({ definitions: [definition] });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, payload, {
            idempotencyKey: "k",
          });
          yield* check(workflows, runId);
        }),
      );
    }),
  );

it.effect("a poll ends with what its probe found, and lists as one step", () => {
  const probes = { calls: 0 };
  return start(probes, { foundAt: 3, maxProbes: 10 }, (workflows, runId) =>
    Effect.gen(function* () {
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "found on call 3");
      assert.equal(probes.calls, 3);
      const { steps } = yield* workflows.get(runId);
      assert.deepStrictEqual(
        steps.map((one) => one.name),
        ["poll"],
      );
    }),
  );
});

it.effect("a poll that finds nothing gives nothing at its timeout", () => {
  const probes = { calls: 0 };
  return start(
    probes,
    { foundAt: 1000, timeout: "10 minutes", maxProbes: 20 },
    (workflows, runId) =>
      Effect.gen(function* () {
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "gave up");
        assert.isAtMost(probes.calls, 11);
        assert.isAtLeast(probes.calls, 10);
      }),
  );
});

it.effect(
  "a poll that reaches maxProbes pauses the run, naming the limit, the count and the request",
  () => {
    const probes = { calls: 0 };
    return start(probes, { foundAt: 1000, maxProbes: 3 }, (workflows, runId) =>
      Effect.gen(function* () {
        const paused = yield* workflows.waitFor(runId, (run) => run.status === "paused");
        assert.equal(probes.calls, 3);
        const detail = paused.detail ?? "";
        assert.include(detail, "made 3 probes");
        assert.include(detail, "maxProbes gave it (3)");
        assert.include(detail, "one every 1m");
      }),
    );
  },
);

it.effect("a poll that cannot finish its timeout within maxProbes is refused when called", () =>
  Effect.sync(() => {
    const call = (options: object) => () =>
      until("p", Effect.succeed(Option.none<string>()), {
        returns: Schema.String,
        ...options,
      } as never);
    assert.throws(
      call({ every: "1 minute", timeout: "1 hour", maxProbes: 10 }),
      /up to 61 probes, but maxProbes allows 10/,
    );
    // Probes at 0, 3, 6 and 9 seconds, and one more when the 10 seconds arrive.
    assert.throws(
      call({ every: "3 seconds", timeout: "10 seconds", maxProbes: 4 }),
      /up to 5 probes, but maxProbes allows 4/,
    );
    assert.doesNotThrow(call({ every: "3 seconds", timeout: "10 seconds", maxProbes: 5 }));
    assert.doesNotThrow(call({ every: "3 seconds", timeout: "9 seconds", maxProbes: 4 }));
    assert.throws(call({ every: "1 minute" }), /needs maxProbes.*got undefined/);
    assert.throws(call({ every: "100 millis", maxProbes: 5 }), /at least 1s between probes/);
    assert.throws(call({ every: "1 minute", maxProbes: 0 }), /got 0/);
    assert.throws(
      call({ every: "1 hour", maxProbes: 10_001 }),
      /maxProbes 10001, above the 10000 probes a poll may make/,
    );
    assert.throws(call({ every: "1 minute", maxProbes: 5, retries: 2 }), /does not take `retries`/);
  }),
);

it.effect("a probe that finds null has found something, and ends the poll", () =>
  inEnvironment(
    Effect.gen(function* () {
      const calls = { count: 0 };
      const nullable = workflow(
        "nullable",
        { version: 1, payload: Schema.Struct({}), returns: Schema.String },
        Effect.fn(function* () {
          const found = yield* until(
            "poll",
            Effect.sync(() => {
              calls.count++;
              return Option.some<string | null>(null);
            }),
            {
              returns: Schema.NullOr(Schema.String),
              every: "1 minute",
              timeout: "10 minutes",
              maxProbes: 20,
            },
          );
          return Option.isSome(found) ? `found ${String(found.value)}` : "gave up";
        }),
      );
      const { boot } = yield* primitivesHarness({ definitions: [nullable] });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start("nullable", {}, { idempotencyKey: "n" });
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "found null");
          assert.equal(calls.count, 1);
        }),
      );
    }),
  ),
);

it.effect(
  "a restart in the middle of a poll carries on without asking again what it had asked",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const probes = { calls: 0 };
        const definition = polling(probes);
        const { boot, clock } = yield* primitivesHarness({ definitions: [definition] });
        const runId = yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start(
              definition.name,
              { foundAt: 4, maxProbes: 10 },
              { idempotencyKey: "r" },
            );
            yield* workflows.waitFor(runId, () => probes.calls >= 2);
            yield* clock.close;
            return runId;
          }),
        );
        const before = probes.calls;
        yield* clock.open;
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const done = yield* workflows.waitFor(runId, ended);
            assert.equal(done.result, "found on call 4");
          }),
        );
        assert.equal(probes.calls, 4, `probes before the restart were ${before}; none repeated`);
      }),
    ),
);

it.effect(
  "a timeout shorter than the interval ends the poll at the timeout, not an interval later",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const calls = { count: 0 };
        const impatient = workflow(
          "impatient",
          { version: 1, payload: Schema.Struct({}), returns: Schema.String },
          Effect.fn(function* () {
            const found = yield* until(
              "poll",
              Effect.sync(() => {
                calls.count++;
                return Option.none<string>();
              }),
              { returns: Schema.String, every: "1 hour", timeout: "5 minutes", maxProbes: 3 },
            );
            return Option.getOrElse(found, () => "gave up");
          }),
        );
        const { boot, clock } = yield* primitivesHarness({ definitions: [impatient] });
        yield* clock.close;
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start("impatient", {}, { idempotencyKey: "i" });
            yield* workflows.waitFor(runId, () => calls.count >= 1);
            // Five minutes and a little: far short of the hour the interval asks for.
            yield* TestClock.adjust("301 seconds");
            const done = yield* workflows.waitFor(runId, ended);
            assert.equal(done.result, "gave up");
            assert.equal(calls.count, 2, "the first probe, and one more when the timeout arrived");
          }),
        );
      }),
    ),
);
