// @effect-diagnostics nodeBuiltinImport:off - the tests build real folders and watch them.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { type WorkflowRun } from "../../workflows/WorkflowStore.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { workflow } from "../../workflows/workflow.ts";
import { fileStates, resolveWatchable } from "./fileWatch.ts";
import { fs } from "./fsApi.ts";
import { fakeHouston, primitivesHarness } from "./primitives.testkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const ROOT = NodeFS.realpathSync(NodeOS.tmpdir());
const FILE = NodePath.join(ROOT, "houston-fs-wait-project", "build", "out.txt");

const watching = (until: "changed" | "exists" | "removed", path = FILE) =>
  workflow(
    `fs-${until}`,
    { version: 1, payload: Schema.Struct({}), returns: Schema.String },
    Effect.fn(function* () {
      const reached = yield* fs.wait("file", path, { until, timeout: "1 hour" });
      return Option.match(reached, {
        onNone: () => "timed out",
        onSome: (one) => `${one.until}:${one.exists}`,
      });
    }),
  );
const waiting = (run: WorkflowRun) => run.status === "waiting" && run.detail === "file";
const ended = (run: WorkflowRun) => run.status === "completed";

const scenario = <A, E>(
  until: "changed" | "exists" | "removed",
  body: (input: {
    houston: Effect.Success<typeof fakeHouston>;
    workflows: Workflows.Workflows["Service"];
    runId: string;
  }) => Effect.Effect<A, E, never>,
  initial?: { exists: boolean; modifiedMs: number | null },
) =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      houston.roots.push(NodePath.join(ROOT, "houston-fs-wait-project"));
      if (initial !== undefined) yield* houston.setFile(FILE, initial);
      const definition = watching(until);
      const { boot } = yield* primitivesHarness({ definitions: [definition], houston });
      return yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, {}, { idempotencyKey: "k" });
          yield* workflows.waitFor(runId, waiting);
          return yield* body({ houston, workflows, runId });
        }),
        [definition],
      );
    }),
  );

it.effect("a file wait for existence ends when the file appears, with no polling", () =>
  scenario("exists", ({ houston, workflows, runId }) =>
    Effect.gen(function* () {
      yield* houston.first.fileSubscription;
      yield* TestClock.adjust("30 minutes");
      assert.equal((yield* workflows.get(runId)).run.status, "waiting");
      assert.equal(houston.counts.fileSubscriptions, 1, "one subscription, not one per sweep");
      yield* houston.setFile(FILE, { exists: true, modifiedMs: 5_000 });
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "exists:true");
    }),
  ),
);

it.effect("a file that already exists ends a wait for existence at once", () =>
  scenario(
    "exists",
    ({ workflows, runId }) =>
      Effect.gen(function* () {
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "exists:true");
      }),
    { exists: true, modifiedMs: 1 },
  ),
);

it.effect("a wait for removal ends when the file goes", () =>
  scenario(
    "removed",
    ({ houston, workflows, runId }) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("10 minutes");
        assert.equal((yield* workflows.get(runId)).run.status, "waiting");
        yield* houston.setFile(FILE, { exists: false, modifiedMs: null });
        const done = yield* workflows.waitFor(runId, ended);
        assert.equal(done.result, "removed:false");
      }),
    { exists: true, modifiedMs: 1 },
  ),
);

it.effect(
  "a wait for a change ignores a file written before it began, and sees a later write",
  () =>
    scenario(
      "changed",
      ({ houston, workflows, runId }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("10 minutes");
          assert.equal((yield* workflows.get(runId)).run.status, "waiting");
          // The wait opened at the test clock's epoch, so a write in 1999 is before it.
          yield* houston.setFile(FILE, { exists: true, modifiedMs: Date.UTC(2999, 0, 1) });
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "changed:true");
        }),
      { exists: true, modifiedMs: -1_000 },
    ),
);

/** A file wait started when the server's clock is far ahead of the file system's. */
const skewed = <A, E>(
  until: "changed" | "exists" | "removed",
  initial: { exists: boolean; modifiedMs: number | null },
  body: (input: {
    houston: Effect.Success<typeof fakeHouston>;
    workflows: Workflows.Workflows["Service"];
    runId: string;
  }) => Effect.Effect<A, E, never>,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      houston.roots.push(NodePath.join(ROOT, "houston-fs-wait-project"));
      yield* houston.setFile(FILE, initial);
      const definition = watching(until);
      const { boot } = yield* primitivesHarness({ definitions: [definition], houston });
      yield* TestClock.setTime(Date.parse("2026-01-01T12:00:00Z"));
      return yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, {}, { idempotencyKey: "k" });
          yield* workflows.waitFor(runId, waiting);
          return yield* body({ houston, workflows, runId });
        }),
        [definition],
      );
    }),
  );

it.effect(
  "a change is judged against the file's own time at open, so a file system behind the server's clock still counts",
  () =>
    skewed(
      "changed",
      { exists: true, modifiedMs: Date.parse("2025-06-01T00:00:00Z") },
      ({ houston, workflows, runId }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("1 minute");
          assert.equal((yield* workflows.get(runId)).run.status, "waiting");
          // Written a minute later by the file system's clock, which is months behind the server's.
          yield* houston.setFile(FILE, {
            exists: true,
            modifiedMs: Date.parse("2025-06-01T00:01:00Z"),
          });
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "changed:true");
        }),
    ),
);

it.effect("a file seen again with the time it had at open is not a change", () =>
  skewed("changed", { exists: true, modifiedMs: 42_000 }, ({ houston, workflows, runId }) =>
    Effect.gen(function* () {
      yield* houston.setFile(FILE, { exists: true, modifiedMs: 42_000 });
      yield* TestClock.adjust("1 minute");
      assert.equal((yield* workflows.get(runId)).run.status, "waiting");
      yield* houston.setFile(FILE, { exists: true, modifiedMs: 43_000 });
      assert.equal((yield* workflows.waitFor(runId, ended)).result, "changed:true");
    }),
  ),
);

