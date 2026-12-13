import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { usageOfTurn, usageProblem } from "../../workflows/WorkflowAgentThreads.ts";
import {
  type AgentResult,
  type AgentUsage,
  WorkflowAgents,
} from "../../workflows/WorkflowAgents.ts";
import { agent } from "../../workflows/workflowAgent.ts";
import { workflow } from "../../workflows/workflow.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { primitivesHarness } from "./primitives.testkit.ts";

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
    const refused = usageProblem("opencode", [provider("opencode", "opencode")]);
    assert.include(
      refused ?? "",
      "Provider opencode (opencode) does not report token usage per turn",
    );
    assert.include(refused ?? "", "Providers that report it: codex, claudeAgent");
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
