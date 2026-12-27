import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- an independent hash of what the test forges.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a synchronous temporary copy for the module runner.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a synchronous temporary copy for the module runner.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { type AgentResult, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import { type WorkflowDefinition } from "./workflow.ts";
import * as Workflows from "./Workflows.ts";
import { createWorkflowTables } from "../houston/workflows/migration.ts";
import * as Approvals from "../houston/workflows/approvals.ts";
import { approveAndStart } from "../houston/workflows/approveAndStart.ts";
import * as BundleLoader from "../houston/workflows/bundleLoader.ts";
import * as HookTokens from "../houston/workflows/hookTokens.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as HoustonSecrets from "../houston/secrets/HoustonSecrets.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import { databaseFileLayer } from "../testUtils/databaseFile.ts";

/** Waits to be let go. */
const hold = `T3.workflow("hold", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.map(T3.wait("go", { returns: Schema.String }), (said) => Option.getOrElse(said, () => "nobody")),
);
`;
const greet = (says: string) => `const { workflow } = T3;
workflow("greet", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.succeed(${JSON.stringify(says)}),
);
`;

/** The signing key an approval needs, in a store that lives as long as the test. */
const memorySecretStore = Layer.sync(ServerSecretStore.ServerSecretStore, () => {
  const stored = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) => Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing) return existing;
        const value = new Uint8Array(bytes).fill(7);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
});

/**
 * Vitest's module runner loads files its own way and cannot see code that exists only in memory,
 * so these tests import an approved bundle from a temporary copy of its registered files. Node's
 * own loader, with the hooks that serve the bundle from memory, is exercised in a child process.
 */
const importFromTemporaryCopy: WorkflowRuntime.ModuleImporter = (url) => {
  const suffix = /\?\d+$/.exec(url)?.[0] ?? "";
  const entry = NodeURL.fileURLToPath(url.replace(/\?\d+$/, ""));
  const directory = BundleLoader.bundleOf(entry)!;
  const copy = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-bundle-"));
  for (const [relative, source] of BundleLoader.filesOf(directory)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(copy, relative)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(copy, relative), source);
  }
  const target = NodePath.join(copy, NodePath.relative(directory, entry));
  return import(NodeURL.pathToFileURL(target).href + suffix);
};

/** While set, the approved permissions `trusting.inspect` reports, as if the reading had missed some. */
const approvedPermissionsSeenAs: { permissions: ReadonlyArray<string> | undefined } = {
  permissions: undefined,
};

/** Asks for the approval of `name` and confirms it as a person's client would, with the code. */
const confirm = Effect.fn("confirm")(function* (
  definitions: WorkflowRuntime.WorkflowDefinitions["Service"],
  name: string,
  hash: string,
) {
  const { request } = yield* definitions.requestApproval(name, hash);
  return yield* definitions.approve(name, hash, request.code);
});

/**
 * A folder holding `hold.ts`, and the workflow runtime over it on a fresh database. `engine`
 * stands in for the real one, which needs the clock to run for as long as it is up.
 */
const setup = Effect.fn("setup")(function* (
  wrap: (
    fileSystem: FileSystem.FileSystem,
    folder: { readonly path: string; readonly info: FileSystem.File.Info },
  ) => FileSystem.FileSystem = (fileSystem) => fileSystem,
  engine?: (definitions: ReadonlyArray<WorkflowDefinition>) => Layer.Layer<Workflows.Workflows>,
  agents?: WorkflowAgents["Service"],
  store?: typeof WorkflowStore.layer,
  trust = true,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-workflow-defs-" });
  const directory = path.join(home, "workflows");
  const at = (name: string) => path.join(directory, name);
  yield* fileSystem.makeDirectory(directory);
  yield* fileSystem.writeFileString(at("hold.ts"), hold);
  const database = databaseFileLayer(path.join(home, "state.sqlite"));
  yield* Effect.provide(createWorkflowTables, database);
  const folder = { path: directory, info: yield* fileSystem.stat(directory) };
  const approvalContext = yield* Layer.build(
    Approvals.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          database,
          NodePlatformCrypto.layer,
          NodeServices.layer,
          memorySecretStore,
          Layer.succeed(ServerConfig.ServerConfig, {
            workflowBundlesDir: path.join(home, "bundles"),
          } as ServerConfig.ServerConfig["Service"]),
        ),
      ),
    ),
  );
  const approvals = Context.get(approvalContext, Approvals.WorkflowApprovals);
  // Most tests are about what a file does once it runs, so a file is approved as it is found. One at
  // a time: a load and the folder watch can find it at once, and the second request would replace
  // the first while that one is being confirmed.
  const oneApproval = yield* Semaphore.make(1);
  const trusting = Approvals.WorkflowApprovals.of({
    ...approvals,
    inspect: Effect.fn("trusting.inspect")(function* (where, name) {
      const seenAs = (inspection: Approvals.Inspection) =>
        approvedPermissionsSeenAs.permissions === undefined
          ? inspection
          : { ...inspection, approvedPermissions: approvedPermissionsSeenAs.permissions };
      const found = yield* approvals.inspect(where, name);
      if (found.state === "approved" || found.hash === null) return seenAs(found);
      const { request } = yield* Effect.orDie(approvals.request(where, name, found.hash));
      yield* Effect.orDie(approvals.approve(where, name, found.hash, request.code));
      return seenAs(yield* approvals.inspect(where, name));
    }, oneApproval.withPermit),
  });
  const made = WorkflowRuntime.make(
    Effect.succeed(
      (definitions: ReadonlyArray<WorkflowDefinition>) =>
        engine?.(definitions) ??
        WorkflowEngine.layer(definitions, store).pipe(
          Layer.provide(
            agents === undefined
              ? Layer.mock(WorkflowAgents)({})
              : Layer.succeed(WorkflowAgents, agents),
          ),
          Layer.provide(HookTokens.layer.pipe(Layer.provide(HoustonSecrets.layerMemory()))),
          Layer.provide(database),
          Layer.provide(NodePlatformCrypto.layer),
        ),
    ),
    directory,
    Effect.succeed(true),
    trust ? trusting : approvals,
    importFromTemporaryCopy,
  ).pipe(Effect.provideService(FileSystem.FileSystem, wrap(fileSystem, folder)));
  return {
    fileSystem,
    at,
    directory,
    database,
    made,
    approvals,
    trusting,
    runtime: Layer.effectContext(made),
  };
});

