// @effect-diagnostics nodeBuiltinImport:off - the tests build real folders and stand in for the native watcher.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { type WorkflowRun } from "../../workflows/WorkflowStore.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { workflow } from "../../workflows/workflow.ts";
import { fileStates } from "./fileWatch.ts";
import { fs } from "./fsApi.ts";
import { mergeQueue } from "./mergeQueueApi.ts";
import { shareThreadStates } from "./sharedStates.ts";
import { threads } from "./threadsApi.ts";
import { fakeHouston, primitivesHarness } from "./primitives.testkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const probing = workflow(
  "lifecycle-probe",
  {
    version: 1,
    payload: Schema.Struct({ thread: Schema.String }),
    returns: Schema.String,
  },
  Effect.fn(function* ({ thread }) {
    const reached = yield* threads.wait(
      "probe",
      { threadId: thread },
      { until: "settled", timeout: "30 minutes" },
    );
    return Option.match(reached, { onNone: () => "timed out", onSome: (one) => one.status });
  }),
);

const waiting = (run: WorkflowRun) => run.status === "waiting" && run.detail === "probe";
const ended = (run: WorkflowRun) => run.status === "completed";

/** Changes the thread the way events do, and lets what listens to them run. */
const churn = (houston: Effect.Success<typeof fakeHouston>, threadId: string) =>
  Effect.gen(function* () {
    for (let round = 0; round < 3; round++) {
      yield* houston.set(threadId, round % 2 === 0 ? ["idle"] : []);
      yield* TestClock.adjust("1 second");
    }
  });

it.effect("a wait that timed out stops watching its thread", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot, clock } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("busy", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "lifecycle-probe",
            { thread: "busy" },
            { idempotencyKey: "timeout" },
          );
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "timed out");
          yield* clock.close;
          const reads = houston.counts.reads;
          yield* churn(houston, "busy");
          assert.equal(
            houston.counts.reads,
            reads,
            "a thread's events after the wait ended cause no reads",
          );
        }),
      );
    }),
  ),
);

it.effect("a cancelled run stops watching its thread", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot, clock } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("busy", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "lifecycle-probe",
            { thread: "busy" },
            { idempotencyKey: "cancel" },
          );
          yield* workflows.waitFor(runId, waiting);
          yield* workflows.cancel(runId, "not needed");
          yield* clock.close;
          const reads = houston.counts.reads;
          yield* churn(houston, "busy");
          assert.equal(
            houston.counts.reads,
            reads,
            "a thread's events after the run was cancelled cause no reads",
          );
        }),
      );
    }),
  ),
);

it.effect("waits on one thread share one subscription to it", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      yield* houston.set("shared", []);
      const sharing = yield* shareThreadStates(houston.service);
      const heard = new Array<number>(1000).fill(0);
      const fibers = yield* Effect.forEach(
        heard,
        (_, index) =>
          Effect.forkScoped(
            Stream.runForEach(sharing.states("shared"), () =>
              Effect.sync(() => {
                heard[index]!++;
              }),
            ),
          ),
        { concurrency: "unbounded" },
      );
      yield* houston.first.read;
      yield* TestClock.adjust("1 second");
      assert.equal(houston.counts.subscriptions, 1, "one subscription for a thousand waits");
      yield* houston.set("shared", ["settled"]);
      yield* TestClock.adjust("1 second");
      assert.isTrue(
        heard.every((count) => count >= 2),
        "every wait heard the first state and the change",
      );
      const reads = houston.counts.reads;
      // Every one leaves: the subscription goes with the last, and nothing reads after.
      yield* Effect.forEach(fibers, Fiber.interrupt, { discard: true });
      yield* churn(houston, "shared");
      assert.equal(houston.counts.reads, reads, "no read once no wait is left");
      // A later wait opens a subscription again, and is given the state as it stands.
      let late = 0;
      yield* Effect.forkScoped(
        Stream.runForEach(sharing.states("shared"), () =>
          Effect.sync(() => {
            late++;
          }),
        ),
      );
      yield* TestClock.adjust("1 second");
      assert.equal(houston.counts.subscriptions, 2);
      assert.isAtLeast(late, 1);
    }),
  ),
);

