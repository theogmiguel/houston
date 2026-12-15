import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ThreadId, type OrchestrationV2Run } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { messageOf, run, schema, type Thread } from "./runOutput.testkit.ts";
import * as RunOutputReactor from "./runOutputReactor.ts";
import {
  rejectionText,
  RUN_OUTPUT_MAX_CHARS,
  RUN_OUTPUT_MAX_REJECTIONS,
  RUN_OUTPUT_MAX_UNSUBMITTED_TURNS,
  SUBMIT_OUTPUT_TOOL,
} from "./runOutput.ts";

/** Starts the server's reaction to a run ending, which the real server starts at boot. */
const reacting = Effect.gen(function* () {
  const reactor = yield* RunOutputReactor.RunOutputReactor;
  yield* reactor.start();
});

/** Lets the second turn the server asked for start, and returns the projection once it runs. */
const startReprompt = (thread: Thread) =>
  Effect.gen(function* () {
    yield* thread.until((current) => current.runs.length === 2);
    yield* thread.worker.drain();
    return yield* thread.until((current) =>
      current.runs.some((candidate) => candidate.ordinal === 2 && candidate.status === "running"),
    );
  });

it.effect(
  "a turn that ends without its result is asked once more, and the result lands on the run that was asked",
  () =>
    run("run-output-reprompt", (thread, provider) =>
      Effect.gen(function* () {
        yield* reacting;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        yield* thread.startRunning("Review the change", schema);
        yield* thread.endRun("completed");

        const reprompted = yield* startReprompt(thread);
        const [first, second] = reprompted.runs.toSorted((a, b) => a.ordinal - b.ordinal);
        assert.equal(second!.outputOfRunId, first!.id);
        assert.deepEqual(second!.outputSchema, schema);
        assert.equal(provider.accepted.length, 2);
        assert.include(provider.accepted[1]!, SUBMIT_OUTPUT_TOOL);
        assert.include(provider.accepted[1]!, JSON.stringify(schema));
        assert.include(provider.accepted[1]!, "ended without calling");
        assert.equal(provider.accepted[1]!.split(JSON.stringify(schema)).length - 1, 1);

        const accepted = yield* threads.submitRunOutput({
          threadId: thread.threadId,
          commandId: CommandId.make("submit:reprompt"),
          json: '{"verdict":"merge"}',
        });
        assert.equal(accepted.runId, first!.id);
        yield* thread.endRun("completed");

        const after = yield* thread.projection;
        const owner = after.runs.find((candidate) => candidate.id === first!.id)!;
        assert.deepEqual(owner.output?.value, { verdict: "merge" });
        assert.isUndefined(owner.outputError);
        assert.isUndefined(after.runs.find((candidate) => candidate.id === second!.id)!.output);
        assert.equal(after.runs.length, 2);

        const waited = yield* threads.waitForThread({
          projectId: thread.projectId,
          threadId: thread.threadId,
          runId: first!.id,
          timeoutMs: 5_000,
          untilOutput: true,
        });
        assert.isFalse(waited.timedOut);
        assert.equal(waited.run?.id, second!.id);
        assert.deepEqual(waited.outputRun?.output?.value, { verdict: "merge" });
      }),
    ),
);

const runById = (
  projection: { readonly runs: ReadonlyArray<OrchestrationV2Run> },
  ordinal: number,
) => projection.runs.find((candidate) => candidate.ordinal === ordinal)!;

it.effect(
  "a run whose turns end twice without a result records an error that names the limit",
  () =>
    run("run-output-not-submitted", (thread, provider) =>
      Effect.gen(function* () {
        yield* reacting;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        yield* thread.startRunning("Review the change", schema);
        yield* thread.endRun("completed");
        yield* startReprompt(thread);
        yield* thread.endRun("completed");
        const settled = yield* thread.until(
          (current) => runById(current, 1).outputError !== undefined,
        );

        const error = runById(settled, 1).outputError!;
        assert.equal(error.kind, "not_submitted");
        assert.equal(error.limit, RUN_OUTPUT_MAX_UNSUBMITTED_TURNS);
        assert.include(error.message, "ended 2 times without calling houston_submit_output");
        assert.include(error.message, `limit of ${RUN_OUTPUT_MAX_UNSUBMITTED_TURNS}`);
        assert.equal(settled.runs.length, 2);
        assert.equal(provider.accepted.length, 2);

        const waited = yield* threads.waitForThread({
          projectId: thread.projectId,
          threadId: thread.threadId,
          runId: runById(settled, 1).id,
          timeoutMs: 5_000,
          untilOutput: true,
        });
        assert.isFalse(waited.timedOut);
        assert.deepEqual(waited.outputRun?.outputError, error);
        assert.isUndefined(waited.outputRun?.output);
      }),
    ),
);