it.effect("a file created after the wait opened is a change, whatever time it carries", () =>
  skewed("changed", { exists: false, modifiedMs: null }, ({ houston, workflows, runId }) =>
    Effect.gen(function* () {
      yield* houston.setFile(FILE, { exists: true, modifiedMs: 1 });
      assert.equal((yield* workflows.waitFor(runId, ended)).result, "changed:true");
    }),
  ),
);

it.effect("a wait that nothing satisfies gives nothing at its timeout", () =>
  scenario("changed", ({ workflows, runId }) =>
    Effect.gen(function* () {
      yield* TestClock.adjust("2 hours");
      const done = yield* workflows.waitFor(runId, ended);
      assert.equal(done.result, "timed out");
    }),
  ),
);

it.effect("a restart in the middle of a wait is picked up again", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      houston.roots.push(NodePath.join(ROOT, "houston-fs-wait-project"));
      const definition = watching("exists");
      const { boot } = yield* primitivesHarness({ definitions: [definition], houston });
      const runId = yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const started = yield* workflows.start(definition.name, {}, { idempotencyKey: "r" });
          yield* workflows.waitFor(started.runId, waiting);
          return started.runId;
        }),
      );
      // The file appears while no server runs.
      yield* houston.setFile(FILE, { exists: true, modifiedMs: 5_000 });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const done = yield* workflows.waitFor(runId, ended);
          assert.equal(done.result, "exists:true");
        }),
      );
    }),
  ),
);

it.effect("a path outside every registered project is refused, naming it", () =>
  inEnvironment(
    Effect.gen(function* () {
      const houston = yield* fakeHouston;
      houston.roots.push(NodePath.join(ROOT, "houston-fs-wait-project"));
      const definition = watching("exists", "/etc/hostname");
      const { boot } = yield* primitivesHarness({ definitions: [definition], houston });
      yield* boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(definition.name, {}, { idempotencyKey: "o" });
          // A step that fails pauses the run with its reason, for a person to read.
          const paused = yield* workflows.waitFor(runId, (run) => run.status === "paused");
          assert.include(paused.detail ?? "", "/etc/hostname");
          assert.include(paused.detail ?? "", "outside every project registered in Houston");
        }),
      );
    }),
  ),
);

it.effect(
  "a file in a worktree Houston made for a project may be watched, and one beside it may not",
  () =>
    inEnvironment(
      Effect.gen(function* () {
        const houston = yield* fakeHouston;
        const worktree = NodePath.join(ROOT, "houston-fs-worktrees", "app", "feature-a");
        houston.worktrees.push(worktree);
        const inside = NodePath.join(worktree, "src", "out.txt");
        assert.equal(yield* houston.service.files.resolve(inside), inside);
        const beside = yield* Effect.flip(
          houston.service.files.resolve(
            NodePath.join(ROOT, "houston-fs-worktrees", "app", "other"),
          ),
        );
        assert.include(beside.reason, "every worktree Houston made");
      }),
    ),
);

it.effect("resolveWatchable keeps a path in its project, through .. and links", () =>
  inEnvironment(
    Effect.gen(function* () {
      const base = NodeFS.mkdtempSync(NodePath.join(ROOT, "houston-fs-resolve-"));
      const project = NodePath.join(base, "project");
      const outside = NodePath.join(base, "outside");
      NodeFS.mkdirSync(project);
      NodeFS.mkdirSync(outside);
      NodeFS.symlinkSync(outside, NodePath.join(project, "link"));
      try {
        const inside = yield* resolveWatchable([project], NodePath.join(project, "a", "b.txt"));
        assert.equal(inside, NodePath.join(project, "a", "b.txt"));
        for (const bad of [
          NodePath.join(project, "..", "outside", "x"),
          NodePath.join(project, "link", "x"),
          "relative/path.txt",
        ]) {
          const refused = yield* Effect.flip(resolveWatchable([project], bad));
          assert.include(refused.reason, bad);
        }
        const none = yield* Effect.flip(resolveWatchable([], NodePath.join(project, "a")));
        assert.include(none.reason, "none is registered");
      } finally {
        NodeFS.rmSync(base, { recursive: true, force: true });
      }
    }),
  ),
);

it.live("the file system watcher reports a file appearing, changing and going", () =>
  Effect.gen(function* () {
    const base = NodeFS.mkdtempSync(NodePath.join(ROOT, "houston-fs-live-"));
    const path = NodePath.join(base, "deep", "er", "file.txt");
    try {
      const seen = yield* Queue.unbounded<boolean>();
      // The next report of the file that says `expected`, or a failure after five real seconds.
      const reachedAt = (expected: boolean) =>
        Effect.gen(function* () {
          let latest: boolean | undefined;
          while (latest !== expected) latest = yield* Queue.take(seen);
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.catchTags({
            TimeoutError: () => Effect.sync(() => assert.fail(`never saw exists=${expected}`)),
          }),
        );
      yield* Stream.runForEach(fileStates(path), (state) => Queue.offer(seen, state.exists)).pipe(
        Effect.forkScoped,
      );
      yield* reachedAt(false);
      // Folders that do not exist yet when watching starts: watching moves down as they appear.
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(path, "one");
      yield* reachedAt(true);
      NodeFS.rmSync(path);
      yield* reachedAt(false);
    } finally {
      NodeFS.rmSync(base, { recursive: true, force: true });
    }
  }).pipe(Effect.scoped),
);
