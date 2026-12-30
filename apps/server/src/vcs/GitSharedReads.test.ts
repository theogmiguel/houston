import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import { sharedReadScopeOf, withSharedGitReads } from "./sharedGitReads.ts";
import * as VcsProcess from "./VcsProcess.ts";

const isGitCommand = (command: string) => {
  const name = command.split(/[\\/]/).at(-1)?.toLowerCase();
  return name === "git" || name === "git.exe";
};

/** The git subcommand of a spawn, past its leading `-C <dir>` and `-c <key=value>` options. */
const subcommandOf = (args: ReadonlyArray<string>) => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "-C" || arg === "-c" || arg === "--git-dir") index += 1;
    else if (!arg.startsWith("-")) return arg;
  }
  return "?";
};

const countBySubcommand = (spawns: ReadonlyArray<ReadonlyArray<string>>) => {
  const counts: Record<string, number> = {};
  for (const args of spawns) counts[subcommandOf(args)] = (counts[subcommandOf(args)] ?? 0) + 1;
  return counts;
};

const makeLayer = (spawns: Array<ReadonlyArray<string>>) =>
  GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "houston-shared-reads-" })),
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

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const process = yield* VcsProcess.VcsProcess;
    yield* process.run({ operation: "test.git", command: "git", args: ["-C", cwd, ...args], cwd });
  });

const makeRepository = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-shared-remote-" });
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-shared-reads-" });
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
  yield* git(cwd, ["checkout", "-b", "feature-a"]);
  yield* fileSystem.writeFileString(path.join(cwd, "README.md"), "hello world\n");
  return { cwd, remote };
});

const addWorktree = (repository: string, branch: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-shared-tree-" });
    const worktree = path.join(parent, branch);
    yield* git(repository, ["worktree", "add", "-b", branch, worktree, "main"]);
    yield* fileSystem.writeFileString(path.join(worktree, "EXTRA.md"), `${branch} commit\n`);
    yield* git(worktree, ["add", "EXTRA.md"]);
    yield* git(worktree, ["commit", "-m", branch]);
    yield* fileSystem.writeFileString(path.join(worktree, "README.md"), `${branch}\n`);
    return worktree;
  });

const localStatus = (cwd: string) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    return yield* driver.statusDetailsLocal(cwd, {
      includeDivergence: false,
      includeBranchChanges: true,
    });
  });

// Every refresh asks before any read starts, as threads ending in the same instant do.
const refreshTogether = (cwds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const fibers = yield* Effect.forEach(
      cwds,
      (cwd) =>
        withSharedGitReads(Deferred.await(gate).pipe(Effect.andThen(localStatus(cwd)))).pipe(
          Effect.forkChild({ startImmediately: true }),
        ),
      { concurrency: 1 },
    );
    yield* Deferred.succeed(gate, undefined);
    return yield* Fiber.joinAll(fibers);
  });

