import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { type WorkflowRun } from "../../workflows/WorkflowStore.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { workflow } from "../../workflows/workflow.ts";
import { threads } from "./threadsApi.ts";
import { fakeHouston, primitivesHarness } from "./primitives.testkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const Pair = Schema.Struct({ a: Schema.String, b: Schema.String });

// The case that was reported: snooze A until B is settled, with no model turns while waiting.
const snooze = workflow(
  "snooze-until-settled",
  { version: 1, payload: Pair, permissions: { threads: "send" }, returns: Schema.String },
  Effect.fn(function* ({ a, b }) {
    const reached = yield* threads.wait("b-settled", { threadId: b }, { until: "settled" });
    yield* threads.send("wake-a", { threadId: a }, `Thread ${b} has settled.`);
    return Option.match(reached, { onNone: () => "none", onSome: (it) => it.status });
  }),
);

const waiting = (name: string) => (run: WorkflowRun) =>
  run.status === "waiting" && run.detail === name;
const ended = (run: WorkflowRun) => run.status === "completed";

it.effect("snoozing A until B settles spends nothing while it waits, then sends to A once", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot, agents, clock } = yield* primitivesHarness({
        definitions: [snooze],
        houston,
      });
      yield* houston.set("thread-a", ["idle"]);
      yield* houston.set("thread-b", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "snooze-until-settled",
            { a: "thread-a", b: "thread-b" },
            { idempotencyKey: "snooze" },
          );
          yield* workflows.waitFor(runId, waiting("b-settled"));
          // A day passes with the clock held; only these steps move it.
          yield* clock.close;
          // Its first look at the thread is the only read there is.
          yield* houston.first.read;
          const readsWhenOpened = houston.counts.reads;
          for (let hour = 0; hour < 24; hour++) yield* TestClock.adjust("1 hour");
          assert.equal(
            houston.counts.reads,
            readsWhenOpened,
            "a wait on a thread reads nothing until the thread reports a change",
          );
          assert.deepStrictEqual(agents.calls, { start: 0, result: 0, interrupt: 0 });
          assert.lengthOf(houston.sent, 0);
          yield* clock.open;
          yield* houston.set("thread-b", ["settled"]);
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "settled");
          assert.lengthOf(houston.sent, 1);
          assert.equal(houston.sent[0]?.threadId, "thread-a");
          assert.include(houston.sent[0]?.text ?? "", "Thread thread-b has settled.");
          assert.include(houston.sent[0]?.text ?? "", 'workflow "snooze-until-settled"');
          assert.include(houston.sent[0]?.text ?? "", runId);
          const { steps, references } = yield* workflows.get(runId);
          assert.deepStrictEqual(
            steps.map((one) => one.kind),
            ["wait", "step"],
            "no agent step, only the wait and the send",
          );
          assert.isTrue(
            references.some((one) => one.key === "thread-b"),
            "the run says which thread it watched",
          );
          assert.deepStrictEqual(agents.calls, { start: 0, result: 0, interrupt: 0 });
        }),
      );
    }),
  ),
);

it.effect("a thread that is already settled ends the wait at once", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [snooze], houston });
      yield* houston.set("thread-b", ["settled", "idle"]);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "snooze-until-settled",
            { a: "thread-a", b: "thread-b" },
            { idempotencyKey: "already" },
          );
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "settled");
        }),
      );
    }),
  ),
);

const Outcome = Schema.Struct({ status: Schema.String, timedOut: Schema.Boolean });
const probing = workflow(
  "probing",
  {
    version: 1,
    payload: Schema.Struct({
      thread: Schema.String,
      timeout: Schema.optional(Schema.Literal("30 minutes")),
    }),
    returns: Outcome,
  },
  Effect.fn(function* ({ thread, timeout }) {
    const reached = yield* threads.wait(
      "probe",
      { threadId: thread },
      { until: "settled", ...(timeout === undefined ? {} : { timeout }) },
    );
    return Option.match(reached, {
      onNone: () => ({ status: "none", timedOut: true }),
      onSome: (one) => ({ status: one.status, timedOut: false }),
    });
  }),
);

