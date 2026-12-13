import { assert, it } from "@effect/vitest";
import { type ProjectId } from "@houston-app/contracts";
import {
  HoustonMergeQueueError,
  type HoustonMergeQueueSnapshot,
} from "@houston-app/contracts/houston/mergeQueue";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as ProjectService from "../../project/ProjectService.ts";
import type { HoustonMergeQueueService } from "../mergeQueue/Service.ts";
import type {
  HoustonPullRequestAddress,
  MergeQueuePosition,
  WorkflowHoustonError,
} from "./houstonServices.ts";
import { makeMergeQueue, makeMergeQueueLink, standingIn } from "./liveMergeQueue.ts";

const PULL_REQUEST: HoustonPullRequestAddress = {
  project: "project-1",
  number: 12,
  repository: "Acme/App",
  url: "https://github.com/Acme/App/pull/12",
};

const entry = (number: number, repository = "acme/app") => ({ number, repository });
const merged = (number: number, repository = "acme/app") => ({
  kind: "merge" as const,
  number,
  repository,
});
const snapshot = (
  entries: ReadonlyArray<ReturnType<typeof entry>>,
  log: ReadonlyArray<{ kind: string; number: number; repository: string }> = [],
) => ({ entries, log }) as unknown as HoustonMergeQueueSnapshot;

it("a pull request is in line, landed or neither, by its number and repository only", () => {
  assert.equal(standingIn(snapshot([entry(12)]), PULL_REQUEST), "queued");
  assert.equal(standingIn(snapshot([], [merged(12)]), PULL_REQUEST), "merged");
  assert.equal(standingIn(snapshot([entry(13)], [merged(14)]), PULL_REQUEST), "absent");
  // The same number in another repository is another pull request.
  assert.equal(
    standingIn(snapshot([entry(12, "other/repo")], [merged(12, "other/repo")]), PULL_REQUEST),
    "absent",
  );
  // A merge in the log of a pull request that was queued again is still in line.
  assert.equal(standingIn(snapshot([entry(12)], [merged(12)]), PULL_REQUEST), "queued");
  // Only a merge is a landing: a park or a push in the log is not.
  assert.equal(
    standingIn(snapshot([], [{ kind: "park", number: 12, repository: "acme/app" }]), PULL_REQUEST),
    "absent",
  );
});

/** A queue that publishes the snapshots a test puts on it, and answers `get` with the latest. */
const fakeQueue = Effect.gen(function* () {
  const published = yield* Queue.unbounded<HoustonMergeQueueSnapshot>();
  let latest = snapshot([entry(12)]);
  const enqueued: Array<unknown> = [];
  const counts = { subscriptions: 0 };
  const service = {
    subscribe: () =>
      Stream.suspend(() => {
        counts.subscriptions += 1;
        return Stream.concat(Stream.succeed(latest), Stream.fromQueue(published));
      }),
    get: () => Effect.sync(() => latest),
    enqueue: (input: unknown) =>
      Effect.sync(() => {
        enqueued.push(input);
        return {} as never;
      }),
  } as unknown as HoustonMergeQueueService["Service"];
  return {
    service,
    enqueued,
    counts,
    publish: (next: HoustonMergeQueueSnapshot) =>
      Effect.suspend(() => {
        latest = next;
        return Queue.offer(published, next);
      }),
    /** Changes what `get` answers without publishing, as a write the queue has not announced. */
    quietly: (next: HoustonMergeQueueSnapshot) =>
      Effect.sync(() => {
        latest = next;
      }),
  };
});

const projects = {
  getByWorkspaceRoot: (root: string) =>
    Effect.succeed(
      root === "/home/me/app" ? Option.some({ id: "project-1" as ProjectId }) : Option.none(),
    ),
} as unknown as ProjectService.ProjectService["Service"];

const linked = (queue: HoustonMergeQueueService["Service"]) =>
  Effect.gen(function* () {
    const link = yield* makeMergeQueueLink;
    yield* link.set(queue);
    return makeMergeQueue(link, projects);
  });

/** Reads `count` positions on a fiber, once the queue has been subscribed to. */
const collect = Effect.fnUntraced(function* (
  queue: { readonly counts: { readonly subscriptions: number } },
  stream: Stream.Stream<MergeQueuePosition, WorkflowHoustonError>,
  count: number,
) {
  const state = { done: false };
  const fiber = yield* stream.pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.ensuring(Effect.sync(() => void (state.done = true))),
    Effect.forkChild,
  );
  while (queue.counts.subscriptions < 1) yield* Effect.yieldNow;
  // The first snapshot is read once the subscription is open.
  for (let turn = 0; turn < 10; turn += 1) yield* Effect.yieldNow;
  return { fiber, state };
});

it.effect("positions follow the queue's snapshots, and repeat nothing", () =>
  Effect.gen(function* () {
    const queue = yield* fakeQueue;
    const houston = yield* linked(queue.service);
    const { fiber, state } = yield* collect(queue, houston.positions(PULL_REQUEST), 2);
    yield* queue.publish(snapshot([entry(12)]));
    yield* queue.publish(snapshot([entry(13), entry(12)]));
    yield* queue.publish(snapshot([entry(13)], [merged(12)]));
    assert.deepStrictEqual(yield* Fiber.join(fiber), ["queued", "merged"]);
  }),
);

