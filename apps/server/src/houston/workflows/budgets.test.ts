import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { usageOfAttempt, usageOfTurn, usageProblem } from "../../workflows/WorkflowAgentThreads.ts";
import {
  type AgentResult,
  type AgentUsage,
  WorkflowAgents,
} from "../../workflows/WorkflowAgents.ts";
import { agent } from "../../workflows/workflowAgent.ts";
import { workflow } from "../../workflows/workflow.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { fakeHouston, primitivesHarness } from "./primitives.testkit.ts";
import { threads } from "./threadsApi.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const used = (totalTokens: number): AgentUsage => ({
  status: "complete",
  inputTokens: totalTokens - 100,
  outputTokens: 100,
  totalTokens,
});

/** Agents that finish at once, each turn reporting what the test says it cost. */
const spending = (costs: Array<AgentUsage | undefined>) => {
  const started: Array<{ usageRequired: boolean | undefined; key: string }> = [];
  let turns = 0;
  return {
    started,
    service: WorkflowAgents.of({
      start: (input) =>
        Effect.sync(() => {
          started.push({ usageRequired: input.usageRequired, key: input.key });
          turns++;
          return { threadId: `thread-${turns}`, turnId: `turn-${turns}` };
        }),
      result: (turn) =>
        Effect.succeed<AgentResult>({
          ending: "completed",
          detail: "",
          reply: `done ${turn.turnId}`,
          ...(costs[Number(turn.turnId.slice(5)) - 1] === undefined
            ? {}
            : { usage: costs[Number(turn.turnId.slice(5)) - 1]! }),
        }),
      interrupt: () => Effect.succeed("ended" as const),
    }),
  };
};

const Steps = Schema.Struct({ steps: Schema.Number });
const working = (options: { stepBudget?: number; runBudget?: number }) =>
  workflow(
    "working",
    {
      version: 1,
      payload: Steps,
      returns: Schema.String,
      ...(options.runBudget === undefined ? {} : { budget: { tokens: options.runBudget } }),
    },
    Effect.fn(function* ({ steps }) {
      let last = "";
      let tokens = 0;
      for (let index = 0; index < steps; index++) {
        const done = yield* agent(`work-${index}`, {
          brief: "do it",
          project: "/home/me/app",
          ...(options.stepBudget === undefined ? {} : { budget: { tokens: options.stepBudget } }),
        });
        last = done.value;
        tokens += done.usage?.totalTokens ?? 0;
      }
      return `${last} (${tokens} tokens)`;
    }),
  );

const scenario = <A>(
  definition: ReturnType<typeof working>,
  agents: ReturnType<typeof spending>,
  steps: number,
  check: (run: {
    readonly status: string;
    readonly detail: string | null;
    readonly result?: unknown;
  }) => A,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const { boot } = yield* primitivesHarness({
        definitions: [definition],
        agents: agents.service,
      });
      return yield* Effect.orDie(
        boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start("working", { steps }, { idempotencyKey: "k" });
            const run = yield* workflows.waitFor(
              runId,
              (one) => one.status === "completed" || one.status === "paused",
            );
            return check(run);
          }),
        ),
      );
    }),
  );

it.effect("a step within its budget finishes, and says what its turn cost", () => {
  const agents = spending([used(4000)]);
  return scenario(working({ stepBudget: 10_000 }), agents, 1, (run) => {
    assert.equal(run.status, "completed");
    assert.equal(run.result, "done turn-1 (4000 tokens)");
    assert.deepStrictEqual(agents.started, [{ usageRequired: true, key: agents.started[0]!.key }]);
  });
});

it.effect("a step over its budget stops with the limit, the count and what it asked for", () => {
  const agents = spending([used(12_000)]);
  return scenario(working({ stepBudget: 10_000 }), agents, 1, (run) => {
    assert.equal(run.status, "paused");
    assert.include(run.detail ?? "", "used 12000 tokens");
    assert.include(run.detail ?? "", "step's budget of 10000");
    assert.include(run.detail ?? "", 'agent("work-0", { budget: { tokens: 10000 } })');
  });
});