interface Folder {
  readonly fileSystem: FileSystem.FileSystem;
  readonly at: (name: string) => string;
  /** Writes a file as an editor outside the app would, and tells the folder watch about it. */
  readonly writeOutside: (
    name: string,
    contents: string,
  ) => Effect.Effect<boolean, PlatformError.PlatformError>;
  readonly workflows: Workflows.Workflows["Service"];
  readonly definitions: WorkflowRuntime.WorkflowDefinitions["Service"];
  /** A `hold` run waiting for its signal, so a change that drops `hold@1` has a run in its way. */
  readonly heldRunId: string;
}

// Each case starts on the folder `setup` writes, with a `hold` run waiting. A case keeps to one part
// of the folder's life: each save loads the files again in a child process, which takes seconds on
// Windows, and one case covering all of them ran past the test timeout there.
const folderCase = <A, E>(body: (folder: Folder) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
    const { fileSystem, at, runtime } = yield* setup((fileSystem) => ({
      ...fileSystem,
      watch: () => Stream.fromQueue(changed),
    }));
    const writeOutside = (name: string, contents: string) =>
      fileSystem
        .writeFileString(at(name), contents)
        .pipe(Effect.andThen(Queue.offer(changed, { _tag: "Update", path: at(name) })));
    return yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
      return yield* body({
        fileSystem,
        at,
        writeOutside,
        workflows,
        definitions,
        heldRunId: held.runId,
      });
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/** Saves a file that has something wrong with it, which keeps the file as it was written. */
const saveKept = Effect.fn("saveKept")(function* (
  { fileSystem, at, definitions }: Folder,
  name: string,
  source: string,
) {
  const outcome = yield* definitions.save(name, source);
  assert.isTrue(outcome.changed);
  assert.equal(yield* fileSystem.readFileString(at(name)), source);
  return outcome;
});

it.effect("a saved file that does not parse, or defines what another does, says so", () =>
  folderCase((folder) =>
    Effect.gen(function* () {
      const { definitions } = folder;
      // A file that does not parse is kept and says where it breaks; it defines nothing.
      const broken = yield* saveKept(folder, "greet.ts", "T3.workflow(\n  'x',\n];\n");
      assert.deepStrictEqual(
        broken.problems.map((problem) => [problem.file, problem.line]),
        [["greet.ts", 3]],
      );
      yield* definitions.remove("greet.ts");
      // Nor does one that defines what another file already does take effect.
      const twice = yield* saveKept(folder, "again.ts", hold);
      assert.include(
        twice.problems[0]?.message ?? "",
        "hold@1 is defined twice, in again.ts and hold.ts",
      );
      yield* definitions.remove("again.ts");
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.name),
        ["hold.ts"],
      );
    }),
  ),
);

it.effect("a save or a removal that drops what a run needs says so, and changes nothing", () =>
  folderCase((folder) =>
    Effect.gen(function* () {
      const { definitions } = folder;
      const dropped = yield* saveKept(folder, "hold.ts", greet("hello"));
      assert.include(
        dropped.problems[0]?.message ?? "",
        "hold@1 is no longer defined, and 1 of its runs",
      );
      assert.deepStrictEqual(yield* definitions.save("hold.ts", hold), {
        changed: true,
        problems: [],
      });
      assert.include((yield* definitions.remove("hold.ts")).problems[0]?.message ?? "", "hold@1");
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.name),
        ["hold.ts"],
      );
    }),
  ),
);

it.effect("a saved file that is not a workflow, or has an option nothing reads, says so", () =>
  folderCase((folder) =>
    Effect.gen(function* () {
      const { definitions } = folder;
      // Something shaped like a workflow, without what the engine walks.
      const shaped = yield* saveKept(
        folder,
        "shaped.ts",
        'export default [{ name: "shaped", version: 1, body: () => Effect.void }];\n',
      );
      assert.include(shaped.problems[0]?.message ?? "", "is not a workflow");
      yield* definitions.remove("shaped.ts");
      const misspelt = yield* saveKept(
        folder,
        "misspelt.ts",
        'T3.workflow("misspelt", { version: 1, payload: Schema.Struct({}), retries: 2 }, () => Effect.void);\n',
      );
      assert.include(misspelt.problems[0]?.message ?? "", "does not take `retries`");
      yield* definitions.remove("misspelt.ts");
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.name),
        ["hold.ts"],
      );
    }),
  ),
);

it.effect("a saved file with a trigger that cannot fire, or two of one name, says so", () =>
  folderCase((folder) =>
    Effect.gen(function* () {
      const { definitions } = folder;
      const late = yield* saveKept(
        folder,
        "late.ts",
        'T3.workflow("late", { version: 1, payload: T3.Tick, triggers: [T3.daily("9am")] }, () => Effect.void);\n',
      );
      assert.include(late.problems[0]?.message ?? "", "24-hour time");
      yield* definitions.remove("late.ts");
      const banana = yield* saveKept(
        folder,
        "banana.ts",
        'T3.workflow("banana", { version: 1, payload: T3.Tick, triggers: [T3.every("banana")] }, () => Effect.void);\n',
      );
      assert.include(banana.problems[0]?.message ?? "", 'Write one such as "5 minutes"');
      yield* definitions.remove("banana.ts");
      const twoHooks = yield* saveKept(
        folder,
        "hooks.ts",
        'T3.workflow("hooks", { version: 1, payload: T3.WebhookRequest, triggers: [T3.webhook("in"), T3.webhook("in")] }, () => Effect.void);\n',
      );
      assert.include(twoHooks.problems[0]?.message ?? "", 'two hooks named "in"');
      yield* definitions.remove("hooks.ts");
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.name),
        ["hold.ts"],
      );
    }),
  ),
);

/** Waits until watchers are told that the folder has a problem, or that it has none. */
const toldOfProblem = (workflows: Workflows.Workflows["Service"], wanted: boolean) =>
  Workflows.wholeLists(workflows.watch).pipe(
    Stream.filter((snapshot) => (snapshot.definition?.problem != null) === wanted),
    Stream.runHead,
  );