it.effect(
  "a pull request out of line is merged if the log catches up within the grace, not removed",
  () =>
    Effect.gen(function* () {
      const queue = yield* fakeQueue;
      const houston = yield* linked(queue.service);
      const { fiber, state } = yield* collect(queue, houston.positions(PULL_REQUEST), 2);
      // The row is gone, and the merge is written to the log only a moment later.
      yield* queue.publish(snapshot([]));
      yield* TestClock.adjust("2 seconds");
      yield* queue.quietly(snapshot([], [merged(12)]));
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(yield* Fiber.join(fiber), ["queued", "merged"]);
    }),
);

it.effect("a pull request out of line and never logged is removed once the grace has passed", () =>
  Effect.gen(function* () {
    const queue = yield* fakeQueue;
    const houston = yield* linked(queue.service);
    const { fiber, state } = yield* collect(queue, houston.positions(PULL_REQUEST), 2);
    yield* queue.publish(snapshot([]));
    yield* TestClock.adjust("28 seconds");
    assert.isFalse(state.done, "decided before the grace passed");
    yield* TestClock.adjust("4 seconds");
    assert.deepStrictEqual(yield* Fiber.join(fiber), ["queued", "removed"]);
  }),
);

it.effect("a project the queue does not know has nothing in line", () =>
  Effect.gen(function* () {
    const link = yield* makeMergeQueueLink;
    yield* link.set({
      subscribe: () =>
        Stream.fail(
          new HoustonMergeQueueError({
            kind: "not_found",
            message: "no project",
            operation: "houston.mergeQueue.subscribe",
          }),
        ),
    } as unknown as HoustonMergeQueueService["Service"]);
    const houston = makeMergeQueue(link, projects);
    assert.deepStrictEqual(Array.from(yield* Stream.runCollect(houston.positions(PULL_REQUEST))), [
      "removed",
    ]);
  }),
);

it.effect("a queue that fails otherwise fails the stream, naming what failed", () =>
  Effect.gen(function* () {
    const link = yield* makeMergeQueueLink;
    yield* link.set({
      subscribe: () =>
        Stream.fail(
          new HoustonMergeQueueError({
            kind: "remote",
            message: "GitHub is down",
            operation: "houston.mergeQueue.subscribe",
          }),
        ),
    } as unknown as HoustonMergeQueueService["Service"]);
    const failure = yield* Effect.flip(
      Stream.runCollect(makeMergeQueue(link, projects).positions(PULL_REQUEST)),
    );
    assert.include(failure.reason, "Could not follow the merge queue");
    assert.include(failure.reason, "GitHub is down");
  }),
);

it.effect(
  "enqueue passes the pull request's address and the project's id, resolving a folder",
  () =>
    Effect.gen(function* () {
      const queue = yield* fakeQueue;
      const houston = yield* linked(queue.service);
      yield* houston.enqueue(PULL_REQUEST);
      yield* houston.enqueue({ ...PULL_REQUEST, project: "/home/me/app" });
      assert.deepStrictEqual(queue.enqueued, [
        { projectId: "project-1", pullRequest: "https://github.com/Acme/App/pull/12" },
        { projectId: "project-1", pullRequest: "https://github.com/Acme/App/pull/12" },
      ]);
      const unknown = yield* Effect.flip(houston.enqueue({ ...PULL_REQUEST, project: "/nowhere" }));
      assert.include(unknown.reason, "No project is registered at /nowhere");
    }),
);

it.effect("the queue's refusal reaches the workflow with the queue's words and the address", () =>
  Effect.gen(function* () {
    const link = yield* makeMergeQueueLink;
    yield* link.set({
      enqueue: () =>
        Effect.fail(
          new HoustonMergeQueueError({
            kind: "invalid",
            message: "PR #12 is closed; only an open pull request joins the merge queue",
            operation: "houston.mergeQueue.enqueue",
          }),
        ),
    } as unknown as HoustonMergeQueueService["Service"]);
    const refused = yield* Effect.flip(makeMergeQueue(link, projects).enqueue(PULL_REQUEST));
    assert.include(refused.reason, "https://github.com/Acme/App/pull/12");
    assert.include(refused.reason, "PR #12 is closed");
  }),
);

it.effect("before the server hands the queue over, a call says so instead of hanging", () =>
  Effect.gen(function* () {
    const link = yield* makeMergeQueueLink;
    const houston = makeMergeQueue(link, projects);
    const enqueue = yield* Effect.flip(houston.enqueue(PULL_REQUEST));
    assert.include(enqueue.reason, "not reachable from workflows");
    const positions = yield* Effect.flip(Stream.runCollect(houston.positions(PULL_REQUEST)));
    assert.include(positions.reason, "not reachable from workflows");
  }),
);