it.effect("a workflow's budget is counted across its agent steps", () => {
  const agents = spending([used(6000), used(6000)]);
  return scenario(working({ runBudget: 10_000 }), agents, 2, (run) => {
    assert.equal(run.status, "paused");
    assert.include(run.detail ?? "", "used 12000 tokens");
    assert.include(run.detail ?? "", "workflow's budget of 10000");
  });
});

it.effect("a step is not started for a run that has spent its whole budget", () => {
  const agents = spending([used(6000), used(1)]);
  return scenario(working({ runBudget: 6000 }), agents, 2, (run) => {
    assert.equal(run.status, "paused");
    assert.include(run.detail ?? "", "has used 6000 tokens, which is its whole budget of 6000");
    assert.lengthOf(agents.started, 1, "the second agent was never started");
  });
});

it.effect(
  "a turn that dies after spending tokens counts them, so no retry starts past the budget",
  () => {
    let turns = 0;
    const started: Array<string> = [];
    const agents = WorkflowAgents.of({
      start: (input) =>
        Effect.sync(() => {
          started.push(input.key);
          turns++;
          return { threadId: `thread-${turns}`, turnId: `turn-${turns}` };
        }),
      result: () =>
        Effect.succeed<AgentResult>({
          ending: "failed",
          detail: "failed",
          reply: "",
          usage: used(25_000),
        }),
      interrupt: () => Effect.succeed("ended" as const),
    });
    return scenario(working({ stepBudget: 10_000 }), { started: [], service: agents }, 1, (run) => {
      assert.equal(run.status, "paused");
      assert.lengthOf(started, 1, "the retry was never started");
      assert.include(
        run.detail ?? "",
        "its turns have used 25000 tokens, which is its whole budget of 10000",
      );
    });
  },
);

it.effect("resuming a run does not fail an earlier step for what a later step spent", () => {
  const agents = spending([used(6000), used(6000)]);
  return inEnvironment(
    Effect.gen(function* () {
      const { boot } = yield* primitivesHarness({
        definitions: [working({ runBudget: 10_000 })],
        agents: agents.service,
      });
      yield* Effect.orDie(
        boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start(
              "working",
              { steps: 2 },
              { idempotencyKey: "resume" },
            );
            const paused = (one: { readonly status: string }) => one.status === "paused";
            const first = yield* workflows.waitFor(runId, paused);
            assert.include(first.detail ?? "", "used 12000 tokens");
            yield* workflows.resume(runId);
            const second = yield* workflows.waitFor(runId, (one) => paused(one) && one !== first);
            const { steps } = yield* workflows.get(runId);
            const byName = new Map(steps.map((step) => [step.name, step.status]));
            assert.equal(
              byName.get("work-0"),
              "completed",
              `steps: ${JSON.stringify([...byName])}`,
            );
            // The step that spent the tokens is the one that stops, and it says so again.
            assert.include(second.detail ?? "", "work-1");
            assert.notInclude(second.detail ?? "", "work-0");
          }),
        ),
      );
    }),
  );
});

