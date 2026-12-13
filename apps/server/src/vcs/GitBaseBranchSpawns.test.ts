import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

// A thread switch reads local status several times with the same repository state. Resolving the
// base afresh each time ran 5 merge-base probes plus their counts and timestamps per candidate.
const FIVE_STATUS_READS_GIT_BUDGET = 30;

const isGitCommand = (command: string) => {
  const name = command.split(/[\\/]/).at(-1)?.toLowerCase();
  return name === "git" || name === "git.exe";
};

const makeLayer = (spawns: Array<ReadonlyArray<string>>) =>
  GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "houston-base-branch-" })),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provide(
      Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          return ChildProcessSpawner.make((command) => {
            if (command._tag === "StandardCommand" && isGitCommand(command.command)) {
              spawns.push(command.args.map(String));
            }
            return spawner.spawn(command);
          });
        }),
      ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const git = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const process = yield* VcsProcess.VcsProcess;
    yield* process.run({
      operation: "test.git",
      command: "git",
      args: ["-C", cwd, ...args],
      cwd,
      ...(env === undefined ? {} : { env }),
    });
  });

const REMOTE_BRANCHES = ["develop", "staging", "next", "release/2.0"] as const;

const makeFiveRemoteBranchFeature = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-base-remote-" });
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-base-spawns-" });
  yield* git(remote, ["init", "--bare", "-b", "main"]);
  yield* git(cwd, ["init", "-b", "main"]);
  yield* git(cwd, ["config", "user.email", "test@test.com"]);
  yield* git(cwd, ["config", "user.name", "Test"]);
  yield* fileSystem.writeFileString(path.join(cwd, "README.md"), "hello\n");
  yield* git(cwd, ["add", "."]);
  yield* git(cwd, ["commit", "-m", "init"]);
  yield* git(cwd, ["remote", "add", "origin", remote]);
  yield* git(cwd, ["push", "-u", "origin", "main"]);
  yield* git(cwd, ["remote", "set-head", "origin", "main"]);
  for (const branch of REMOTE_BRANCHES) {
    yield* git(cwd, ["branch", branch, "main"]);
  }
  yield* git(cwd, ["push", "origin", ...REMOTE_BRANCHES]);
  yield* git(cwd, ["checkout", "-b", "feature/x"]);
  yield* fileSystem.writeFileString(path.join(cwd, "README.md"), "hello world\n");
  yield* git(cwd, ["add", "."]);
  yield* git(cwd, ["commit", "-m", "feature"]);
  return cwd;
});

const localStatus = (cwd: string) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    return yield* driver.statusDetailsLocal(cwd, {
      includeDivergence: true,
      includeBranchChanges: true,
    });
  });

const countMergeBases = (spawns: ReadonlyArray<ReadonlyArray<string>>) =>
  spawns.filter((args) => args.includes("merge-base")).length;

it.effect("resolves a feature branch's base once across repeated status reads", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const cwd = yield* makeFiveRemoteBranchFeature;
    // Warm the repository-path, default-branch and primary-remote caches so only the base
    // lookup is measured.
    yield* localStatus(cwd);
    spawns.length = 0;
    for (let index = 0; index < 5; index++) {
      const status = yield* localStatus(cwd);
      assert.equal(status.branchChanges?.baseRef, "origin/develop");
    }
    assert.isAtMost(
      spawns.length,
      FIVE_STATUS_READS_GIT_BUDGET,
      `five warm status reads started ${spawns.length} git processes, ` +
        `${countMergeBases(spawns)} of them merge-base: ` +
        spawns.map((args) => args.join(" ")).join("; "),
    );
    assert.equal(
      countMergeBases(spawns),
      0,
      `warm status reads re-ran base resolution: ${spawns
        .map((args) => args.join(" "))
        .join("; ")}`,
    );
    assert.equal(
      spawns.filter((args) => args[0] === "config").length,
      5,
      `five reads took ${spawns.filter((args) => args[0] === "config").length} config processes`,
    );

    // Moving a remote branch changes the nearest base and must re-resolve.
    yield* git(cwd, ["push", "--force", "origin", "HEAD:main"]);
    spawns.length = 0;
    const afterRefChange = yield* localStatus(cwd);
    assert.equal(afterRefChange.branchChanges?.baseRef, "origin/main");
    assert.isAbove(countMergeBases(spawns), 0);

    // Recording a base in branch config changes the answer and must re-resolve.
    yield* git(cwd, ["config", "branch.feature/x.houston-merge-base", "origin/develop"]);
    spawns.length = 0;
    const afterConfigChange = yield* localStatus(cwd);
    assert.equal(afterConfigChange.branchChanges?.baseRef, "origin/develop");
    assert.isAbove(countMergeBases(spawns), 0);

    // The re-resolved answer is cached again; a later read does not serve the old base.
    yield* localStatus(cwd);
    const afterRepeat = yield* localStatus(cwd);
    assert.equal(afterRepeat.branchChanges?.baseRef, "origin/develop");
  }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
});

