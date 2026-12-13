import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { issues, pullRequests } from "../../workflows/forgeApi.ts";
import { type WorkflowRun } from "../../workflows/WorkflowStore.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { workflow } from "../../workflows/workflow.ts";
import { type IssueDetail, unavailable, WorkflowForge } from "../../workflows/WorkflowForge.ts";
import { primitivesHarness } from "./workflowTestkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const ISSUE = { project: "/home/me/app", url: "https://github.com/me/app/issues/4" };
const PULL = { project: "/home/me/app", url: "https://github.com/me/app/pull/7" };

/** A tracker and a git host whose answers the test changes while a wait is open. */
const fakeHost = () => {
  const issue = {
    state: { category: "open", name: "open" } as { category: string; name: string },
    labels: [] as Array<{ name: string }>,
    events: [] as Array<{ kind: string; createdAt: string }>,
    url: ISSUE.url,
  };
  const pull = {
    state: "open",
    reviewDecision: undefined as string | undefined,
    comments: [] as Array<string>,
  };
  const reads = { issue: 0, pull: 0 };
  const service = WorkflowForge.of({
    ...unavailable,
    issues: {
      ...unavailable.issues,
      read: () =>
        Effect.sync(() => {
          reads.issue++;
          return structuredClone(issue) as unknown as IssueDetail;
        }),
    },
    pullRequests: {
      ...unavailable.pullRequests,
      read: () =>
        Effect.sync(
          () =>
            ({
              state: pull.state,
              checks: [],
              mergeability: "mergeable",
              url: PULL.url,
              ...(pull.reviewDecision === undefined ? {} : { reviewDecision: pull.reviewDecision }),
            }) as never,
        ).pipe(Effect.tap(() => Effect.sync(() => void reads.pull++))),
      commentTimes: () => Effect.succeed([...pull.comments]),
    },
  });
  return { issue, pull, reads, service };
};

const Ended = Schema.String;
const watchIssue = (until: "closed" | "reopened" | "labeled", label?: string) =>
  workflow(
    `issue-${until}`,
    { version: 1, payload: Schema.Struct({}), returns: Ended },
    Effect.fn(function* () {
      const standing = yield* issues.wait(
        "issue",
        ISSUE,
        {
          until,
          ...(label === undefined ? {} : { label }),
          timeout: "2 hours",
        },
      );
      return Option.match(standing, {
        onNone: () => "timed out",
        onSome: (one) => `${one.state}:${one.labels.join(",")}`,
      });
    }),
  );
const watchPull = (until: "approved" | "changes-requested" | "commented") =>
  workflow(
    `pull-${until}`,
    { version: 1, payload: Schema.Struct({}), returns: Ended },
    Effect.fn(function* () {
      const standing = yield* pullRequests.wait("pull", PULL, { until, timeout: "2 hours" });
      return Option.match(standing, {
        onNone: () => "timed out",
        onSome: (one) => `${one.state}:${one.review ?? "-"}`,
      });
    }),
  );

const waiting = (run: WorkflowRun) => run.status === "waiting" && run.detail === "issue";
const waitingPull = (run: WorkflowRun) => run.status === "waiting" && run.detail === "pull";
const ended = (run: WorkflowRun) => run.status === "completed";

const run = <A, E>(
  host: ReturnType<typeof fakeHost>,
  definition: ReturnType<typeof watchIssue>,
  body: (
    workflows: Workflows.Workflows["Service"],
    runId: string,
  ) => Effect.Effect<A, E, never>,
  isWaiting: (run: WorkflowRun) => boolean = waiting,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const { boot } = yield* primitivesHarness({ definitions: [definition], forge: host.service });
      return yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, {}, { idempotencyKey: "k" });
          yield* workflows.waitFor(runId, isWaiting);
          return yield* body(workflows, runId);
        }),
        [definition],
      );
    }),
  );

it.effect("an issue wait ends when the issue is closed", () => {
  const host = fakeHost();
  return run(host, watchIssue("closed"), (workflows, runId) =>
    Effect.gen(function* () {
      yield* TestClock.adjust("5 minutes");
      host.issue.state = { category: "closed", name: "closed" };
      yield* TestClock.adjust("2 minutes");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "closed:");
    }),
  );
});