it.effect("a step that has spent its own budget is not asked for a corrected result", () => {
  const started: Array<string> = [];
  const agents = WorkflowAgents.of({
    start: (input) =>
      Effect.sync(() => {
        started.push(input.key);
        return { threadId: "thread-1", turnId: `turn-${started.length}` };
      }),
    // Within the budget to the token, with a result the step's own schema refuses.
    result: () =>
      Effect.succeed<AgentResult>({
        ending: "completed",
        detail: "",
        reply: "done",
        output: { n: "not a number" },
        usage: used(10_000),
      }),
    interrupt: () => Effect.succeed("ended" as const),
  });
  const fitting = workflow(
    "fitting",
    { version: 1, payload: Schema.Struct({}), returns: Schema.Number },
    Effect.fn(function* () {
      const done = yield* agent("fit", {
        brief: "do it",
        project: "/home/me/app",
        returns: Schema.Struct({ n: Schema.Number }),
        budget: { tokens: 10_000 },
      });
      return done.value.n;
    }),
  );
  return inEnvironment(
    Effect.gen(function* () {
      const { boot } = yield* primitivesHarness({ definitions: [fitting], agents });
      yield* Effect.orDie(
        boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start("fitting", {}, { idempotencyKey: "k" });
            const run = yield* workflows.waitFor(runId, (one) => one.status === "paused");
            assert.lengthOf(started, 1, "the correction was never started");
            assert.include(
              run.detail ?? "",
              "its turns have used 10000 tokens, which is its whole budget of 10000",
            );
            assert.include(run.detail ?? "", 'agent("fit", { budget: { tokens: 10000 } })');
          }),
        ),
      );
    }),
  );
});

it.effect("a turn that reports no usage cannot be held to a budget", () => {
  const agents = spending([{ status: "unavailable", totalTokens: 0 }]);
  return scenario(working({ stepBudget: 10_000 }), agents, 1, (run) => {
    assert.equal(run.status, "paused");
    assert.include(run.detail ?? "", "reported no token usage");
    assert.include(run.detail ?? "", "step: 10000 tokens");
  });
});

it.effect("without a budget nothing is asked of the provider's usage", () => {
  const agents = spending([undefined]);
  return scenario(working({}), agents, 1, (run) => {
    assert.equal(run.status, "completed");
    assert.equal(agents.started[0]?.usageRequired, false);
  });
});

it.effect("a provider that reports no usage is refused a budget, naming it and what it lacks", () =>
  Effect.sync(() => {
    const provider = (driver: string, instanceId: string) =>
      ({ driver, instanceId, displayName: undefined }) as never;
    assert.isUndefined(usageProblem("codex", [provider("codex", "codex")]));
    assert.isUndefined(usageProblem("claude", [provider("claudeAgent", "claude")]));
    // Every driver whose adapter records a turn's usage is let through.
    for (const driver of ["opencode", "muse", "antigravity"]) {
      assert.isUndefined(usageProblem(driver, [provider(driver, driver)]), driver);
    }
    const refused = usageProblem("cursor", [provider("cursor", "cursor")]);
    assert.include(refused ?? "", "Provider cursor (cursor) does not report token usage per turn");
    assert.include(
      refused ?? "",
      "Providers that report it: codex, claudeAgent, opencode, muse, antigravity",
    );
  }),
);

it.effect("a provider turn's recorded usage reads as complete, partial or unavailable", () =>
  Effect.sync(() => {
    const read = (turnTokenUsage: unknown) => usageOfTurn({ turnTokenUsage });
    assert.deepStrictEqual(
      read({ usageStatus: "complete", inputTokens: 900, outputTokens: 100, hasSubagents: false }),
      { status: "complete", inputTokens: 900, outputTokens: 100, totalTokens: 1000 },
    );
    // Helpers have turns of their own, which these figures leave out.
    assert.equal(
      read({ usageStatus: "complete", inputTokens: 9, outputTokens: 1, hasSubagents: true }).status,
      "partial",
    );
    assert.deepStrictEqual(read({ usageStatus: "partial", outputTokens: 7, hasSubagents: false }), {
      status: "partial",
      outputTokens: 7,
      totalTokens: 7,
    });
    assert.deepStrictEqual(read({ usageStatus: "unavailable", hasSubagents: false }), {
      status: "unavailable",
      totalTokens: 0,
    });
    assert.deepStrictEqual(usageOfTurn(undefined), { status: "unavailable", totalTokens: 0 });
  }),
);