it.effect.each(["failed", "interrupted", "cancelled"] as const)(
  "a run that ends %s records an error naming the status, and a waiter settles with it",
  (status) =>
    run(`run-output-ended-${status}`, (thread, provider) =>
      Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const running = yield* thread.startRunning("Review the change", schema);
        const ended = yield* thread.endRun(status);
        assert.equal(runById(ended, 1).status, status);

        // No reactor here: the waiter settles the run itself, as it must after a restart.
        const waited = yield* threads.waitForThread({
          projectId: thread.projectId,
          threadId: thread.threadId,
          runId: running.runs[0]!.id,
          timeoutMs: 5_000,
          untilOutput: true,
        });
        assert.isFalse(waited.timedOut);
        const error = waited.outputRun?.outputError;
        assert.equal(error?.kind, "run_ended");
        assert.include(error?.message ?? "", status);
        assert.include(error?.message ?? "", running.runs[0]!.id);
        assert.isUndefined(waited.outputRun?.output);
        assert.deepEqual(runById(yield* thread.projection, 1).outputError, error);
        assert.equal((yield* thread.projection).runs.length, 1);
        assert.equal(provider.accepted.length, 1);
      }),
    ),
);

it.effect("the reactor records the error when a run is stopped, with no one waiting", () =>
  run("run-output-reactor-ended", (thread) =>
    Effect.gen(function* () {
      yield* reacting;
      yield* thread.startRunning("Review the change", schema);
      yield* thread.endRun("failed");
      const settled = yield* thread.until(
        (current) => runById(current, 1).outputError !== undefined,
      );
      assert.equal(runById(settled, 1).outputError?.kind, "run_ended");
      assert.equal(settled.runs.length, 1);
    }),
  ),
);

it.effect("a run that ended while its subagent worked is settled when the subagent ends", () =>
  run("run-output-subagent-ended", (thread, provider) =>
    Effect.gen(function* () {
      yield* reacting;
      yield* thread.startRunning("Review the change", schema);
      yield* provider.subagent("running");
      yield* thread.until((current) => current.subagents.some((task) => task.status === "running"));
      yield* thread.endRun("completed");
      assert.isUndefined(runById(yield* thread.projection, 1).outputError);
      assert.equal((yield* thread.projection).runs.length, 1);

      yield* provider.subagent("cancelled");
      const asked = yield* thread.until((current) => current.runs.length === 2);
      assert.equal(runById(asked, 2).outputOfRunId, runById(asked, 1).id);
    }),
  ),
  { timeout: 20_000 },
);

it.effect("a run that ended while a later run was queued is settled when that run ends", () =>
  run("run-output-later-run-ended", (thread) =>
    Effect.gen(function* () {
      yield* reacting;
      yield* thread.startRunning("Review the change", schema);
      yield* thread.send("Something else", { dispatchMode: { type: "queue_after_active" } });
      yield* thread.endRun("completed");
      yield* thread.until((current) =>
        current.runs.some((candidate) => candidate.ordinal === 2 && candidate.status === "starting"),
      );
      yield* thread.worker.drain();
      yield* thread.until((current) =>
        current.runs.some((candidate) => candidate.ordinal === 2 && candidate.status === "running"),
      );
      const waiting = yield* thread.projection;
      assert.isUndefined(runById(waiting, 1).outputError);
      assert.equal(waiting.runs.length, 2);

      yield* thread.endRun("completed");
      const asked = yield* thread.until((current) => current.runs.length === 3);
      assert.equal(runById(asked, 3).outputOfRunId, runById(asked, 1).id);
    }),
  ),
  { timeout: 20_000 },
);