it.effect("revalidates a cached base with one listing after its TTL", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const cwd = yield* makeFiveRemoteBranchFeature;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    assert.equal((yield* driver.resolveBaseBranch(cwd, "feature/x"))?.baseRef, "origin/develop");

    yield* TestClock.adjust("6 minutes");
    spawns.length = 0;
    assert.equal((yield* driver.resolveBaseBranch(cwd, "feature/x"))?.baseRef, "origin/develop");
    assert.equal(
      countMergeBases(spawns),
      0,
      `an expired base was resolved again: ${spawns.map((args) => args.join(" ")).join("; ")}`,
    );
    assert.isAtMost(
      spawns.filter((args) => args[0] === "for-each-ref").length,
      1,
      `an unchanged base took more than one listing: ${spawns
        .map((args) => args.join(" "))
        .join("; ")}`,
    );
  }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
});

it.effect("renews a cached base when a sibling branch changes the stamp", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const cwd = yield* makeFiveRemoteBranchFeature;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    assert.equal((yield* driver.resolveBaseBranch(cwd, "feature/x"))?.baseRef, "origin/develop");

    // A new local branch moves the refs directory's stamp without touching the base's inputs.
    yield* git(cwd, ["branch", "sibling-work", "main"]);
    spawns.length = 0;
    assert.equal((yield* driver.resolveBaseBranch(cwd, "feature/x"))?.baseRef, "origin/develop");
    assert.equal(
      countMergeBases(spawns),
      0,
      `stamp churn resolved the base again: ${spawns.map((args) => args.join(" ")).join("; ")}`,
    );
  }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
});

it.effect("labels base resolution cold, ttl or stamp by what re-resolved it", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const cwd = yield* makeFiveRemoteBranchFeature;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        if (options.name === "resolveBaseBranchRef.cached") spans.push(span);
        return span;
      },
    });
    const reasons = () => spans.splice(0).map((span) => span.attributes.get("reason"));
    const resolve = () =>
      driver.resolveBaseBranch(cwd, "feature/x").pipe(Effect.withTracer(tracer));

    yield* resolve();
    assert.deepEqual(reasons(), ["cold"]);

    yield* TestClock.adjust("6 minutes");
    yield* resolve();
    assert.deepEqual(reasons(), ["ttl"]);

    yield* git(cwd, ["branch", "sibling-work", "main"]);
    yield* resolve();
    assert.deepEqual(reasons(), ["stamp"]);

    // A ref the revalidation snapshot covers but the stamp does not: after the TTL the entry
    // must re-resolve with an unchanged stamp, and say the TTL, not the stamp, caused it.
    yield* git(cwd, ["update-ref", "refs/custom/base", "main"]);
    yield* git(cwd, ["config", "branch.feature/x.houston-merge-base", "refs/custom/base"]);
    yield* resolve();
    assert.deepEqual(reasons(), ["stamp"]);
    yield* TestClock.adjust("6 minutes");
    yield* git(cwd, ["update-ref", "refs/custom/base", "HEAD"]);
    yield* resolve();
    assert.deepEqual(reasons(), ["ttl"]);
  }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
});

const makeTiedCandidateFeature = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-tied-remote-" });
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-tied-spawns-" });
  const commit = (message: string, seconds: number) =>
    git(cwd, ["commit", "-m", message], {
      GIT_AUTHOR_DATE: `@${seconds} +0000`,
      GIT_COMMITTER_DATE: `@${seconds} +0000`,
    });
  yield* git(remote, ["init", "--bare", "-b", "main"]);
  yield* git(cwd, ["init", "-b", "main"]);
  yield* git(cwd, ["config", "user.email", "test@test.com"]);
  yield* git(cwd, ["config", "user.name", "Test"]);
  yield* fileSystem.writeFileString(path.join(cwd, "root.txt"), "root\n");
  yield* git(cwd, ["add", "."]);
  yield* commit("root", 1_000_000_000);
  yield* git(cwd, ["checkout", "-b", "develop"]);
  yield* fileSystem.writeFileString(path.join(cwd, "develop.txt"), "develop\n");
  yield* git(cwd, ["add", "."]);
  yield* commit("develop work", 1_000_000_200);
  yield* git(cwd, ["checkout", "main"]);
  yield* fileSystem.writeFileString(path.join(cwd, "main.txt"), "main\n");
  yield* git(cwd, ["add", "."]);
  yield* commit("main work", 1_000_000_100);
  // HEAD merges both, so main and develop are one commit away each.
  yield* git(cwd, ["checkout", "-b", "feature/tied"]);
  yield* git(cwd, ["merge", "--no-ff", "develop", "-m", "merge develop"]);
  yield* git(cwd, ["remote", "add", "origin", remote]);
  yield* git(cwd, ["push", "origin", "main", "develop"]);
  yield* git(cwd, ["remote", "set-head", "origin", "main"]);
  return cwd;
});

it.effect("prefers a tie's latest merge base with one batched timestamp read", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const cwd = yield* makeTiedCandidateFeature;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    spawns.length = 0;
    const base = yield* driver.resolveBaseBranch(cwd, "feature/tied");
    // Equal distance, so the later merge base wins: develop's commit is newer than main's.
    assert.equal(base?.baseRef, "origin/develop");
    assert.equal(
      countMergeBases(spawns),
      2,
      `a tie took ${countMergeBases(spawns)} merge-base processes: ${spawns
        .map((args) => args.join(" "))
        .join("; ")}`,
    );
    assert.equal(
      spawns.filter((args) => args[0] === "log" && args.includes("--no-walk")).length,
      1,
      `a tie took more than one timestamp read: ${spawns.map((args) => args.join(" ")).join("; ")}`,
    );
  }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
});