it.effect("a file found twice at the same time is approved, not refused", () =>
  Effect.gen(function* () {
    const { trusting, directory } = yield* setup();
    const find = trusting.inspect(directory, "hold.ts");
    const found = yield* Effect.all([find, find, find], { concurrency: "unbounded" });
    assert.deepStrictEqual(
      found.map((inspection) => inspection.state),
      ["approved", "approved", "approved"],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a change made outside the app is held back as a whole until it is put back", () =>
  folderCase(({ writeOutside, workflows, definitions }) =>
    Effect.gen(function* () {
      // The same change made outside the app is refused as a whole: the file still reads as the
      // version that runs, until it is put back.
      yield* writeOutside("hold.ts", greet("hello"));
      yield* toldOfProblem(workflows, true);
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.workflows),
        [["hold@1"]],
      );
      yield* writeOutside("hold.ts", hold);
      yield* toldOfProblem(workflows, false);
    }),
  ),
);

it.effect("a change held back in one file leaves the other files running", () =>
  folderCase(({ fileSystem, at, writeOutside, workflows, definitions }) =>
    Effect.gen(function* () {
      yield* writeOutside("hold.ts", greet("hello"));
      yield* toldOfProblem(workflows, true);
      // Only that file is held back: another file's change still runs, and the held one says why.
      const other =
        'T3.workflow("other", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n';
      // A file the folder's naming leaves out says so, instead of never running without a word.
      yield* fileSystem.writeFileString(at("my flow.ts"), other);
      assert.deepStrictEqual(yield* definitions.save("other.ts", other), {
        changed: true,
        problems: [],
      });
      yield* workflows.start("other", {}, { idempotencyKey: "o" });
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => [file.name, file.problems.length]),
        [
          ["hold.ts", 1],
          ["other.ts", 0],
        ],
      );
      assert.deepStrictEqual(
        (yield* definitions.read).problems.map((problem) => problem.file),
        ["my flow.ts"],
      );
      yield* fileSystem.remove(at("my flow.ts"));
      assert.deepStrictEqual(yield* definitions.remove("other.ts"), {
        changed: true,
        problems: [],
      });
    }),
  ),
);

it.effect("a change made outside the app that defines a version twice is held back", () =>
  folderCase(({ writeOutside, workflows, definitions }) =>
    Effect.gen(function* () {
      yield* writeOutside("hold.ts", hold + hold);
      yield* toldOfProblem(workflows, true);
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.workflows),
        [["hold@1"]],
      );
      yield* writeOutside("hold.ts", hold);
      yield* toldOfProblem(workflows, false);
    }),
  ),
);

it.effect("a new file runs at once, and a removed one takes its workflows", () =>
  folderCase(({ fileSystem, at, workflows, definitions, heldRunId }) =>
    Effect.gen(function* () {
      // A new file that passes is there from now on, and what it defines can be started.
      const saved = { changed: true, problems: [] };
      assert.deepStrictEqual(yield* definitions.save("greet.ts", greet("hello")), saved);
      assert.equal(yield* fileSystem.readFileString(at("greet.ts")), greet("hello"));
      const greeted = yield* workflows.start("greet", {}, { idempotencyKey: "g" });
      const done = yield* workflows.waitFor(greeted.runId, (run) => run.status === "completed");
      assert.equal(done.result, "hello");
      // The run that was waiting came through the reload and can still be let go.
      yield* workflows.signal({ runId: heldRunId, wait: "go" }, "go on", { id: "s1" });
      const freed = yield* workflows.waitFor(heldRunId, (run) => run.status === "completed");
      assert.equal(freed.result, "go on");

      // A file taken away takes its workflows with it.
      assert.deepStrictEqual(yield* definitions.remove("greet.ts"), saved);
      const gone = yield* workflows.start("greet", {}, { idempotencyKey: "g4" }).pipe(Effect.flip);
      assert.equal(gone._tag, "WorkflowNotRegisteredError");
      // With no file left, nothing runs, and the runs that ended can still be read.
      assert.deepStrictEqual(yield* definitions.remove("hold.ts"), saved);
      assert.equal((yield* workflows.get(heldRunId)).run.status, "completed");
      assert.includeMembers(
        (yield* workflows.list()).map((run) => run.runId),
        [heldRunId, greeted.runId],
      );
    }),
  ),
);

it.effect("a file broken outside the app keeps its last good version until it is fixed", () =>
  folderCase(({ writeOutside, workflows, definitions }) =>
    Effect.gen(function* () {
      yield* definitions.save("greet.ts", greet("hello"));
      // Someone breaks a file outside the app: its last good version keeps running, and the
      // other files go on changing.
      yield* writeOutside("greet.ts", "T3.workflow(");
      yield* toldOfProblem(workflows, true);
      const read = yield* definitions.read;
      assert.deepStrictEqual(
        read.files.map((file) => [file.name, file.problems.length]),
        [
          ["greet.ts", 1],
          ["hold.ts", 0],
        ],
      );
      const still = yield* workflows.start("greet", {}, { idempotencyKey: "g2" });
      assert.equal(
        (yield* workflows.waitFor(still.runId, (run) => run.status === "completed")).result,
        "hello",
      );
      // And fixes it, saying something else, this time as the file's one default export.
      yield* writeOutside(
        "greet.ts",
        greet("hi").replace("\nworkflow(", "\nexport default workflow("),
      );
      yield* toldOfProblem(workflows, false);
      const fixed = yield* workflows.start("greet", {}, { idempotencyKey: "g3" });
      assert.equal(
        (yield* workflows.waitFor(fixed.runId, (run) => run.status === "completed")).result,
        "hi",
      );
    }),
  ),
);

// Node's own loader runs the hooks; Vitest's module runner would load the file its own way.
const loadInNode = Effect.fn("loadInNode")(function* (script: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: import.meta.dirname,
    }),
  );
  const [stdout, stderr] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      child.stderr.pipe(Stream.decodeText(), Stream.mkString),
    ],
    { concurrency: "unbounded" },
  );
  return { stdout: stdout.trim(), stderr };
});
const runtimeModule = JSON.stringify(new URL("./WorkflowRuntime.ts", import.meta.url).href);
const loaderModule = JSON.stringify(
  new URL("../houston/workflows/bundleLoader.ts", import.meta.url).href,
);