it.effect(
  "a result that arrives after the turn completed is kept, and settling it later changes nothing",
  () =>
    run("run-output-late", (thread) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        yield* thread.startRunning("Review the change", schema);
        const ended = yield* thread.endRun("completed");
        const first = runById(ended, 1);

        // The agent answers from a later turn of its own conversation, after this one completed.
        yield* thread.send("any other message", { dispatchMode: { type: "start_immediately" } });
        yield* thread.worker.drain();
        yield* thread.until((current) => current.runs.some((candidate) => candidate.ordinal === 2));
        const accepted = yield* threads.submitRunOutput({
          threadId: thread.threadId,
          commandId: CommandId.make("submit:late"),
          json: '{"verdict":"merge"}',
        });
        assert.equal(accepted.runId, first.id);

        yield* orchestrator.dispatch({
          type: "run.output.settle",
          commandId: CommandId.make("settle:late"),
          threadId: thread.threadId,
          runId: first.id,
        });
        const after = yield* thread.projection;
        assert.deepEqual(runById(after, 1).output?.value, { verdict: "merge" });
        assert.isUndefined(runById(after, 1).outputError);
        assert.equal(after.runs.length, 2);
      }),
    ),
);

it.effect("a submission after the run gave up is refused and keeps nothing", () =>
  run("run-output-after-error", (thread) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      const ended = yield* thread.endRun("failed");
      yield* orchestrator.dispatch({
        type: "run.output.settle",
        commandId: CommandId.make("settle:early"),
        threadId: thread.threadId,
        runId: runById(ended, 1).id,
      });

      const refused = yield* Effect.flip(
        threads.submitRunOutput({
          threadId: thread.threadId,
          commandId: CommandId.make("submit:after-error"),
          json: '{"verdict":"merge"}',
        }),
      );
      assert.include(messageOf(refused), "not asked for a result");
      assert.isUndefined(runById(yield* thread.projection, 1).output);
    }),
  ),
);

it.effect("a submission and the end of the run arriving together leave one consistent result", () =>
  run("run-output-race", (thread) =>
    Effect.gen(function* () {
      yield* reacting;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      const [submitted] = yield* Effect.all(
        [
          Effect.result(
            threads.submitRunOutput({
              threadId: thread.threadId,
              commandId: CommandId.make("submit:race"),
              json: '{"verdict":"merge"}',
            }),
          ),
          thread.endRun("completed"),
        ],
        { concurrency: "unbounded" },
      );
      assert.isTrue(Result.isSuccess(submitted));
      const settled = yield* thread.until((current) => runById(current, 1).output !== undefined);
      const first = runById(settled, 1);
      assert.deepEqual(first.output?.value, { verdict: "merge" });
      assert.isUndefined(first.outputError);
    }),
  ),
);

it.effect("two submissions at once keep one, and the other is refused", () =>
  run("run-output-concurrent", (thread) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      const submit = (verdict: string) =>
        Effect.result(
          threads.submitRunOutput({
            threadId: thread.threadId,
            commandId: CommandId.make(`submit:concurrent:${verdict}`),
            json: JSON.stringify({ verdict }),
          }),
        );
      const results = yield* Effect.all([submit("merge"), submit("fix")], {
        concurrency: "unbounded",
      });
      assert.equal(results.filter(Result.isSuccess).length, 1);
      const refused = results.find(Result.isFailure);
      assert.include(messageOf(refused?.failure), "already has its result");
      const stored = runById(yield* thread.projection, 1).output?.value as { verdict: string };
      assert.include(["merge", "fix"], stored.verdict);
    }),
  ),
);

it.effect("rejections submitted at once are told the orchestrator's count, each its own", () =>
  run("run-output-concurrent-rejections", (thread) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      const reject = (label: string) =>
        threads
          .submitRunOutput({
            threadId: thread.threadId,
            commandId: CommandId.make(`submit:concurrent-reject:${label}`),
            json: `{"verdict":${label}}`,
          })
          .pipe(Effect.flip);
      const errors = yield* Effect.all([reject("1"), reject("2")], { concurrency: "unbounded" });
      const told = errors
        // What the agent is told: the problem and what did not fit.
        .map((error) => /rejection (\d+) of/.exec(rejectionText(error as never))?.[1])
        .toSorted();
      assert.deepEqual(told, ["1", "2"]);
      assert.equal(runById(yield* thread.projection, 1).outputRejections, 2);
    }),
  ),
);