it.effect("an issue wait ends once the issue carries the label, and not for another one", () => {
  const host = fakeHost();
  return run(host, watchIssue("labeled", "ready"), (workflows, runId) =>
    Effect.gen(function* () {
      host.issue.labels = [{ name: "bug" }];
      yield* TestClock.adjust("3 minutes");
      assert.equal((yield* workflows.get(runId)).run.status, "waiting");
      host.issue.labels = [{ name: "bug" }, { name: "ready" }];
      yield* TestClock.adjust("2 minutes");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "open:bug,ready");
    }),
  );
});

it.effect("an issue wait for a reopening counts a reopening after it began, not an earlier one", () => {
  const host = fakeHost();
  host.issue.events = [{ kind: "reopened", createdAt: "1960-01-01T00:00:00.000Z" }];
  return run(host, watchIssue("reopened"), (workflows, runId) =>
    Effect.gen(function* () {
      yield* TestClock.adjust("5 minutes");
      assert.equal((yield* workflows.get(runId)).run.status, "waiting");
      host.issue.events.push({ kind: "reopened", createdAt: "2999-01-01T00:00:00.000Z" });
      yield* TestClock.adjust("2 minutes");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "open:");
    }),
  );
});

it.effect("an issue wait that nothing satisfies gives nothing at its timeout", () => {
  const host = fakeHost();
  return run(host, watchIssue("closed"), (workflows, runId) =>
    Effect.gen(function* () {
      yield* TestClock.adjust("3 hours");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "timed out");
    }),
  );
});

it.effect("issues.wait refuses a missing label and an unknown until, naming them", () =>
  Effect.sync(() => {
    assert.throws(
      () => issues.wait("w", ISSUE, { until: "labeled" }),
      /needs the label to wait for/,
    );
    assert.throws(
      () => issues.wait("w", ISSUE, { until: "closed", label: "x" }),
      /was given label x but waits until closed/,
    );
    assert.throws(
      () => issues.wait("w", ISSUE, { until: "solved" as never }),
      /cannot wait until solved: until is one of closed, reopened, labeled/,
    );
  }),
);

it.effect("pullRequests.wait refuses an until it does not know, naming the ones it does", () =>
  Effect.sync(() => {
    assert.throws(
      () => pullRequests.wait("w", PULL, { until: "reviewed" as never }),
      /cannot wait until reviewed: until is one of checks, merged, closed, approved, changes-requested, commented/,
    );
  }),
);

it.effect("a pull request wait ends when the reviews approve it", () => {
  const host = fakeHost();
  return run(
    host,
    watchPull("approved"),
    (workflows, runId) =>
      Effect.gen(function* () {
        host.pull.reviewDecision = "changes-requested";
        yield* TestClock.adjust("3 minutes");
        assert.equal((yield* workflows.get(runId)).run.status, "waiting");
        host.pull.reviewDecision = "approved";
        yield* TestClock.adjust("2 minutes");
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "open:approved");
      }),
    waitingPull,
  );
});

it.effect("a pull request wait for changes ends on a request for them, and on a merge", () => {
  const host = fakeHost();
  return run(
    host,
    watchPull("changes-requested"),
    (workflows, runId) =>
      Effect.gen(function* () {
        host.pull.state = "merged";
        yield* TestClock.adjust("2 minutes");
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "merged:none");
      }),
    waitingPull,
  );
});

it.effect("a pull request wait for a comment ignores the ones before it began", () => {
  const host = fakeHost();
  host.pull.comments = ["1960-01-01T00:00:00.000Z"];
  return run(
    host,
    watchPull("commented"),
    (workflows, runId) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("5 minutes");
        assert.equal((yield* workflows.get(runId)).run.status, "waiting");
        host.pull.comments.push("2999-01-01T00:00:00.000Z");
        yield* TestClock.adjust("2 minutes");
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "open:none");
      }),
    waitingPull,
  );
});