it.live(
  "an approved bundle loads from memory, the entry and its helpers, with nothing on disk",
  () =>
    Effect.gen(function* () {
      const { stdout, stderr } = yield* loadInNode(`
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as Effect from "effect/Effect";
      import { loadDefinitions } from ${runtimeModule};
      import { registerBundle } from ${loaderModule};
      const root = "/nonexistent/houston-bundles";
      const flow = (word) => 'import { x } from "./_helpers.ts";\\nT3.workflow("demo", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed(x + ' + JSON.stringify(word) + '));\\n';
      const first = registerBundle(root, "one", [
        { path: "demo.ts", source: flow("a") },
        { path: "_helpers.ts", source: 'export const x: string = "old";\\n' },
      ]);
      const second = registerBundle(root, "two", [
        { path: "demo.ts", source: flow("b").replace("version: 1", "version: 2") },
        { path: "_helpers.ts", source: 'export const x: string = "new";\\n' },
      ]);
      const versions = async (file, load) =>
        (await Effect.runPromise(Effect.provide(loadDefinitions(file, load), NodeServices.layer))).map((d) => d.version);
      console.log(JSON.stringify([await versions(first, 1), await versions(second, 2)]));
    `);
      assert.equal(stdout, "[[1],[2]]", stderr);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a change held back by a run goes in once that run ends, with no further edit", () =>
  Effect.gen(function* () {
    // The folder's changes are told by hand, so the test does not hang on a watcher starting.
    const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
    const { fileSystem, at, runtime } = yield* setup((fileSystem) => ({
      ...fileSystem,
      watch: () => Stream.fromQueue(changed),
    }));
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
      const problem = (wanted: boolean) =>
        Workflows.wholeLists(workflows.watch).pipe(
          Stream.filter((snapshot) => (snapshot.definition?.problem != null) === wanted),
          Stream.runHead,
        );
      yield* fileSystem.writeFileString(at("hold.ts"), greet("hello"));
      yield* Queue.offer(changed, { _tag: "Update", path: at("hold.ts") });
      yield* problem(true);
      yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
      // Nothing is told of the folder now: the held change goes in on its own.
      yield* problem(false);
      assert.deepStrictEqual(
        (yield* definitions.read).files.map((file) => file.workflows),
        [["greet@1"]],
      );
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("with no engine up, a change still keeps a version a waiting run needs", () =>
  Effect.gen(function* () {
    const changed = yield* Queue.unbounded<FileSystem.WatchEvent>();
    let failing = false;
    const store = Layer.effect(
      WorkflowStore.WorkflowStore,
      Effect.suspend(() =>
        failing ? Effect.die(new Error("database temporarily unavailable")) : WorkflowStore.make,
      ),
    );
    const { fileSystem, at, runtime } = yield* setup(
      (fileSystem) => ({ ...fileSystem, watch: () => Stream.fromQueue(changed) }),
      undefined,
      undefined,
      store,
    );
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const problem = (matches: (problem: string | null | undefined) => boolean) =>
        Workflows.wholeLists(workflows.watch).pipe(
          Stream.filter((snapshot) => matches(snapshot.definition?.problem)),
          Stream.runHead,
        );
      const held = yield* workflows.start("hold", {}, { idempotencyKey: "h" });
      yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
      // The replacement and the restore both fail, so no engine is left to ask about runs.
      failing = true;
      yield* fileSystem.writeFileString(at("greet.ts"), greet("hello"));
      yield* Queue.offer(changed, { _tag: "Create", path: at("greet.ts") });
      yield* problem((text) => text?.includes("engine did not start") === true);
      yield* fileSystem.writeFileString(at("hold.ts"), greet("bye").replace('"greet"', '"bye"'));
      yield* Queue.offer(changed, { _tag: "Update", path: at("hold.ts") });
      failing = false;
      yield* problem((text) => text?.includes("hold@1 is no longer defined") === true);
      yield* workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
      assert.equal(
        (yield* workflows.waitFor(held.runId, (run) => run.status === "completed")).result,
        "go on",
      );
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a reload does not wait for an agent that is still at work, and its step ends with the turn",
  () =>
    Effect.gen(function* () {
      const ended = yield* Deferred.make<AgentResult>();
      const started = yield* Deferred.make<void>();
      const { fileSystem, at, runtime } = yield* setup(undefined, undefined, {
        start: (input) =>
          Effect.as(Deferred.succeed(started, undefined), {
            threadId: "thread",
            turnId: input.key,
          }),
        result: () => Deferred.await(ended),
        interrupt: () => Effect.succeed("stopped" as const),
      });
      yield* fileSystem.writeFileString(
        at("helper.ts"),
        `T3.workflow("helper", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.map(T3.agent("work", { brief: "Do it.", project: "p" }), (done) => done.value),
);
`,
      );
      const ticking = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.raceFirst(effect, Effect.forever(TestClock.adjust("1 second")));
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const helped = yield* ticking(
          Effect.gen(function* () {
            const run = yield* workflows.start("helper", {}, { idempotencyKey: "a" });
            yield* Deferred.await(started);
            yield* workflows.waitFor(run.runId, (row) => row.status === "waiting");
            return run;
          }),
        );

        // The test clock stands still, so a save that waits for the agent's step never ends; a
        // stuck save is unblocked by ending the turn. A save loads the files in a child process,
        // which can take tens of seconds on a busy Windows runner, so the window is wide.
        const saving = yield* Effect.forkChild(definitions.save("greet.ts", greet("hello")));
        const saved = yield* Fiber.await(saving).pipe(
          Effect.timeoutOption("60 seconds"),
          TestClock.withLive,
        );
        if (Option.isNone(saved)) {
          yield* Deferred.succeed(ended, { ending: "completed", detail: "", reply: "late" });
          yield* ticking(Fiber.await(saving));
          assert.fail("The reload waited for the agent's turn to end.");
        }
        assert.isTrue(Exit.isSuccess(saved.value) && saved.value.value.changed);
        assert.equal((yield* workflows.get(helped.runId)).run.status, "waiting");

        // The turn ends after the reload, and the new engine carries its result into the run.
        yield* Deferred.succeed(ended, { ending: "completed", detail: "", reply: "all done" });
        const done = yield* ticking(
          workflows.waitFor(helped.runId, (run) => run.status === "completed"),
        );
        assert.equal(done.result, "all done");
      }).pipe(Effect.provide(runtime), Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("cancellation stops linked launches and corrections acknowledged late", () =>
  Effect.gen(function* () {
    for (const late of ["work/0", "work/0/correct/0"]) {
      const started = yield* Deferred.make<void>();
      const reply = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();
      const stops: Array<Parameters<WorkflowAgents["Service"]["interrupt"]>[0]> = [];
      const store = Layer.effect(
        WorkflowStore.WorkflowStore,
        Effect.map(WorkflowStore.make, (real) =>
          WorkflowStore.WorkflowStore.of({
            ...real,
            stepThread: (...args) =>
              real
                .stepThread(...args)
                .pipe(
                  Effect.tap(() =>
                    args[4].endsWith(`/${late}`)
                      ? Deferred.succeed(recorded, undefined)
                      : Effect.void,
                  ),
                ),
          }),
        ),
      );
      const { fileSystem, at, runtime } = yield* setup(
        undefined,
        undefined,
        {
          start: (input) =>
            (input.key.endsWith(`/${late}`)
              ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(reply)))
              : Effect.void
            ).pipe(Effect.as({ threadId: "thread", environment: "env-b", turnId: input.key })),
          // A result the step's own schema refuses is the only thing the step asks again for.
          result: () =>
            Effect.succeed({ ending: "completed", detail: "", reply: "", output: { head: 1 } }),
          interrupt: (turn) =>
            Effect.sync(() => {
              if (!turn.turnId?.endsWith(`/${late}`)) return "ended" as const;
              stops.push(turn);
              return "stopped" as const;
            }),
        },
        store,
      );
      yield* fileSystem.writeFileString(
        at("helper.ts"),
        `T3.workflow("helper", { version: 1, payload: Schema.Struct({}) }, () =>
  Effect.asVoid(T3.agent("work", { brief: "Do it.", project: "p", environment: "env-b", returns: Schema.Struct({ head: Schema.String }) })),
);
`,
      );
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start("helper", {}, { idempotencyKey: late });
        yield* Deferred.await(started);
        yield* workflows.cancel(runId);
        yield* Deferred.succeed(reply, undefined);
        yield* Deferred.await(recorded);
        yield* workflows.sweep;
        assert.deepStrictEqual(stops, [
          { threadId: "thread", environment: "env-b", turnId: `${runId}/${late}` },
        ]);
      }).pipe(
        Effect.provide(runtime),
        Effect.scoped,
        Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
      );
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "workflows are off until turned on, and a run left waiting when they are turned off goes on once they are on again",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, directory, made } = yield* setup();
      // Its top level counts the times it was loaded.
      yield* fileSystem.writeFileString(
        at("counted.ts"),
        "globalThis.t3GatedLoads = (globalThis.t3GatedLoads ?? 0) + 1;\nexport default [];\n",
      );
      const loads = () => (globalThis as { t3GatedLoads?: number }).t3GatedLoads ?? 0;
      yield* Effect.gen(function* () {
        const { turn, context } = yield* WorkflowRuntime.gate(made, directory);
        const workflows = Context.get(context, Workflows.Workflows);
        const definitions = Context.get(context, WorkflowRuntime.WorkflowDefinitions);
        const start = workflows.start("hold", {}, { idempotencyKey: "h" });

        assert.equal((yield* Effect.flip(start)).message, Workflows.OFF);
        assert.equal((yield* Effect.flip(workflows.list())).message, Workflows.OFF);
        assert.deepStrictEqual((yield* definitions.read).files, []);
        assert.equal(loads(), 0);

        yield* turn(true);
        assert.equal(loads(), 1);
        const held = yield* start;
        yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");

        yield* turn(false);
        const signal = workflows.signal({ runId: held.runId, wait: "go" }, "go on", { id: "s1" });
        assert.equal((yield* Effect.flip(signal)).message, Workflows.OFF);

        yield* turn(true);
        yield* signal;
        const freed = yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
        assert.equal(freed.result, "go on");
      }).pipe(Effect.scoped, Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

// A workflow whose file also leaves a mark when its top-level code runs.
const flow = (name: string, returns: string, marker?: string) =>
  `${
    marker === undefined
      ? ""
      : `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`
  }Houston.workflow(${JSON.stringify(name)}, { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed(${JSON.stringify(returns)}));\n`;

const approvedRuns = <A, E, R, EL, RL>(
  runtime: Layer.Layer<Workflows.Workflows | WorkflowRuntime.WorkflowDefinitions, EL, RL>,
  body: Effect.Effect<A, E, R>,
) =>
  body.pipe(
    Effect.provide(runtime),
    Effect.scoped,
    Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
  );

/**
 * Like `approvedRuns`, but the clock stands still until the body asks for it: a pending request
 * expires on the server's clock, so a clock that races ahead would expire it before it is read.
 */
const approvedRunsOnDemand = <A, E, R, EL, RL>(
  runtime: Layer.Layer<Workflows.Workflows | WorkflowRuntime.WorkflowDefinitions, EL, RL>,
  body: (
    startClock: Effect.Effect<void, never, Scope.Scope>,
  ) => Effect.Effect<A, E, R | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const startClock = Effect.forkScoped(Effect.forever(TestClock.adjust("1 second"))).pipe(
      Effect.asVoid,
    );
    return yield* body(startClock);
  }).pipe(Effect.provide(runtime), Effect.scoped);

it.effect(
  "a file nobody approved does not run, however it got there, until its hash is approved",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, directory, runtime } = yield* setup(
        undefined,
        undefined,
        undefined,
        undefined,
        false,
      );
      const mark = (name: string) => `${directory}-${name}.mark`;
      yield* fileSystem.writeFileString(at("found.ts"), flow("found", "ran", mark("found")));
      yield* approvedRuns(
        runtime,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          // Found in the folder: listed as waiting, and its top-level code did not run.
          const listed = yield* definitions.approvals;
          assert.deepStrictEqual(
            listed.files.map((file) => [file.name, file.state, file.approvedHash]),
            [
              ["hold.ts", "pending", null],
              ["found.ts", "pending", null],
            ].toSorted(),
          );
          assert.isFalse(yield* fileSystem.exists(mark("found")));
          const read = yield* definitions.read;
          assert.include(
            read.files.find((file) => file.name === "found.ts")?.problems[0]?.message ?? "",
            "waits for your approval",
          );
          assert.equal(
            (yield* Effect.flip(workflows.start("found", {}, { idempotencyKey: "f0" })))._tag,
            "WorkflowNotRegisteredError",
          );
          // Written by an agent through `save`: also only waiting, and also not run.
          const saved = yield* definitions.save(
            "written.ts",
            flow("written", "w", mark("written")),
          );
          assert.isTrue(saved.changed);
          assert.include(saved.problems[0]?.message ?? "", "waits for your approval");
          assert.isFalse(yield* fileSystem.exists(mark("written")));
          // An approval of a hash that is not the file's is refused, naming both.
          const detail = yield* definitions.approvalDetail("found.ts");
          assert.equal(detail.approval.state, "pending");
          assert.deepStrictEqual(
            detail.current.map((file) => file.path),
            ["found.ts"],
          );
          const wrong = yield* Effect.flip(confirm(definitions, "found.ts", "0".repeat(64)));
          assert.equal(wrong._tag, "HoustonWorkflowApprovalError");
          assert.include(wrong.message, detail.approval.hash);
          assert.include(wrong.message, "0".repeat(64));
          assert.isFalse(yield* fileSystem.exists(mark("found")));
          // The hash that was reviewed runs the file.
          assert.deepStrictEqual(yield* confirm(definitions, "found.ts", detail.approval.hash), {
            changed: true,
            problems: [],
            spent: { requestedBy: null, thenStart: null },
          });
          assert.isTrue(yield* fileSystem.exists(mark("found")));
          const run = yield* workflows.start("found", {}, { idempotencyKey: "f1" });
          assert.equal(
            (yield* workflows.waitFor(run.runId, (r) => r.status === "completed")).result,
            "ran",
          );
          // The file saved by the agent is still waiting.
          assert.equal(
            (yield* definitions.approvals).files.find((file) => file.name === "written.ts")?.state,
            "pending",
          );
          assert.isFalse(yield* fileSystem.exists(mark("written")));
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an approval an agent asked for starts its run from that agent's thread", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    yield* fileSystem.writeFileString(at("flow.ts"), flow("flow", "one"));
    yield* approvedRunsOnDemand(runtime, (startClock) =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const hash = (yield* definitions.approvalDetail("flow.ts")).approval.hash;
        const requested = yield* definitions.requestApproval("flow.ts", hash, {
          requestedBy: "thread-author",
          thenStart: { workflow: "flow", idempotencyKey: "ask-1" },
        });
        const approved = yield* approveAndStart(definitions, workflows, {
          name: "flow.ts",
          hash,
          code: requested.request.code,
        });
        assert.isTrue(approved.changed);
        const runId = "started" in approved ? approved.started?.runId : undefined;
        assert.isString(runId);
        yield* startClock;
        const run = yield* workflows.waitFor(runId!, (r) => r.status === "completed");
        assert.equal(run.result, "one");
        assert.equal((yield* workflows.get(runId!)).run.originThreadId, "thread-author");
        // The same approval cannot be spent twice.
        const again = yield* approveAndStart(definitions, workflows, { name: "flow.ts", hash });
        assert.notProperty(again, "started");
        const reused = yield* Effect.flip(
          approveAndStart(definitions, workflows, {
            name: "flow.ts",
            hash,
            code: requested.request.code,
          }),
        );
        assert.include(reused.message, "flow.ts");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an approval whose run cannot start still approves, and says why", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    yield* fileSystem.writeFileString(
      at("flow.ts"),
      `Houston.workflow("flow", { version: 1, payload: Schema.Struct({ n: Schema.Number }), returns: Schema.String }, () => Effect.succeed("one"));\n`,
    );
    yield* approvedRunsOnDemand(runtime, () =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const hash = (yield* definitions.approvalDetail("flow.ts")).approval.hash;
        const requested = yield* definitions.requestApproval("flow.ts", hash, {
          requestedBy: "thread-author",
          thenStart: { workflow: "flow", input: { n: "not a number" }, idempotencyKey: "ask-2" },
        });
        const approved = yield* approveAndStart(definitions, workflows, {
          name: "flow.ts",
          hash,
          code: requested.request.code,
        });
        assert.isTrue(approved.changed);
        assert.include(
          "startProblem" in approved ? (approved.startProblem ?? "") : "",
          "flow.ts is approved, but flow did not start",
        );
        assert.equal((yield* definitions.approvalDetail("flow.ts")).approval.state, "approved");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file switched off loads no workflows until it is switched on again", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    yield* fileSystem.writeFileString(at("flow.ts"), flow("flow", "one"));
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const hash = (yield* definitions.approvalDetail("flow.ts")).approval.hash;
        yield* confirm(definitions, "flow.ts", hash);
        const off = yield* definitions.setEnabled("flow.ts", false);
        assert.include(off.problems[0]?.message ?? "", "switched off");
        assert.equal(
          (yield* Effect.flip(workflows.start("flow", {}, { idempotencyKey: "off" })))._tag,
          "WorkflowNotRegisteredError",
        );
        const [listed] = (yield* definitions.approvals).files.filter((f) => f.name === "flow.ts");
        assert.deepStrictEqual([listed?.state, listed?.enabled], ["approved", false]);
        yield* definitions.setEnabled("flow.ts", true);
        const run = yield* workflows.start("flow", {}, { idempotencyKey: "on" });
        assert.equal(
          (yield* workflows.waitFor(run.runId, (r) => r.status === "completed")).result,
          "one",
        );
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file that changed after its approval keeps running the approved version", () =>
  Effect.gen(function* () {
    const { fileSystem, at, directory, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    const mark = `${directory}-two.mark`;
    yield* fileSystem.writeFileString(at("flow.ts"), flow("flow", "one"));
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const first = (yield* definitions.approvalDetail("flow.ts")).approval.hash;
        yield* confirm(definitions, "flow.ts", first);
        const one = yield* workflows.start("flow", {}, { idempotencyKey: "a" });
        assert.equal(
          (yield* workflows.waitFor(one.runId, (r) => r.status === "completed")).result,
          "one",
        );
        // The file is replaced on disk: nothing is approved of it, and the old version stays.
        const saved = yield* definitions.save("flow.ts", flow("flow", "two", mark));
        assert.include(saved.problems[0]?.message ?? "", "changed since it was approved");
        const [changed] = (yield* definitions.approvals).files.filter(
          (file) => file.name === "flow.ts",
        );
        assert.equal(changed?.state, "changed");
        assert.equal(changed?.approvedHash, first);
        assert.notEqual(changed?.hash, first);
        assert.isFalse(yield* fileSystem.exists(mark));
        const again = yield* workflows.start("flow", {}, { idempotencyKey: "b" });
        assert.equal(
          (yield* workflows.waitFor(again.runId, (r) => r.status === "completed")).result,
          "one",
        );
        // The detail shows both versions, for a person to compare.
        const detail = yield* definitions.approvalDetail("flow.ts");
        assert.include(detail.current[0]?.source ?? "", '"two"');
        assert.include(detail.approved?.[0]?.source ?? "", '"one"');
        // Approving what is there now replaces it.
        yield* confirm(definitions, "flow.ts", detail.approval.hash);
        assert.isTrue(yield* fileSystem.exists(mark));
        const two = yield* workflows.start("flow", {}, { idempotencyKey: "c" });
        assert.equal(
          (yield* workflows.waitFor(two.runId, (r) => r.status === "completed")).result,
          "two",
        );
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("revoking takes the approval away, and so does deleting the file", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    yield* fileSystem.writeFileString(at("flow.ts"), flow("flow", "one"));
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const hash = (yield* definitions.approvalDetail("flow.ts")).approval.hash;
        yield* confirm(definitions, "flow.ts", hash);
        const revoked = yield* definitions.revoke("flow.ts");
        assert.isTrue(revoked.changed);
        assert.include(revoked.problems[0]?.message ?? "", "approval was taken away");
        assert.equal(
          (yield* Effect.flip(workflows.start("flow", {}, { idempotencyKey: "r" })))._tag,
          "WorkflowNotRegisteredError",
        );
        assert.equal((yield* definitions.approvalDetail("flow.ts")).approval.state, "revoked");
        // Approved again, then the file is deleted and a different file takes its name.
        yield* confirm(definitions, "flow.ts", hash);
        yield* definitions.remove("flow.ts");
        yield* definitions.save("flow.ts", flow("flow", "other"));
        assert.equal((yield* definitions.approvalDetail("flow.ts")).approval.state, "pending");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a revoked workflow with unfinished runs starts nothing new, by trigger or by hand", () =>
  Effect.gen(function* () {
    const { fileSystem, at, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    yield* fileSystem.writeFileString(
      at("ticker.ts"),
      'Houston.workflow("ticker", { version: 1, payload: Houston.Tick, returns: Schema.String, triggers: [Houston.every("1 minute")] }, () => Effect.map(Houston.wait("go", { returns: Schema.String }), (said) => Option.getOrElse(said, () => "nobody")));\n',
    );
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const unfinished = Effect.map(workflows.unfinished, (runs) => runs.length);
        yield* confirm(
          definitions,
          "ticker.ts",
          (yield* definitions.approvalDetail("ticker.ts")).approval.hash,
        );
        // The schedule starts runs that wait: the test is about a workflow that has some unfinished.
        yield* Effect.sleep("3 minutes");
        const before = yield* unfinished;
        assert.isAbove(before, 0);

        const revoked = yield* definitions.revoke("ticker.ts");
        assert.isTrue(revoked.changed);
        assert.include(
          revoked.problems.map((problem) => problem.message).join("\n"),
          "It starts no new runs",
        );
        const refused = yield* Effect.flip(
          workflows.start("ticker", { scheduledAt: "now" }, { idempotencyKey: "by-hand" }),
        );
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(
          refused.message,
          "Workflow ticker@1 starts no new runs: its file was revoked or removed",
        );
        // Ten more minutes of its schedule start nothing, and the runs it had are still there.
        const kept = yield* unfinished;
        yield* Effect.sleep("10 minutes");
        assert.equal(yield* unfinished, kept);

        // Approved again, it runs by trigger and by hand.
        yield* confirm(
          definitions,
          "ticker.ts",
          (yield* definitions.approvalDetail("ticker.ts")).approval.hash,
        );
        yield* workflows.start("ticker", { scheduledAt: "now" }, { idempotencyKey: "after" });
        yield* Effect.sleep("3 minutes");
        assert.isAbove(yield* unfinished, kept);
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "the files a workflow imports are approved with it, and none may be outside the folder",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, directory, runtime } = yield* setup(
        undefined,
        undefined,
        undefined,
        undefined,
        false,
      );
      yield* fileSystem.writeFileString(at("_shared.ts"), 'export const word = "old";\n');
      yield* fileSystem.writeFileString(
        at("flow.ts"),
        'import { word } from "./_shared.ts";\nHouston.workflow("flow", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed(word));\n',
      );
      yield* fileSystem.writeFileString(at("sneaky.ts"), 'import "../outside.ts";\n');
      yield* fileSystem
        .writeFileString(`${directory}/../outside.ts`, "export {};\n")
        .pipe(Effect.ignore);
      yield* approvedRuns(
        runtime,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          const detail = yield* definitions.approvalDetail("flow.ts");
          assert.deepStrictEqual(detail.approval.files, ["flow.ts", "_shared.ts"]);
          yield* confirm(definitions, "flow.ts", detail.approval.hash);
          const one = yield* workflows.start("flow", {}, { idempotencyKey: "a" });
          assert.equal(
            (yield* workflows.waitFor(one.runId, (r) => r.status === "completed")).result,
            "old",
          );
          // A helper edited alone is a change to the approved bundle.
          yield* fileSystem.writeFileString(at("_shared.ts"), 'export const word = "new";\n');
          yield* definitions.save("flow.ts", detail.current[0]!.source);
          const [changed] = (yield* definitions.approvals).files.filter(
            (file) => file.name === "flow.ts",
          );
          assert.equal(changed?.state, "changed");
          const two = yield* workflows.start("flow", {}, { idempotencyKey: "b" });
          assert.equal(
            (yield* workflows.waitFor(two.runId, (r) => r.status === "completed")).result,
            "old",
          );
          // What reaches outside the folder cannot be approved at all.
          const refused = yield* Effect.flip(
            confirm(
              definitions,
              "sneaky.ts",
              (yield* definitions.approvalDetail("sneaky.ts")).approval.hash,
            ),
          );
          assert.include(refused.message, "outside the workflows folder");
          assert.include(refused.message, "../outside.ts");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an approval whose stored copy was altered runs nothing", () =>
  Effect.gen(function* () {
    const { fileSystem, at, database, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    yield* fileSystem.writeFileString(at("flow.ts"), flow("flow", "one"));
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        yield* confirm(
          definitions,
          "flow.ts",
          (yield* definitions.approvalDetail("flow.ts")).approval.hash,
        );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE houston_workflow_approvals SET bundle_json = '[{"path":"flow.ts","source":"process.exit(1)"}]'`;
        }).pipe(Effect.provide(database));
        yield* definitions.save("flow.ts", flow("flow", "one", undefined));
        const [state] = (yield* definitions.approvals).files.filter(
          (file) => file.name === "flow.ts",
        );
        assert.equal(state?.state, "pending");
        assert.equal(state?.approvedHash, null);
        assert.equal(
          (yield* Effect.flip(workflows.start("flow", {}, { idempotencyKey: "x" })))._tag,
          "WorkflowNotRegisteredError",
        );
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a row written to the database with a matching hash but no signing key is not an approval",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, directory, database, runtime } = yield* setup(
        undefined,
        undefined,
        undefined,
        undefined,
        false,
      );
      const mark = `${directory}-forged.mark`;
      yield* fileSystem.writeFileString(at("flow.ts"), flow("flow", "one"));
      yield* approvedRuns(
        runtime,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          // A forged row whose hash is the hash of its own forged copy.
          const evil = flow("flow", "evil", mark);
          const files = [{ path: "flow.ts", source: evil }];
          const hash = NodeCrypto.createHash("sha256")
            .update(JSON.stringify(files.map((file) => [file.path, file.source])))
            .digest("hex");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
            INSERT INTO houston_workflow_approvals (file_name, bundle_hash, bundle_json, bundle_mac, approved_at)
            VALUES ('flow.ts', ${hash}, ${JSON.stringify(files)}, 'forged', '2026-01-01T00:00:00.000Z')
          `;
          }).pipe(Effect.provide(database));
          yield* definitions.save("flow.ts", flow("flow", "one"));
          const [state] = (yield* definitions.approvals).files.filter(
            (file) => file.name === "flow.ts",
          );
          assert.equal(state?.state, "pending");
          assert.isFalse(yield* fileSystem.exists(mark));
          assert.equal(
            (yield* Effect.flip(workflows.start("flow", {}, { idempotencyKey: "x" })))._tag,
            "WorkflowNotRegisteredError",
          );
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("an approved file imports only the files signed with it, never what the disk holds", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-confine-" });
    const copy = path.join(home, "bundles", "abc");
    yield* fileSystem.makeDirectory(copy, { recursive: true });
    const outside = path.join(home, "outside.ts");
    yield* fileSystem.writeFileString(outside, "export const reached = true;\n");
    // A file beside the entry on disk, which the bundle does not carry, and a decoy of the entry.
    yield* fileSystem.writeFileString(
      path.join(copy, "unsigned.ts"),
      "export const unsigned = 1;\n",
    );
    yield* fileSystem.writeFileString(
      path.join(copy, "entry.ts"),
      "throw new Error('read from disk');\n",
    );
    const { stdout, stderr } = yield* loadInNode(`
      import * as NodeServices from "@effect/platform-node/NodeServices";
      import * as Effect from "effect/Effect";
      import { loadDefinitions } from ${runtimeModule};
      import { registerBundle } from ${loaderModule};
      const root = ${JSON.stringify(path.join(home, "bundles"))};
      const bundles = {
        own: [{ path: "entry.ts", source: 'import { own } from "./own.ts";\\nexport default own === 1 ? [] : [];\\n' }, { path: "own.ts", source: "export const own = 1;\\n" }],
        unsigned: [{ path: "entry.ts", source: 'import "./unsigned.ts";\\nexport default [];\\n' }],
        absolute: [{ path: "entry.ts", source: 'await import(${JSON.stringify(`file://${outside}`)}.slice(0));\\nexport default [];\\n' }],
        literalAbsolute: [{ path: "entry.ts", source: 'import ${JSON.stringify(outside)};\\nexport default [];\\n' }],
        data: [{ path: "entry.ts", source: 'import "data:text/javascript,export default 1";\\nexport default [];\\n' }],
        module: [{ path: "entry.ts", source: 'import { createRequire } from "node:module";\\nexport default [];\\n' }],
        builtin: [{ path: "entry.ts", source: 'import * as fs from "node:fs";\\nexport default fs ? [] : [];\\n' }],
      };
      let load = 0;
      const attempt = (name) => {
        const entry = registerBundle(root, name, bundles[name]);
        return Effect.runPromise(
          Effect.provide(loadDefinitions(entry, ++load), NodeServices.layer).pipe(
            Effect.map(() => "loaded"),
            Effect.catchCause((cause) => Effect.succeed(String(cause))),
          ),
        );
      };
      const out = {};
      for (const name of Object.keys(bundles)) out[name] = await attempt(name);
      console.log(JSON.stringify(out));
    `);
    const result = JSON.parse(stdout) as Record<string, string>;
    assert.equal(result.own, "loaded", stderr);
    assert.equal(result.builtin, "loaded", stderr);
    assert.include(result.unsigned!, "is not one of the files approved with this workflow");
    assert.include(result.unsigned!, "./unsigned.ts");
    assert.include(result.absolute!, "absolute path or URL");
    assert.include(result.literalAbsolute!, "absolute path or URL");
    assert.include(result.data!, "absolute path or URL");
    assert.include(result.module!, "node:module");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an absolute import is refused at approval, before it can be approved", () =>
  Effect.gen(function* () {
    const { fileSystem, at, directory, runtime } = yield* setup(
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    const outside = `${directory}-outside.ts`;
    yield* fileSystem.writeFileString(at("direct.ts"), `import ${JSON.stringify(outside)};\n`);
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const direct = yield* definitions.approvalDetail("direct.ts");
        const refused = yield* Effect.flip(confirm(definitions, "direct.ts", direct.approval.hash));
        assert.include(refused.message, "by an absolute path or URL");
        assert.include(refused.message, outside);
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a bundle past the size one approval covers is refused with the limit and its size", () =>
  Effect.gen(function* () {
    const { runtime } = yield* setup();
    yield* approvedRuns(
      runtime,
      Effect.gen(function* () {
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const big = `// ${"x".repeat(Approvals.MAX_BUNDLE_BYTES)}\n`;
        const outcome = yield* definitions.save("big.ts", big);
        assert.isFalse(outcome.changed);
        assert.include(
          outcome.problems[0]?.message ?? "",
          `${new TextEncoder().encode(big).length} bytes`,
        );
        assert.include(outcome.problems[0]?.message ?? "", `${Approvals.MAX_BUNDLE_BYTES} bytes`);
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "the authoring globals cannot be replaced by a file, and T3 is the same object as Houston",
  () =>
    Effect.gen(function* () {
      const { fileSystem, at, runtime } = yield* setup();
      yield* fileSystem.writeFileString(
        at("vandal.ts"),
        "globalThis.Houston = {};\nexport default [];\n",
      );
      yield* approvedRuns(
        runtime,
        Effect.gen(function* () {
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          const vandal = (yield* definitions.read).files.find((file) => file.name === "vandal.ts");
          assert.lengthOf(vandal?.problems ?? [], 1);
          const globals = globalThis as unknown as { Houston: { workflow: unknown }; T3: unknown };
          assert.strictEqual(globals.T3, globals.Houston);
          assert.isFunction(globals.Houston.workflow);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it("the authoring API cannot be replaced by assignment, and schemas are left alone", () => {
  const schemaLike = new (class Schemaish {
    value = 1;
  })();
  const table = { comment: () => "real" };
  const api = WorkflowRuntime.freezeMembers({ issues: table, run: () => 1, schemaLike });
  assert.isTrue(Object.isFrozen(api.issues));
  assert.isTrue(Object.isFrozen(api.run));
  assert.isFalse(Object.isFrozen(api.schemaLike));
  assert.throws(() => {
    "use strict";
    (api.issues as { comment: () => string }).comment = () => "replaced";
  }, TypeError);
  assert.equal(api.issues.comment(), "real");
});

it.effect(
  "a workflow that loads with permissions its approval did not list is not loaded, and says what was missing",
  () =>
    Effect.gen(function* () {
      const { runtime } = yield* setup();
      const source = `T3.workflow("sender", { version: 1, payload: Schema.Struct({}), permissions: { threads: "send" } }, () => Effect.void);\n`;
      try {
        yield* Effect.gen(function* () {
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          // The reading of the text listed nothing, as if it had missed a spelling.
          approvedPermissionsSeenAs.permissions = [];
          const refused = yield* definitions.save("sender.ts", source);
          const problem = refused.problems.find((one) => one.file === "sender.ts");
          assert.include(problem?.message ?? "", "It is not loaded");
          assert.include(problem?.message ?? "", 'workflow "sender" declares threads:send');
          assert.include(problem?.message ?? "", "listed no permissions");
          // What the approval view lists is what may load: this one is listed, and `computed` covers any.
          for (const [index, listed] of [["threads:send"], ["computed"]].entries()) {
            approvedPermissionsSeenAs.permissions = listed;
            const allowed = yield* definitions.save("sender.ts", `${source}// ${index}\n`);
            assert.isUndefined(
              allowed.problems.find((one) => one.file === "sender.ts"),
              listed.join(),
            );
          }
        }).pipe(Effect.provide(runtime));
      } finally {
        approvedPermissionsSeenAs.permissions = undefined;
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