it.effect("a result over the size limit is rejected with the limit, its size and what to do", () =>
  run("run-output-oversize", (thread) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      const json = JSON.stringify({ verdict: "x".repeat(RUN_OUTPUT_MAX_CHARS) });
      const error = yield* Effect.flip(
        threads.submitRunOutput({
          threadId: thread.threadId,
          commandId: CommandId.make("submit:oversize"),
          json,
        }),
      );
      const text = messageOf(error);
      assert.include(text, `${json.length} characters`);
      assert.include(text, `${RUN_OUTPUT_MAX_CHARS} character limit`);
      assert.include(text, "file");
      assert.include(text, `rejection 1 of ${RUN_OUTPUT_MAX_REJECTIONS}`);
      assert.equal(runById(yield* thread.projection, 1).outputRejections, 1);
    }),
  ),
);

it.effect("the error a run keeps does not carry the agent's value past the bound", () =>
  run("run-output-secret", (thread) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const strict = {
        type: "object",
        properties: { verdict: { enum: ["merge", "fix"] } },
        required: ["verdict"],
      };
      yield* thread.startRunning("Review the change", strict);
      const secret = `sk-${"x".repeat(2_000)}`;
      for (let attempt = 1; attempt <= RUN_OUTPUT_MAX_REJECTIONS; attempt += 1) {
        yield* Effect.flip(
          threads.submitRunOutput({
            threadId: thread.threadId,
            commandId: CommandId.make(`submit:secret:${attempt}`),
            json: JSON.stringify({ verdict: secret }),
          }),
        );
      }
      const error = runById(yield* thread.projection, 1).outputError!;
      assert.equal(error.kind, "rejections_limit");
      assert.equal(error.rejections, RUN_OUTPUT_MAX_REJECTIONS);
      assert.include(error.message, `limit of ${RUN_OUTPUT_MAX_REJECTIONS}`);
      assert.notInclude(error.message, "x".repeat(400));
      assert.isBelow(error.message.length, 700);
    }),
  ),
);

it.effect("a thread that was not asked for a result cannot answer for another thread's run", () =>
  run("run-output-other-thread", (thread) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      const childId = ThreadId.make("thread:run-output-other-thread:child");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:run-output-other-thread:child"),
        threadId: childId,
        projectId: thread.projectId,
        title: "Child",
        modelSelection: {
          instanceId: (yield* thread.projection).thread.modelSelection.instanceId,
          model: "test-model",
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "agent",
        creationSource: "mcp",
      });

      const refused = yield* Effect.flip(
        threads.submitRunOutput({
          threadId: childId,
          commandId: CommandId.make("submit:other-thread"),
          json: '{"verdict":"merge"}',
        }),
      );
      assert.include(messageOf(refused), "not asked for a result");
      const parent = yield* thread.projection;
      assert.isUndefined(runById(parent, 1).output);
      assert.isUndefined(runById(parent, 1).outputRejections);
    }),
  ),
);

it.effect(
  "a queued run asked for a result keeps its schema when edited, and refuses a provider command",
  () =>
    run("run-output-edit", (thread) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* thread.startRunning("first");
        yield* thread.send("second", { outputSchema: schema });
        const queued = runById(yield* thread.projection, 2);
        assert.equal(queued.status, "queued");

        const edit = (text: string, label: string) =>
          orchestrator.dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make(`edit:run-output-edit:${label}`),
            threadId: thread.threadId,
            runId: queued.id,
            text,
          });
        const refused = yield* Effect.flip(edit("/compact", "command"));
        assert.include(messageOf(refused), "/compact");

        yield* edit("second, but clearer", "plain");
        const after = yield* thread.projection;
        assert.deepEqual(runById(after, 2).outputSchema, schema);
        assert.equal(runById(after, 2).status, "queued");
        assert.isTrue(after.messages.some((message) => message.text === "second, but clearer"));
      }),
    ),
);

const continueRun = (thread: Thread, source: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`continue:${thread.threadId}`),
      threadId: thread.threadId,
      messageId: MessageId.make(`message:continue:${thread.threadId}`),
      text: "Continue",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      manualContinuationOfRunId: source.id,
      createdBy: "user",
      creationSource: "web",
    });
    yield* thread.worker.drain();
    return yield* thread.until((current) =>
      current.runs.some((candidate) => candidate.ordinal === 2 && candidate.status === "running"),
    );
  });