it.effect("waits of many runs on one thread open one subscription", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("crowded", []);
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const runIds = yield* Effect.forEach(
            Array.from({ length: 12 }, (_, index) => index),
            (index) =>
              workflows
                .start("lifecycle-probe", { thread: "crowded" }, { idempotencyKey: `run-${index}` })
                .pipe(Effect.map((started) => started.runId)),
          );
          for (const runId of runIds) yield* workflows.waitFor(runId, waiting);
          yield* houston.first.read;
          assert.equal(houston.counts.subscriptions, 1);
          yield* houston.set("crowded", ["settled"]);
          for (const runId of runIds) {
            assert.equal((yield* workflows.waitFor(runId, ended)).result, "settled");
          }
        }),
      );
    }),
  ),
);

const paused = (run: WorkflowRun) => run.status === "paused";

it.effect(
  "a thread that cannot be read fails the wait after five tries, and resuming watches again",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const houston = yield* fakeHouston;
        const { boot } = yield* primitivesHarness({ definitions: [probing], houston });
        yield* houston.set("broken", []);
        houston.failures.thread = "the event store of thread broken cannot be read";
        yield* boot(
          Effect.gen(function* () {
            const workflows = yield* Workflows.Workflows;
            const { runId } = yield* workflows.start(
              "lifecycle-probe",
              { thread: "broken" },
              { idempotencyKey: "unreadable" },
            );
            const stopped = yield* workflows.waitFor(runId, paused);
            assert.include(stopped.detail ?? "", "failed 5 times in a row (limit 5)");
            assert.include(stopped.detail ?? "", "the event store of thread broken cannot be read");
            const { steps } = yield* workflows.get(runId);
            const failed = steps.find((one) => one.name === "probe");
            assert.equal(failed?.status, "failed");
            assert.include(failed?.detail ?? "", "cannot be read");
            // The source is back: resuming opens the wait again and it is ended by the thread.
            delete houston.failures.thread;
            yield* workflows.resume(runId);
            yield* workflows.waitFor(runId, waiting);
            yield* houston.set("broken", ["settled"]);
            assert.equal((yield* workflows.waitFor(runId, ended)).result, "settled");
          }),
        );
      }),
    ),
);

it.effect("a failure that clears within the tries does not end the wait", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [probing], houston });
      yield* houston.set("flaky", []);
      houston.failures.thread = "one bad moment";
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "lifecycle-probe",
            { thread: "flaky" },
            { idempotencyKey: "flaky" },
          );
          // Two sweeps' worth of failures, then it works again.
          yield* TestClock.adjust("40 seconds");
          delete houston.failures.thread;
          yield* workflows.waitFor(runId, waiting);
          yield* TestClock.adjust("20 seconds");
          yield* houston.set("flaky", ["settled"]);
          assert.equal((yield* workflows.waitFor(runId, ended)).result, "settled");
        }),
      );
    }),
  ),
);

const ROOT = NodeFS.realpathSync(NodeOS.tmpdir());
const PROJECT = NodePath.join(ROOT, "houston-lifecycle-project");
const FILE = NodePath.join(PROJECT, "out.txt");
const fileWaiting = workflow(
  "lifecycle-file",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  Effect.fn(function* () {
    const reached = yield* fs.wait("file", FILE, { until: "exists", timeout: "1 hour" });
    return Option.match(reached, { onNone: () => "timed out", onSome: (one) => one.until });
  }),
);

it.effect("a wait on a file in a project that was removed fails with the reason", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      houston.roots.push(PROJECT);
      const { boot, clock } = yield* primitivesHarness({ definitions: [fileWaiting], houston });
      const runId = yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(
            "lifecycle-file",
            {},
            { idempotencyKey: "gone" },
          );
          yield* workflows.waitFor(
            runId,
            (run) => run.status === "waiting" && run.detail === "file",
          );
          return runId;
        }),
      );
      // The project is unregistered while the server is down.
      yield* clock.open;
      houston.roots.length = 0;
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const stopped = yield* workflows.waitFor(runId, paused);
          assert.include(stopped.detail ?? "", "failed 5 times in a row");
          assert.include(stopped.detail ?? "", "outside every project registered in Houston");
        }),
      );
    }),
  ),
);

const landing = workflow(
  "lifecycle-queue",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  Effect.fn(function* () {
    const left = yield* mergeQueue.wait(
      "landed",
      { projectId: ProjectId.make("p1"), host: "github.com", repository: "acme/app", number: 3 },
      { until: "merged", timeout: "1 hour" },
    );
    return Option.match(left, { onNone: () => "timed out", onSome: (one) => one.outcome });
  }),
);