it.effect("an attempt's usage adds up all its provider turns, and only its own", () =>
  Effect.sync(() => {
    const turn = (runAttemptId: string, input: number, output: number, hasSubagents = false) => ({
      runAttemptId,
      turnTokenUsage: {
        usageStatus: "complete",
        inputTokens: input,
        outputTokens: output,
        hasSubagents,
      },
    });
    const turns = [turn("a1", 900, 100), turn("a1", 400, 50), turn("a2", 5000, 500)];
    assert.deepStrictEqual(usageOfAttempt(turns, "a1"), {
      status: "complete",
      inputTokens: 1300,
      outputTokens: 150,
      totalTokens: 1450,
    });
    // A turn that reported nothing leaves the sum a floor, not complete.
    const silent = { runAttemptId: "a1", turnTokenUsage: { usageStatus: "unavailable" } };
    assert.deepStrictEqual(usageOfAttempt([turn("a1", 10, 5), silent], "a1"), {
      status: "partial",
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
    // Helpers a turn started have turns of their own that these figures leave out.
    assert.equal(
      usageOfAttempt([turn("a1", 10, 5, true), turn("a1", 1, 1)], "a1").status,
      "partial",
    );
    assert.deepStrictEqual(usageOfAttempt([silent], "a1"), {
      status: "unavailable",
      totalTokens: 0,
    });
    assert.deepStrictEqual(usageOfAttempt(turns, "missing"), {
      status: "unavailable",
      totalTokens: 0,
    });
  }),
);

/** An agent step that costs `cost` tokens, then a message to the thread it started. */
const nudging = (budget: number) =>
  workflow(
    "nudging",
    { version: 1, payload: Schema.Struct({}), returns: Schema.String, budget: { tokens: budget } },
    Effect.fn(function* () {
      const done = yield* agent("work", { brief: "do it", project: "/home/me/app" });
      yield* threads.send("nudge", done.thread, "keep going");
      return "sent";
    }),
  );

const nudged = <A>(
  budget: number,
  costs: Array<AgentUsage | undefined>,
  turn: AgentUsage | undefined,
  check: (run: { readonly status: string; readonly detail: string | null }, sent: number) => A,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      if (turn !== undefined) houston.turnUsages.set("run-1", turn);
      const { boot } = yield* primitivesHarness({
        definitions: [nudging(budget)],
        agents: spending(costs).service,
        houston,
      });
      return yield* Effect.orDie(
        boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start("nudging", {}, { idempotencyKey: "n" });
            const run = yield* workflows.waitFor(
              runId,
              (one) => one.status === "completed" || one.status === "paused",
            );
            return check(run, houston.sent.length);
          }),
        ),
      );
    }),
  );

it.effect("a message to the run's own thread counts the turn it starts against the budget", () =>
  nudged(10_000, [used(4000)], used(4000), (run, sent) => {
    assert.equal(run.status, "completed", run.detail ?? "");
    assert.equal(sent, 1);
  }),
);

it.effect("a message whose turn takes the run over its budget stops the step", () =>
  nudged(10_000, [used(6000)], used(6000), (run, sent) => {
    assert.equal(run.status, "paused");
    assert.equal(sent, 1, "the turn had started before it could be counted");
    assert.include(run.detail ?? "", "used 12000 tokens");
    assert.include(run.detail ?? "", "workflow's budget of 10000");
    assert.include(run.detail ?? "", 'step "nudge"');
  }),
);

it.effect("a message to the run's own thread is refused once the budget is spent", () =>
  nudged(6000, [used(6000)], used(1), (run, sent) => {
    assert.equal(run.status, "paused");
    assert.equal(sent, 0);
    assert.include(run.detail ?? "", "has used 6000 tokens, which is its whole budget of 6000");
    assert.include(run.detail ?? "", "would start another turn");
  }),
);

it.effect("a message whose turn reports no usage cannot be held to the budget", () =>
  nudged(10_000, [used(4000)], undefined, (run) => {
    assert.equal(run.status, "paused");
    assert.include(run.detail ?? "", "reported no token usage");
    assert.include(run.detail ?? "", "10000 tokens");
  }),
);
