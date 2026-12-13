import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { wait, workflow } from "../../workflows/workflow.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { primitivesHarness } from "./primitives.testkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const at = (iso: string) => Date.parse(iso);

const patient = workflow(
  "patient",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  Effect.fn(function* () {
    const answered = yield* wait("answer", { returns: Schema.String, timeout: "1 hour" });
    return Option.getOrElse(answered, () => "timed out");
  }),
);

/** The server is stopped while the clock moves, as it is when a machine sleeps or is set right. */
const jumping = (
  times: ReadonlyArray<string>,
  finishes: (runs: ReadonlyArray<string | null>) => void,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const { boot, clock } = yield* primitivesHarness({ definitions: [patient] });
      yield* clock.close;
      yield* TestClock.setTime(at("2026-01-01T12:00:00Z"));
      const runId = yield* Effect.orDie(
        boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const started = yield* workflows.start("patient", {}, { idempotencyKey: "p" });
            yield* workflows.waitFor(started.runId, (run) => run.status === "waiting");
            return started.runId;
          }),
        ),
      );
      const seen: Array<string | null> = [];
      for (const time of times) {
        yield* TestClock.setTime(at(time));
        yield* Effect.orDie(
          boot(
            Effect.gen(function* () {
              const workflows = yield* Workflows.Workflows;
              yield* workflows.sweep;
              yield* Effect.yieldNow;
              const run = (yield* workflows.get(runId)).run;
              seen.push(run.status === "completed" ? String(run.result) : null);
            }),
          ),
        );
      }
      finishes(seen);
    }),
  );

it.effect("a timeout still ends its wait, once, after the clock is set back and then forward", () =>
  jumping(
    [
      "2026-01-01T12:30:00Z",
      // Set back across the moment the wait opened, as after a bad clock was corrected.
      "2026-01-01T08:00:00Z",
      "2026-01-01T12:59:00Z",
      "2026-01-01T13:01:00Z",
      "2026-01-01T13:02:00Z",
    ],
    (seen) => {
      assert.deepStrictEqual(seen, [null, null, null, "timed out", "timed out"]);
    },
  ),
);

it.effect("a clock set far forward ends the wait at its next sweep, not before the deadline", () =>
  jumping(["2026-01-01T12:59:59Z", "2026-02-01T00:00:00Z"], (seen) => {
    assert.deepStrictEqual(seen, [null, "timed out"]);
  }),
);