it.effect("a deleted thread ends the wait as deleted, whatever it waited for", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("gone", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "probing",
            { thread: "gone" },
            { idempotencyKey: "deleted" },
          );
          yield* workflows.waitFor(runId, waiting("probe"));
          yield* houston.remove("gone");
          const done = yield* workflows.waitFor(runId, ended);
          assert.deepStrictEqual(done.result, { status: "deleted", timedOut: false });
          // And a thread that never existed does not leave the wait hanging either.
          const missing = yield* workflows.start(
            "probing",
            { thread: "never-was" },
            { idempotencyKey: "missing" },
          );
          const lone = yield* workflows.waitFor(missing.runId, ended);
          assert.deepStrictEqual(lone.result, { status: "deleted", timedOut: false });
        }),
      );
    }),
  ),
);

it.effect("an archived thread ends the wait as archived, whatever it waited for", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("shelved", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "probing",
            { thread: "shelved" },
            { idempotencyKey: "archived" },
          );
          yield* workflows.waitFor(runId, waiting("probe"));
          yield* houston.set("shelved", ["archived"]);
          const done = yield* workflows.waitFor(runId, ended);
          assert.deepStrictEqual(done.result, { status: "archived", timedOut: false });
        }),
      );
    }),
  ),
);

it.effect("a wait that nothing ends gives up at its timeout", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("busy", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "probing",
            { thread: "busy", timeout: "30 minutes" },
            { idempotencyKey: "timeout" },
          );
          const done = yield* workflows.waitFor(runId, ended);
          assert.deepStrictEqual(done.result, { status: "none", timedOut: true });
        }),
      );
    }),
  ),
);

it.effect("a wait for a failed thread ends on failure, and one for idle on a failure too", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const failing = workflow(
        "failing",
        { version: 1, payload: Schema.Struct({ thread: Schema.String }), returns: Schema.String },
        Effect.fn(function* ({ thread }) {
          const reached = yield* threads.wait(
            "failed",
            { threadId: thread },
            { until: ["failed", "settled"] },
          );
          return Option.match(reached, { onNone: () => "none", onSome: (one) => one.status });
        }),
      );
      const { boot } = yield* primitivesHarness({ definitions: [failing], houston });
      yield* houston.set("t", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "failing",
            { thread: "t" },
            { idempotencyKey: "f" },
          );
          yield* workflows.waitFor(runId, waiting("failed"));
          yield* houston.set("t", ["failed", "idle"]);
          assert.equal((yield* workflows.waitFor(runId, ended)).result, "failed");
        }),
      );
    }),
  ),
);

it.effect(
  "a restart mid-wait wakes the run exactly once, whether the thread settled meanwhile or after",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const houston = yield* fakeHouston;
        const { boot } = yield* primitivesHarness({ definitions: [snooze], houston });
        yield* houston.set("b-1", []);
        yield* houston.set("b-2", []);
        const ids = yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const first = yield* workflows.start(
              "snooze-until-settled",
              { a: "a-1", b: "b-1" },
              { idempotencyKey: "one" },
            );
            const second = yield* workflows.start(
              "snooze-until-settled",
              { a: "a-2", b: "b-2" },
              { idempotencyKey: "two" },
            );
            yield* workflows.waitFor(first.runId, waiting("b-settled"));
            yield* workflows.waitFor(second.runId, waiting("b-settled"));
            return [first.runId, second.runId] as const;
          }),
        );
        // The server is down; one thread settles meanwhile, and its event goes unheard.
        yield* houston.set("b-1", ["settled"]);
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            yield* workflows.waitFor(ids[0], ended);
            // The other is still waiting after the restart, and wakes when its thread settles.
            yield* workflows.waitFor(ids[1], waiting("b-settled"));
            yield* houston.set("b-2", ["settled"]);
            yield* workflows.waitFor(ids[1], ended);
            assert.deepStrictEqual(houston.sent.map((one) => one.threadId).toSorted(), [
              "a-1",
              "a-2",
            ]);
          }),
        );
        // Another restart finds both runs ended and sends nothing more.
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            yield* workflows.waitFor(ids[0], ended);
            assert.lengthOf(houston.sent, 2);
          }),
        );
      }),
    ),
);

