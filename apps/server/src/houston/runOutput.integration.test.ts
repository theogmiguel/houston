import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { messageOf, run, schema } from "./runOutput.testkit.ts";
import { RUN_OUTPUT_MAX_REJECTIONS } from "./runOutput.ts";

it.effect("a run asked for a result keeps its schema and tells the agent how to return it", () =>
  run("run-output-prompt", (thread, provider) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review the change", schema);

      assert.deepEqual(running.runs[0]?.outputSchema, schema);
      assert.equal(provider.accepted.length, 1);
      const prompt = provider.accepted[0]!;
      assert.isTrue(prompt.startsWith("Review the change"));
      assert.include(prompt, "houston_submit_output");
      assert.include(prompt, JSON.stringify(schema));
    }),
  ),
);

it.effect("a run that was not asked for a result gets no instructions", () =>
  run("run-output-plain", (thread, provider) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review the change");

      assert.isUndefined(running.runs[0]?.outputSchema);
      assert.deepEqual(provider.accepted, ["Review the change"]);
    }),
  ),
);

it.effect("a provider that cannot call MCP tools is refused by name, and no run is created", () =>
  run(
    "run-output-refused",
    (thread, provider) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(thread.send("Review", { outputSchema: schema }));
        const text = messageOf(error);
        assert.include(text, "Provider codex");
        assert.include(text, "supportsMcpTools");
        assert.deepEqual((yield* thread.projection).runs, []);
        assert.deepEqual(provider.accepted, []);
      }),
    { supportsMcpTools: false },
  ),
);

it.effect("a provider command cannot be asked for a result", () =>
  run("run-output-command", (thread) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(thread.send("/compact", { outputSchema: schema }));
      assert.include(messageOf(error), "/compact");
      assert.deepEqual((yield* thread.projection).runs, []);
    }),
  ),
);

it.effect("a schema that cannot be used is refused with the reason", () =>
  run("run-output-bad-schema", (thread) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        thread.send("Review", { outputSchema: { $ref: "#/$defs/Missing" } }),
      );
      assert.include(messageOf(error), "not a usable JSON Schema");
      assert.deepEqual((yield* thread.projection).runs, []);
    }),
  ),
);

it.effect("a message asking for a result queues behind a running turn instead of steering it", () =>
  run("run-output-queue", (thread) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("first");
      yield* thread.send("second", {
        outputSchema: schema,
        dispatchMode: { type: "steer_active", targetRunId: running.runs[0]!.id },
      });

      const projection = yield* thread.projection;
      const second = projection.runs.find((candidate) => candidate.ordinal === 2);
      assert.equal(second?.status, "queued");
      assert.deepEqual(second?.outputSchema, schema);
    }),
  ),
);

it.effect("a submission is stored on the run, once", () =>
  run("run-output-submit", (thread) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review", schema);
      const runId = running.runs[0]!.id;

      yield* thread.submit(runId, { verdict: "merge" }, "first");
      const stored = (yield* thread.projection).runs[0]!;
      assert.deepEqual(stored.output?.value, { verdict: "merge" });

      const again = yield* Effect.flip(thread.submit(runId, { verdict: "fix" }, "second"));
      assert.include(messageOf(again), "already has its result");
      assert.deepEqual((yield* thread.projection).runs[0]!.output?.value, { verdict: "merge" });
    }),
  ),
);

it.effect("a run that was not asked for a result takes no submission", () =>
  run("run-output-unasked", (thread) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review");
      const error = yield* Effect.flip(
        thread.submit(running.runs[0]!.id, { verdict: "merge" }, "unasked"),
      );
      assert.include(messageOf(error), "was not asked for a result");
      assert.isUndefined((yield* thread.projection).runs[0]!.output);
    }),
  ),
);

it.effect(
  "rejected submissions are counted, and the run records an error that names the limit once they are used up",
  () =>
    run("run-output-limit", (thread) =>
      Effect.gen(function* () {
        const running = yield* thread.startRunning("Review", schema);
        const runId = running.runs[0]!.id;

        for (let attempt = 1; attempt < RUN_OUTPUT_MAX_REJECTIONS; attempt += 1) {
          yield* thread.reject(runId, `attempt-${attempt}`);
          const counted = (yield* thread.projection).runs[0]!;
          assert.equal(counted.outputRejections, attempt);
          assert.isUndefined(counted.outputError);
        }

        yield* thread.reject(runId, "last");
        const exhausted = (yield* thread.projection).runs[0]!;
        assert.equal(exhausted.outputRejections, RUN_OUTPUT_MAX_REJECTIONS);
        assert.equal(exhausted.outputError?.limit, RUN_OUTPUT_MAX_REJECTIONS);
        assert.equal(exhausted.outputError?.rejections, RUN_OUTPUT_MAX_REJECTIONS);
        assert.include(
          exhausted.outputError?.message ?? "",
          `limit of ${RUN_OUTPUT_MAX_REJECTIONS}`,
        );
        assert.include(exhausted.outputError?.message ?? "", "(last)");

        const after = yield* Effect.flip(thread.submit(runId, { verdict: "merge" }, "late"));
        assert.include(messageOf(after), "takes no more submissions");
        assert.isUndefined((yield* thread.projection).runs[0]!.output);
      }),
    ),
);
