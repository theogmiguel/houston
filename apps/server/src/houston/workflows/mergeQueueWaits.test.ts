import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { type WorkflowRun } from "../../workflows/WorkflowStore.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { workflow } from "../../workflows/workflow.ts";
import type { HoustonPullRequestAddress } from "./houstonServices.ts";
import { mergeQueue } from "./mergeQueueApi.ts";
import { mergeQueueAddress } from "./mergeQueueWatch.ts";
import { countingAgents, fakeHouston, primitivesHarness } from "./primitives.testkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const PULL_REQUEST = {
  projectId: ProjectId.make("p1"),
  host: "github.com",
  repository: "acme/app",
  number: 12,
} as const;
const ADDRESS: HoustonPullRequestAddress = {
  project: "p1",
  number: 12,
  repository: "acme/app",
  url: "https://github.com/acme/app/pull/12",
};

const landing = (until: "merged" | "removed" = "merged") =>
  workflow(
    `land-${until}`,
    {
      version: 1,
      payload: Schema.Struct({}),
      permissions: { mergeQueue: "enqueue" },
      returns: Schema.String,
    },
    Effect.fn(function* () {
      const entered = yield* mergeQueue.enqueue("enqueue", PULL_REQUEST);
      const left = yield* mergeQueue.wait("landed", PULL_REQUEST, { until, timeout: "1 hour" });
      return Option.match(left, {
        onNone: () => "timed out",
        onSome: (one) => `${one.outcome}:${entered.number}`,
      });
    }),
  );
const waiting = (run: WorkflowRun) => run.status === "waiting" && run.detail === "landed";
const ended = (run: WorkflowRun) => run.status === "completed";

const scenario = <A, E>(
  until: "merged" | "removed",
  body: (input: {
    houston: Effect.Success<typeof fakeHouston>;
    workflows: Workflows.Workflows["Service"];
    runId: string;
    agents: ReturnType<typeof countingAgents>;
  }) => Effect.Effect<A, E, never>,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const agents = countingAgents();
      const definition = landing(until);
      const { boot } = yield* primitivesHarness({
        definitions: [definition],
        houston,
        agents: agents.service,
      });
      return yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, {}, { idempotencyKey: "k" });
          yield* workflows.waitFor(runId, waiting);
          return yield* body({ houston, workflows, runId, agents });
        }),
        [definition],
      );
    }),
  );

it.effect(
  "a pull request is put in the queue once, and the wait ends when the queue lands it",
  () =>
    scenario("merged", ({ houston, workflows, runId, agents }) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(houston.enqueued, [ADDRESS]);
        yield* houston.first.queueSubscription;
        // Hours of sweeps with the line not moving open no further subscription and start nothing.
        yield* TestClock.adjust("30 minutes");
        assert.equal((yield* workflows.get(runId)).run.status, "waiting");
        assert.equal(houston.counts.queueSubscriptions, 1);
        yield* houston.setQueue(ADDRESS, "merged");
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "merged:12");
        assert.deepStrictEqual(agents.calls, { start: 0, result: 0, interrupt: 0 });
        assert.lengthOf(houston.enqueued, 1);
      }),
    ),
);

it.effect(
  "a pull request taken out of the queue ends the wait as removed, whatever it expected",
  () =>
    scenario("merged", ({ houston, workflows, runId }) =>
      Effect.gen(function* () {
        yield* houston.setQueue(ADDRESS, "removed");
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "removed:12");
      }),
    ),
);

it.effect("a wait for removal also ends when the queue lands the pull request", () =>
  scenario("removed", ({ houston, workflows, runId }) =>
    Effect.gen(function* () {
      yield* houston.setQueue(ADDRESS, "merged");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "merged:12");
    }),
  ),
);

it.effect("a line that never moves gives nothing at the wait's timeout", () =>
  scenario("merged", ({ workflows, runId }) =>
    Effect.gen(function* () {
      yield* TestClock.adjust("2 hours");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "timed out");
    }),
  ),
);

it.effect(
  "a restart in the middle of a wait is picked up again, and the pull request is not queued twice",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const houston = yield* fakeHouston;
        const definition = landing();
        const { boot } = yield* primitivesHarness({ definitions: [definition], houston });
        const runId = yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const started = yield* workflows.start(definition.name, {}, { idempotencyKey: "r" });
            yield* workflows.waitFor(started.runId, waiting);
            return started.runId;
          }),
        );
        // The queue lands it while no server runs.
        yield* houston.setQueue(ADDRESS, "merged");
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const done = yield* workflows.waitFor(runId, ended);
            assert.equal(done.result, "merged:12");
          }),
        );
        assert.lengthOf(houston.enqueued, 1);
      }),
    ),
);

it.effect("the queue's refusal to take a pull request pauses the run with its words", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      houston.queueRefusal.reason =
        "The merge queue refused https://github.com/acme/app/pull/12: PR #12 is closed";
      const definition = landing();
      const { boot } = yield* primitivesHarness({ definitions: [definition], houston });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, {}, { idempotencyKey: "x" });
          const paused = yield* workflows.waitFor(runId, (run) => run.status === "paused");
          assert.include(paused.detail ?? "", "PR #12 is closed");
          assert.lengthOf(houston.enqueued, 0);
        }),
      );
    }),
  ),
);

it("a pull request is read from a listing row or from its address, and anything else is refused", () => {
  assert.deepStrictEqual(mergeQueueAddress("t", PULL_REQUEST), ADDRESS);
  assert.deepStrictEqual(
    mergeQueueAddress("t", {
      project: "/home/me/app",
      url: "https://github.com/acme/app/pull/12/",
    }),
    { ...ADDRESS, project: "/home/me/app", url: "https://github.com/acme/app/pull/12/" },
  );
  assert.throws(
    () =>
      mergeQueueAddress('mergeQueue.wait("x")', {
        project: "p1",
        url: "https://github.com/acme/app",
      }),
    /mergeQueue\.wait\("x"\) needs a pull request address.*https:\/\/github\.com\/acme\/app/,
  );
});

const unpermitted = workflow(
  "land-without-permission",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  Effect.fn(function* () {
    const entered = yield* mergeQueue.enqueue("enqueue", PULL_REQUEST);
    return String(entered.number);
  }),
);

it.effect(
  "an enqueue from a workflow that did not declare the permission is refused, saying what to declare",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const houston = yield* fakeHouston;
        const { boot } = yield* primitivesHarness({ definitions: [unpermitted], houston });
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start(unpermitted.name, {}, { idempotencyKey: "u" });
            const paused = yield* workflows.waitFor(runId, (run) => run.status === "paused");
            assert.include(
              paused.detail ?? "",
              'workflow "land-without-permission" does not declare',
            );
            assert.include(paused.detail ?? "", 'permissions: { mergeQueue: "enqueue" }');
            assert.lengthOf(houston.enqueued, 0, "nothing reached the queue");
          }),
        );
      }),
    ),
);