it.effect("a thread's event ends the wait within two seconds on the clock, with no poll", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot, clock } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("t", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "probing",
            { thread: "t" },
            { idempotencyKey: "fast" },
          );
          yield* workflows.waitFor(runId, waiting("probe"));
          yield* clock.close;
          const reads = houston.counts.reads;
          yield* houston.set("t", ["settled"]);
          yield* TestClock.adjust("2 seconds");
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal((done.result as { status: string }).status, "settled");
          // One read for the event it reacted to, and none from a timer.
          assert.isAtMost(houston.counts.reads - reads, 2);
        }),
      );
    }),
  ),
);

it.effect(
  "a thread that stays idle for as long as asked ends the wait, and one that wakes does not",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const houston = yield* fakeHouston;
        const stalled = workflow(
          "stalled",
          { version: 1, payload: Schema.Struct({ thread: Schema.String }), returns: Schema.String },
          Effect.fn(function* ({ thread }) {
            const reached = yield* threads.wait(
              "stalled",
              { threadId: thread },
              { until: "idle", for: "10 minutes" },
            );
            return Option.match(reached, { onNone: () => "none", onSome: (one) => one.status });
          }),
        );
        const { boot, clock } = yield* primitivesHarness({ definitions: [stalled], houston });
        const minutesFrom = (start: number, minutes: number) =>
          DateTime.formatIso(DateTime.makeUnsafe(start + minutes * 60_000));
        // Busy at first: an idle thread with an old start would pass its ten minutes as the clock runs.
        yield* houston.set("t", []);
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start(
              "stalled",
              { thread: "t" },
              { idempotencyKey: "s" },
            );
            yield* workflows.waitFor(runId, waiting("stalled"));
            yield* clock.close;
            const start = yield* Clock.currentTimeMillis;
            // Idle from this moment on, as far as the thread says.
            yield* houston.set("t", ["idle"], minutesFrom(start, 0));
            yield* TestClock.adjust("5 minutes");
            assert.equal((yield* workflows.get(runId)).run.status, "waiting");
            // It wakes up and goes idle again: the count starts over from then.
            yield* houston.set("t", [], minutesFrom(start, 5));
            yield* houston.set("t", ["idle"], minutesFrom(start, 6));
            yield* TestClock.adjust("9 minutes");
            assert.equal((yield* workflows.get(runId)).run.status, "waiting");
            yield* clock.open;
            yield* TestClock.adjust("2 minutes");
            assert.equal((yield* workflows.waitFor(runId, ended)).result, "idle");
          }),
        );
      }),
    ),
);