it.effect("a merge queue whose link is not set fails the wait with the reason", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      const { boot } = yield* primitivesHarness({ definitions: [landing], houston });
      houston.failures.queue = "The merge queue is not connected on this server.";
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start("lifecycle-queue", {}, { idempotencyKey: "q" });
          const stopped = yield* workflows.waitFor(runId, paused);
          assert.include(stopped.detail ?? "", "failed 5 times in a row (limit 5)");
          assert.include(stopped.detail ?? "", "The merge queue is not connected on this server.");
        }),
      );
    }),
  ),
);

/** A stand-in for `fs.watch` that keeps what it opened, and can run out of watchers. */
const standInWatch = () => {
  const opened: Array<{ folder: string; closed: boolean; watcher: NodeEvents.EventEmitter }> = [];
  const limit: { reason?: string } = {};
  const watch = ((folder: string) => {
    if (limit.reason !== undefined) throw new Error(limit.reason);
    const watcher = Object.assign(new NodeEvents.EventEmitter(), {
      close: () => {
        entry.closed = true;
      },
    });
    const entry = { folder, closed: false, watcher };
    opened.push(entry);
    return watcher;
  }) as unknown as typeof NodeFS.watch;
  return { watch, opened, limit };
};

it.live(
  "a file watcher that reported an error is opened again, and one that cannot be fails the stream",
  () =>
    Effect.gen(function* () {
      const base = NodeFS.mkdtempSync(NodePath.join(ROOT, "houston-fs-dead-"));
      try {
        const stand = standInWatch();
        const states = yield* Queue.unbounded<boolean>();
        const failure = yield* Queue.unbounded<string>();
        yield* Stream.runForEach(
          fileStates(NodePath.join(base, "file.txt"), { watch: stand.watch }),
          (state) => Queue.offer(states, state.exists),
        ).pipe(
          Effect.catch((error) => Queue.offer(failure, error.reason)),
          Effect.forkScoped,
        );
        assert.isFalse(yield* Queue.take(states).pipe(Effect.timeout("5 seconds")));
        assert.lengthOf(stand.opened, 1);
        // The watcher dies, and the folder it watched is the same.
        stand.opened[0]!.watcher.emit("error", new Error("EIO: the watched folder went away"));
        assert.isFalse(yield* Queue.take(states).pipe(Effect.timeout("5 seconds")));
        assert.lengthOf(stand.opened, 2, "a second watcher was opened on the same folder");
        assert.isTrue(stand.opened[0]!.closed);
        assert.equal(stand.opened[1]!.folder, base);
        // The next one cannot be opened.
        stand.limit.reason = "ENOSPC: System limit for number of file watchers reached";
        stand.opened[1]!.watcher.emit("error", new Error("EIO"));
        const reason = yield* Queue.take(failure).pipe(Effect.timeout("5 seconds"));
        assert.include(reason, "ENOSPC");
        assert.include(reason, base);
      } finally {
        NodeFS.rmSync(base, { recursive: true, force: true });
      }
    }).pipe(Effect.scoped),
);

it.live(
  "a watched path whose link was swapped for another is refused before the file is read",
  () =>
    Effect.gen(function* () {
      const base = NodeFS.mkdtempSync(NodePath.join(ROOT, "houston-fs-swap-"));
      try {
        const stand = standInWatch();
        const watched = NodePath.join(base, "file.txt");
        let resolves: string = watched;
        const states = yield* Queue.unbounded<boolean>();
        const failure = yield* Queue.unbounded<string>();
        yield* Stream.runForEach(
          fileStates(watched, { watch: stand.watch, resolve: () => Effect.succeed(resolves) }),
          (state) => Queue.offer(states, state.exists),
        ).pipe(
          Effect.catch((error) => Queue.offer(failure, error.reason)),
          Effect.forkScoped,
        );
        assert.isFalse(yield* Queue.take(states).pipe(Effect.timeout("5 seconds")));
        // The link now leads somewhere else, outside what the wait was allowed.
        resolves = "/etc/hostname";
        stand.opened[0]!.watcher.emit("error", new Error("poke"));
        const reason = yield* Queue.take(failure).pipe(Effect.timeout("5 seconds"));
        assert.include(reason, watched);
        assert.include(reason, "/etc/hostname");
      } finally {
        NodeFS.rmSync(base, { recursive: true, force: true });
      }
    }).pipe(Effect.scoped),
);