it.effect(
  "a continuation of a run still owed its result works toward it, and the result is kept once",
  () =>
    run("run-output-continuation", (thread) =>
      Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        yield* thread.startRunning("Review the change", schema);
        const cut = runById(yield* thread.endRun("interrupted"), 1);

        const continued = yield* continueRun(thread, cut);
        const second = runById(continued, 2);
        assert.equal(second.outputOfRunId, cut.id);
        assert.deepEqual(second.outputSchema, schema);

        const accepted = yield* threads.submitRunOutput({
          threadId: thread.threadId,
          commandId: CommandId.make("submit:continuation:first"),
          json: '{"verdict":"merge"}',
        });
        assert.equal(accepted.runId, cut.id);
        const again = yield* Effect.flip(
          threads.submitRunOutput({
            threadId: thread.threadId,
            commandId: CommandId.make("submit:continuation:second"),
            json: '{"verdict":"fix"}',
          }),
        );
        assert.include(messageOf(again), "already has its result");

        yield* thread.endRun("completed");
        const waited = yield* threads.waitForThread({
          projectId: thread.projectId,
          threadId: thread.threadId,
          runId: cut.id,
          timeoutMs: 5_000,
          untilOutput: true,
        });
        assert.isFalse(waited.timedOut);
        assert.equal(waited.run?.id, second.id);
        assert.deepEqual(waited.outputRun?.output?.value, { verdict: "merge" });
        assert.isUndefined(runById(yield* thread.projection, 2).output);
      }),
    ),
);

it.effect("a continuation of a run that already has its result is not asked for another", () =>
  run("run-output-continuation-answered", (thread) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* thread.startRunning("Review the change", schema);
      yield* threads.submitRunOutput({
        threadId: thread.threadId,
        commandId: CommandId.make("submit:answered"),
        json: '{"verdict":"merge"}',
      });
      const cut = runById(yield* thread.endRun("interrupted"), 1);

      const second = runById(yield* continueRun(thread, cut), 2);
      assert.isUndefined(second.outputSchema);
      assert.isUndefined(second.outputOfRunId);
      const refused = yield* Effect.flip(
        threads.submitRunOutput({
          threadId: thread.threadId,
          commandId: CommandId.make("submit:answered:again"),
          json: '{"verdict":"fix"}',
        }),
      );
      assert.include(messageOf(refused), "not asked for a result");

      yield* thread.endRun("completed");
      const waited = yield* threads.waitForThread({
        projectId: thread.projectId,
        threadId: thread.threadId,
        runId: cut.id,
        timeoutMs: 5_000,
        untilOutput: true,
      });
      assert.isFalse(waited.timedOut);
      assert.deepEqual(waited.outputRun?.output?.value, { verdict: "merge" });
    }),
  ),
);

it.effect(
  "a run that failed on a usage limit records its error at once, and its continuation is not asked for a result",
  () =>
    run("run-output-usage-limit", (thread) =>
      Effect.gen(function* () {
        yield* reacting;
        yield* thread.startRunning("Review the change", schema);
        const failed = yield* thread.endRun("failed", "usage_limit");
        const settled = yield* thread.until(
          (current) => runById(current, 1).outputError !== undefined,
        );
        assert.equal(runById(failed, 1).status, "failed");
        assert.equal(runById(settled, 1).outputError?.kind, "run_ended");

        const second = runById(yield* continueRun(thread, runById(settled, 1)), 2);
        assert.isUndefined(second.outputSchema);
        assert.isUndefined(second.outputOfRunId);
        assert.equal((yield* thread.projection).runs.length, 2);
      }),
    ),
);

it.effect("a wait that did not ask to wait for the result still carries it", () =>
  run("run-output-plain-wait", (thread) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const running = yield* thread.startRunning("Review the change", schema);
      yield* threads.submitRunOutput({
        threadId: thread.threadId,
        commandId: CommandId.make("submit:plain-wait"),
        json: '{"verdict":"merge"}',
      });
      yield* thread.endRun("completed");

      const waited = yield* threads.waitForThread({
        projectId: thread.projectId,
        threadId: thread.threadId,
        runId: running.runs[0]!.id,
        timeoutMs: 5_000,
      });
      assert.isFalse(waited.timedOut);
      assert.deepEqual(waited.outputRun?.output?.value, { verdict: "merge" });
    }),
  ),
);