it.effect("any ends on the first thread to get there, and all waits for every one", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const many = workflow(
        "many",
        {
          version: 1,
          payload: Schema.Struct({ mode: Schema.Literals(["any", "all"]) }),
          returns: Schema.Json,
        },
        Effect.fn(function* ({ mode }) {
          const list = [{ threadId: "x" }, { threadId: "y" }];
          if (mode === "any") {
            const first = yield* threads.any("first", list, { until: "settled" });
            return Option.match(first, { onNone: () => null, onSome: (one) => one.threadId });
          }
          const every = yield* threads.all("every", list, { until: "settled" });
          return Option.match(every, {
            onNone: () => null,
            onSome: (one) => one.map((reached) => reached.threadId),
          });
        }),
      );
      const { boot } = yield* primitivesHarness({ definitions: [many], houston });
      yield* houston.set("x", []);
      yield* houston.set("y", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const any = yield* workflows.start("many", { mode: "any" }, { idempotencyKey: "any" });
          const all = yield* workflows.start("many", { mode: "all" }, { idempotencyKey: "all" });
          yield* workflows.waitFor(any.runId, waiting("first"));
          yield* workflows.waitFor(all.runId, waiting("every"));
          yield* houston.set("y", ["settled"]);
          assert.equal((yield* workflows.waitFor(any.runId, ended)).result, "y");
          assert.equal((yield* workflows.get(all.runId)).run.status, "waiting");
          yield* houston.set("x", ["settled"]);
          assert.deepStrictEqual((yield* workflows.waitFor(all.runId, ended)).result, ["x", "y"]);
        }),
      );
    }),
  ),
);

it("permissions inherited from a prototype declare nothing, as the approval view could not list them", () => {
  const options = Object.assign(Object.create({ permissions: { threads: "send" } }) as object, {
    version: 1,
    payload: Schema.Struct({}),
  }) as { version: number; payload: typeof Schema.Struct.prototype };
  const inherited = workflow("inherited", options as never, () => Effect.void);
  assert.deepStrictEqual(inherited.permissions, { threads: [], mergeQueue: [] });
  const own = workflow(
    "own",
    { version: 1, payload: Schema.Struct({}), permissions: { threads: "send" } },
    () => Effect.void,
  );
  assert.deepStrictEqual(own.permissions, { threads: ["send"], mergeQueue: [] });
});

it.effect("sending to a thread the workflow did not declare refuses with what to declare", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const quiet = workflow(
        "undeclared",
        { version: 1, payload: Schema.Struct({}) },
        Effect.fn(function* () {
          yield* threads.send("poke", { threadId: "someone-elses" }, "hello");
        }),
      );
      const interrupting = workflow(
        "interrupting",
        { version: 1, payload: Schema.Struct({}), permissions: { threads: "send" } },
        Effect.fn(function* () {
          yield* threads.interrupt("stop", { threadId: "someone-elses" });
        }),
      );
      const { boot } = yield* primitivesHarness({ definitions: [quiet, interrupting], houston });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const poked = yield* workflows.start("undeclared", {}, { idempotencyKey: "u" });
          const paused = yield* workflows.waitFor(poked.runId, (run) => run.status === "paused");
          assert.include(paused.detail ?? "", 'permissions: { threads: "send" }');
          assert.include(paused.detail ?? "", "someone-elses");
          assert.lengthOf(houston.sent, 0);
          // `send` does not allow `interrupt`.
          const stopped = yield* workflows.start("interrupting", {}, { idempotencyKey: "i" });
          const refused = yield* workflows.waitFor(stopped.runId, (run) => run.status === "paused");
          assert.include(refused.detail ?? "", 'permissions: { threads: "interrupt" }');
          assert.lengthOf(houston.interrupted, 0);
        }),
      );
    }),
  ),
);

it.effect("interrupt stops a thread's turn when the workflow declared it may", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const stopper = workflow(
        "stopper",
        {
          version: 1,
          payload: Schema.Struct({}),
          permissions: { threads: ["send", "interrupt"] },
          returns: Schema.String,
        },
        Effect.fn(function* () {
          const result = yield* threads.interrupt("stop", { threadId: "busy" });
          return result.status;
        }),
      );
      const { boot } = yield* primitivesHarness({ definitions: [stopper], houston });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start("stopper", {}, { idempotencyKey: "st" });
          assert.equal((yield* workflows.waitFor(runId, ended)).result, "stopped");
          assert.equal(houston.interrupted[0]?.threadId, "busy");
          assert.include(houston.interrupted[0]?.reason ?? "", 'workflow "stopper"');
        }),
      );
    }),
  ),
);
