import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type AgentResult, WorkflowAgents } from "../../workflows/WorkflowAgents.ts";
import { agent } from "../../workflows/workflowAgent.ts";
import { wait, workflow } from "../../workflows/workflow.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { fakeHouston, primitivesHarness } from "./primitives.testkit.ts";
import { threads } from "./threadsApi.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const Nothing = Schema.Struct({});

const waiter = workflow(
  "waiter",
  { version: 1, payload: Schema.Struct({ b: Schema.String }), returns: Schema.String },
  Effect.fn(function* ({ b }) {
    yield* threads.wait("b-idle", { threadId: b }, { until: "idle" });
    yield* wait("go", { returns: Schema.String });
    return "done";
  }),
);

it.effect("a run records the thread that started it, and a run nothing started from has none", () =>
  inEnvironment(
    Effect.gen(function* () {
      const { boot } = yield* primitivesHarness({ definitions: [waiter] });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const fromThread = yield* workflows.start(
            "waiter",
            { b: "thread-b" },
            { idempotencyKey: "from-thread", originThreadId: "thread-author" },
          );
          const fromTrigger = yield* workflows.start(
            "waiter",
            { b: "thread-b" },
            { idempotencyKey: "from-trigger" },
          );
          const first = (yield* workflows.get(fromThread.runId)).run;
          const second = (yield* workflows.get(fromTrigger.runId)).run;
          assert.equal(first.originThreadId, "thread-author");
          assert.notProperty(second, "originThreadId");
          const listed = yield* workflows.list();
          assert.equal(
            listed.find((run) => run.runId === fromThread.runId)?.originThreadId,
            "thread-author",
          );
          // A second start under the same key is the same run, whoever asks.
          const again = yield* workflows.start(
            "waiter",
            { b: "thread-b" },
            { idempotencyKey: "from-thread", originThreadId: "thread-other" },
          );
          assert.equal(again.runId, fromThread.runId);
          assert.equal(
            (yield* workflows.get(fromThread.runId)).run.originThreadId,
            "thread-author",
          );
        }),
      );
    }),
  ),
);

it.effect("a step that waits says what it waits on", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      yield* houston.set("thread-b", []);
      const { boot } = yield* primitivesHarness({ definitions: [waiter], houston });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "waiter",
            { b: "thread-b" },
            { idempotencyKey: "kinds" },
          );
          yield* workflows.waitFor(
            runId,
            (run) => run.status === "waiting" && run.detail === "b-idle",
          );
          const onThread = (yield* workflows.get(runId)).steps;
          assert.deepStrictEqual(
            onThread.map((step) => [step.name, step.waitKind]),
            [["b-idle", "thread"]],
          );
          yield* houston.set("thread-b", ["idle"]);
          yield* workflows.waitFor(runId, (run) => run.status === "waiting" && run.detail === "go");
          const onSignal = (yield* workflows.get(runId)).steps;
          assert.deepStrictEqual(
            onSignal.map((step) => [step.name, step.waitKind]),
            [
              ["b-idle", "thread"],
              ["go", "signal"],
            ],
          );
        }),
      );
    }),
  ),
);

const spending = (tokens: number) =>
  WorkflowAgents.of({
    start: () => Effect.succeed({ threadId: "thread-1", turnId: "turn-1" }),
    result: () =>
      Effect.succeed<AgentResult>({
        ending: "completed",
        detail: "",
        reply: "ok",
        usage: {
          status: "complete",
          inputTokens: tokens - 100,
          outputTokens: 100,
          totalTokens: tokens,
        },
      }),
    interrupt: () => Effect.succeed("ended" as const),
  });

const working = (budget: number | undefined) =>
  workflow(
    "working",
    {
      version: 1,
      payload: Nothing,
      returns: Schema.String,
      ...(budget === undefined ? {} : { budget: { tokens: budget } }),
    },
    Effect.fn(function* () {
      return (yield* agent("work", { brief: "do it", project: "/home/me/app" })).value;
    }),
  );

// Turns are only counted when a budget asks for it, so a run without one reports no spend.
it.effect("a run says what its agents cost, against the budget its workflow set", () =>
  inEnvironment(
    Effect.gen(function* () {
      for (const budget of [10_000, undefined]) {
        const { boot } = yield* primitivesHarness({
          definitions: [working(budget)],
          agents: spending(4000),
        });
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start(
              "working",
              {},
              { idempotencyKey: `usage-${budget}` },
            );
            yield* workflows.waitFor(runId, (run) => run.status === "completed");
            assert.deepStrictEqual((yield* workflows.get(runId)).usage, {
              tokens: budget === undefined ? 0 : 4000,
              budget: budget ?? null,
            });
          }),
        );
      }
    }),
  ),
);