describe("reads shared by the refreshes of one turn end", () => {
  it.effect("runs status, diff-index and diff once for two threads in one working tree", () => {
    const spawns: Array<ReadonlyArray<string>> = [];
    return Effect.gen(function* () {
      const { cwd } = yield* makeRepository;
      yield* localStatus(cwd);
      spawns.length = 0;
      yield* localStatus(cwd);
      const alone = countBySubcommand(spawns);
      assert.equal(alone["status"], 1);
      assert.equal(alone["diff-index"], 1);
      assert.equal(alone["diff"], 1);

      spawns.length = 0;
      const [first, second] = yield* refreshTogether([cwd, cwd]);

      assert.deepEqual(first, second);
      assert.deepEqual(countBySubcommand(spawns), alone);
    }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
  });

  it.effect("caches the index path after listRefs warmed repository paths without one", () => {
    const spawns: Array<ReadonlyArray<string>> = [];
    return Effect.gen(function* () {
      const { cwd } = yield* makeRepository;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* driver.listRefs({ cwd });
      yield* localStatus(cwd);
      spawns.length = 0;
      yield* localStatus(cwd);
      assert.equal(countBySubcommand(spawns)["rev-parse"] ?? 0, 0);
    }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
  });

  it.effect(
    "runs them once per working tree for threads in two worktrees of one repository",
    () => {
      const spawns: Array<ReadonlyArray<string>> = [];
      return Effect.gen(function* () {
        const { cwd } = yield* makeRepository;
        const other = yield* addWorktree(cwd, "feature-b");
        yield* localStatus(cwd);
        yield* localStatus(other);
        spawns.length = 0;
        yield* localStatus(cwd);
        const alone = countBySubcommand(spawns);

        spawns.length = 0;
        const [first, second] = yield* refreshTogether([cwd, other]);

        const counts = countBySubcommand(spawns);
        assert.equal(counts["status"], 2);
        assert.equal(counts["diff-index"], 2);
        assert.equal(counts["diff"], 2);
        // Each worktree is read for what it holds, not for the other's.
        assert.notDeepEqual(first, second);
        assert.equal(first!.branch, "feature-a");
        assert.equal(second!.branch, "feature-b");
        assert.notDeepEqual(first!.branchChanges, second!.branchChanges);
        // Reads that name the repository, not a worktree, run once for both.
        assert.isAtMost(counts["remote"] ?? 0, alone["remote"] ?? 0);
        assert.isAtMost(counts["symbolic-ref"] ?? 0, alone["symbolic-ref"] ?? 0);
      }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
    },
  );

  it.effect(
    "reads the branch, remote and base of a repository once for threads ending together",
    () => {
      // Cold caches, a fresh driver and repository each time: what one thread costs, then two.
      const coldCounts = (threads: number) => {
        const spawns: Array<ReadonlyArray<string>> = [];
        return Effect.gen(function* () {
          const { cwd } = yield* makeRepository;
          spawns.length = 0;
          yield* refreshTogether(Array.from({ length: threads }, () => cwd));
          return countBySubcommand(spawns);
        }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
      };
      return Effect.gen(function* () {
        const single = yield* coldCounts(1);
        const together = yield* coldCounts(2);
        for (const command of ["symbolic-ref", "for-each-ref", "remote", "show-ref"]) {
          assert.equal(together[command] ?? 0, single[command] ?? 0, command);
        }
        assert.isAtLeast(single["symbolic-ref"] ?? 0, 1);
        assert.isAtLeast(single["for-each-ref"] ?? 0, 1);
        assert.isAtLeast(single["remote"] ?? 0, 1);
        assert.isAtLeast(single["show-ref"] ?? 0, 1);
        assert.deepEqual(together, single);
      });
    },
  );
});

describe("what a refresh shares never reaches a later refresh", () => {
  it.effect(
    "shows a file edited, staged and a branch switched after a refresh in the next one",
    () => {
      const spawns: Array<ReadonlyArray<string>> = [];
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { cwd } = yield* makeRepository;
        const before = yield* withSharedGitReads(localStatus(cwd));
        assert.equal(before.branch, "feature-a");
        assert.deepEqual(
          before.workingTree.files.map((file) => file.path),
          ["README.md"],
        );
        assert.isFalse(before.workingTree.files[0]?.staged ?? false);

        yield* fileSystem.writeFileString(path.join(cwd, "NOTES.md"), "added after the refresh\n");
        yield* git(cwd, ["add", "README.md"]);
        yield* git(cwd, ["switch", "-c", "feature-c"]);
        const after = yield* withSharedGitReads(localStatus(cwd));

        assert.equal(after.branch, "feature-c");
        assert.deepEqual(after.workingTree.files.map((file) => file.path).toSorted(), [
          "NOTES.md",
          "README.md",
        ]);
        const readme = after.workingTree.files.find((file) => file.path === "README.md");
        assert.isTrue(readme?.staged ?? false);
      }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
    },
  );

  it.effect(
    "reads again for a refresh asked after another one's read began, while it is open",
    () => {
      const spawns: Array<ReadonlyArray<string>> = [];
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { cwd } = yield* makeRepository;
        const readDone = yield* Deferred.make<void>();
        const stayOpen = yield* Deferred.make<void>();
        // The first refresh has read the tree and is still in flight when the second one asks.
        const first = yield* withSharedGitReads(
          localStatus(cwd).pipe(
            Effect.tap(() => Deferred.succeed(readDone, undefined)),
            Effect.andThen(Deferred.await(stayOpen)),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(readDone);

        yield* fileSystem.writeFileString(
          path.join(cwd, "NOTES.md"),
          "added after the first read\n",
        );
        spawns.length = 0;
        const second = yield* withSharedGitReads(localStatus(cwd));

        assert.deepEqual(second.workingTree.files.map((file) => file.path).toSorted(), [
          "NOTES.md",
          "README.md",
        ]);
        assert.equal(countBySubcommand(spawns)["status"], 1);
        yield* Deferred.succeed(stayOpen, undefined);
        yield* Fiber.join(first);
      }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
    },
  );

  it.effect(
    "reads behindCount 0 in a fresh shared scope after pullCurrentBranch even while an earlier refresh stays open",
    () => {
      const spawns: Array<ReadonlyArray<string>> = [];
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { cwd } = yield* makeRepository;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        // Put `main` cleanly 1 commit behind `origin/main`.
        yield* git(cwd, ["checkout", "--", "README.md"]);
        yield* git(cwd, ["switch", "main"]);
        yield* fileSystem.writeFileString(path.join(cwd, "README.md"), "upstream update\n");
        yield* git(cwd, ["add", "README.md"]);
        yield* git(cwd, ["commit", "-m", "upstream commit"]);
        yield* git(cwd, ["push", "origin", "main"]);
        yield* git(cwd, ["reset", "--hard", "HEAD~1"]);

        const readDone = yield* Deferred.make<void>();
        const stayOpen = yield* Deferred.make<void>();
        const earlier = yield* withSharedGitReads(
          driver.statusDetailsRemote(cwd, { refreshUpstream: false }).pipe(
            Effect.tap(() => Deferred.succeed(readDone, undefined)),
            Effect.tap(() => Deferred.await(stayOpen)),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(readDone);

        // Pull outside the pre-pull scope, then read remote status in a fresh shared scope.
        const pulled = yield* driver.pullCurrentBranch(cwd);
        assert.equal(pulled.status, "pulled");

        const after = yield* withSharedGitReads(
          driver.statusDetailsRemote(cwd, { refreshUpstream: false }),
        );
        yield* Deferred.succeed(stayOpen, undefined);
        const before = yield* Fiber.join(earlier);

        assert.equal(before.behindCount, 1);
        assert.equal(before.aheadCount, 0);
        assert.equal(after.behindCount, 0);
        assert.equal(after.aheadCount, 0);
      }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
    },
  );
});

describe("sharedReadScopeOf classification guards", () => {
  const scopeOf = (args: ReadonlyArray<string>) =>
    sharedReadScopeOf({ operation: "test.scope", cwd: "/repo", args });

  it("rejects mutating symbolic-ref flags and keeps safe read forms", () => {
    assert.isUndefined(scopeOf(["symbolic-ref", "--delete", "refs/heads/topic"]));
    assert.isUndefined(scopeOf(["symbolic-ref", "-d", "refs/heads/topic"]));
    assert.isUndefined(scopeOf(["symbolic-ref", "-m", "reason", "HEAD", "refs/heads/main"]));
    assert.isUndefined(scopeOf(["symbolic-ref", "HEAD", "refs/heads/main"]));
    assert.isUndefined(scopeOf(["symbolic-ref"]));
    assert.deepStrictEqual(scopeOf(["symbolic-ref", "--quiet", "HEAD"]), {
      repositoryWide: false,
    });
    assert.deepStrictEqual(scopeOf(["symbolic-ref", "--short", "-q", "HEAD"]), {
      repositoryWide: false,
    });
    assert.deepStrictEqual(scopeOf(["symbolic-ref", "refs/remotes/origin/HEAD"]), {
      repositoryWide: true,
    });
  });

  it("scopes show-ref --head to the worktree and keeps non-HEAD show-ref repository-wide", () => {
    assert.deepStrictEqual(scopeOf(["show-ref", "--head"]), { repositoryWide: false });
    assert.deepStrictEqual(scopeOf(["show-ref", "--verify", "--quiet", "refs/heads/main"]), {
      repositoryWide: true,
    });
  });
});

describe("the git lane the user's actions use", () => {
  it.effect("starts a user's git action at once while refreshes fill their share of the lane", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const starts = yield* Queue.unbounded<string>();
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          yield* Queue.offer(
            starts,
            ChildProcess.isStandardCommand(command) ? command.args.map(String).join(" ") : "",
          );
          const exitCode = Deferred.await(gate).pipe(Effect.as(ChildProcessSpawner.ExitCode(0)));
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode,
            exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited" as const, code })),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.encodeText(Stream.make("ok")),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "houston-lane-" })),
      );
      const read = (name: string) =>
        driver.execute({
          operation: "test.refreshRead",
          cwd: `/repo/${name}`,
          args: ["status", name],
        });
      // Eight refreshes, each of its own tree, so none of them shares another's read.
      const refreshes = yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => `tree-${index}`),
        (name) => withSharedGitReads(read(name)).pipe(Effect.forkChild),
      );
      yield* TestClock.adjust("1 second");
      const refreshStarts = yield* Queue.takeAll(starts);
      assert.isBelow(refreshStarts.length, 8);

      const user = yield* driver
        .execute({ operation: "test.userDiff", cwd: "/repo/tree-0", args: ["diff", "--stat"] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      const userStarts = yield* Queue.takeAll(starts);
      assert.deepStrictEqual([...userStarts], ["diff --stat"]);

      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(user);
      yield* Fiber.joinAll(refreshes);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
