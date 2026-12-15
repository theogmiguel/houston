import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  GitCommandError,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
} from "@houston-app/contracts";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";
import * as VcsStatusBroadcaster from "./VcsStatusBroadcaster.ts";

// Local status runs after every turn and on every poll; each Windows git process costs about
// 60 ms. Warm means the repository paths, default branch and remote caches are filled. One
// process verifies the branch still exists after the status read, so a rename cannot keep a
// guessed Changes base.
const WARM_FEATURE_BRANCH_STATUS_GIT_BUDGET = 5;

const isGitCommand = (command: string) => {
  const name = command.split(/[\\/]/).at(-1)?.toLowerCase();
  return name === "git" || name === "git.exe";
};

const makeLayer = (spawns: Array<ReadonlyArray<string>>) =>
  GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "houston-status-spawns-" })),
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

const makeFeatureBranch = (branch: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-status-remote-" });
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-status-spawns-" });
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
    yield* git(cwd, ["checkout", "-b", branch]);
    yield* fileSystem.writeFileString(path.join(cwd, "README.md"), "hello world\n");
    return cwd;
  });

const localStatus = (cwd: string) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    return yield* driver.statusDetailsLocal(cwd, {
      includeDivergence: false,
      includeBranchChanges: true,
    });
  });

const makeBroadcasterLayer = (
  spawns: Array<ReadonlyArray<string>>,
  hooks: {
    readonly localStatus: (input: {
      readonly cwd: string;
    }) => Effect.Effect<VcsStatusLocalResult, GitCommandError, GitVcsDriver.GitVcsDriver>;
    readonly remoteStatus: (cwd: string) => Effect.Effect<VcsStatusRemoteResult | null, never>;
  },
) => {
  const driverLayer = makeLayer(spawns);
  const workflowLayer = Layer.effect(
    GitWorkflowService.GitWorkflowService,
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const service = {
        localStatus: (input: { readonly cwd: string }) =>
          Effect.provideService(hooks.localStatus(input), GitVcsDriver.GitVcsDriver, driver),
        currentBranch: () => Effect.succeed("feature"),
        remoteStatus: () => hooks.remoteStatus("feature"),
        invalidateLocalStatus: () => Effect.void,
        invalidateRemoteStatus: () => Effect.void,
        invalidateStatus: () => Effect.void,
      } as unknown as GitWorkflowService.GitWorkflowService["Service"];
      return GitWorkflowService.GitWorkflowService.of(service);
    }),
  ).pipe(Layer.provide(driverLayer));
  return VcsStatusBroadcaster.layer.pipe(
    Layer.provide(workflowLayer),
    Layer.provide(
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(true),
      }),
    ),
    Layer.provideMerge(driverLayer),
  );
};

const readLocalStatusFromDriver = (
  cwd: string,
): Effect.Effect<VcsStatusLocalResult, GitCommandError, GitVcsDriver.GitVcsDriver> =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const details = yield* driver.statusDetailsLocal(cwd, {
      includeDivergence: false,
      includeBranchChanges: true,
    });
    return {
      isRepo: details.isRepo,
      hasPrimaryRemote: details.hasOriginRemote,
      isDefaultRef: details.isDefaultBranch,
      refName: details.branch,
      hasWorkingTreeChanges: details.hasWorkingTreeChanges,
      workingTree: details.workingTree,
      ...(details.branchChanges ? { branchChanges: details.branchChanges } : {}),
      ...(details.pausedOperation ? { pausedOperation: details.pausedOperation } : {}),
    } satisfies VcsStatusLocalResult;
  });

const featureRemoteStatus = (): VcsStatusRemoteResult & { readonly branch: string } => ({
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
  branch: "feature",
});

it.effect("refreshes a feature branch's local status within its git budget", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const cwd = yield* makeFeatureBranch("feature");
    yield* localStatus(cwd);
    spawns.length = 0;
    const status = yield* localStatus(cwd);

    assert.deepEqual(status.branchChanges, {
      baseRef: "origin/main",
      insertions: 1,
      deletions: 1,
    });
    assert.isAtMost(
      spawns.length,
      WARM_FEATURE_BRANCH_STATUS_GIT_BUDGET,
      `local status started ${spawns.length} git processes: ${spawns.map((args) => args.join(" ")).join("; ")}`,
    );
    // The cold read cached the index path with the repository paths, so a warm read runs none.
    assert.deepEqual(
      spawns.filter((args) => args[0] === "rev-parse"),
      [],
      `local status re-resolved repository paths: ${spawns
        .map((args) => args.join(" "))
        .join("; ")}`,
    );
    assert.isAtMost(
      spawns.filter((args) => args[0] === "config").length,
      2,
      `local status read config ${spawns.filter((args) => args[0] === "config").length} times`,
    );
  }).pipe(Effect.scoped, Effect.provide(makeLayer(spawns)));
});

it.effect("an idle remote poll reuses local status without extra git spawns", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const polled = yield* Deferred.make<void>();
    let localStatusCalls = 0;
    let remoteStatusCalls = 0;
    const layer = makeBroadcasterLayer(spawns, {
      localStatus: (input) =>
        Effect.suspend(() => {
          localStatusCalls += 1;
          return readLocalStatusFromDriver(input.cwd);
        }),
      remoteStatus: () =>
        Effect.suspend(() => {
          remoteStatusCalls += 1;
          return remoteStatusCalls === 2
            ? Deferred.succeed(polled, undefined).pipe(Effect.as(featureRemoteStatus()))
            : Effect.succeed(featureRemoteStatus());
        }),
    });
    return yield* Effect.gen(function* () {
      const cwd = yield* makeFeatureBranch("feature");
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd });
      assert.equal(localStatusCalls, 1);
      assert.equal(remoteStatusCalls, 1);
      const subscribed = yield* Deferred.make<void>();
      yield* broadcaster.streamStatus({ cwd }).pipe(
        Stream.runForEach((event) =>
          event._tag === "snapshot" ? Deferred.succeed(subscribed, undefined) : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      spawns.length = 0;
      yield* TestClock.adjust("30 seconds");
      yield* Deferred.await(polled);

      assert.equal(localStatusCalls, 1);
      assert.equal(remoteStatusCalls, 2);
      assert.deepEqual(spawns, []);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
});

it.effect("overlapping wake refreshes share one local read and its git spawns", () => {
  const spawns: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let localStatusCalls = 0;
    let remoteStatusCalls = 0;
    const layer = makeBroadcasterLayer(spawns, {
      localStatus: (input) =>
        Effect.suspend(() => {
          localStatusCalls += 1;
          return readLocalStatusFromDriver(input.cwd);
        }),
      remoteStatus: () =>
        Effect.suspend(() => {
          remoteStatusCalls += 1;
          if (remoteStatusCalls !== 2) return Effect.succeed(featureRemoteStatus());
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(featureRemoteStatus()),
          );
        }),
    });
    return yield* Effect.gen(function* () {
      const cwd = yield* makeFeatureBranch("feature");
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd });
      assert.equal(localStatusCalls, 1);
      assert.equal(remoteStatusCalls, 1);

      spawns.length = 0;
      const first = yield* broadcaster
        .refreshStatus(cwd)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(started);
      const second = yield* broadcaster
        .refreshStatus(cwd)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      const third = yield* broadcaster
        .refreshStatus(cwd)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      yield* Effect.all([Fiber.join(first), Fiber.join(second), Fiber.join(third)]);

      assert.equal(localStatusCalls, 2);
      assert.equal(remoteStatusCalls, 2);
      assert.isAtMost(
        spawns.length,
        WARM_FEATURE_BRANCH_STATUS_GIT_BUDGET,
        `wake refresh started ${spawns.length} git processes: ${spawns
          .map((args) => args.join(" "))
          .join("; ")}`,
      );
      assert.deepEqual(
        spawns.filter((args) => args[0] === "rev-parse"),
        [],
        `wake refresh re-resolved repository paths: ${spawns
          .map((args) => args.join(" "))
          .join("; ")}`,
      );
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
});

it.effect.each([
  ["houston-merge-base-ref", "refs/heads/release.v2", "refs/heads/release.v2"],
  ["houston-merge-base", "release.v2", "release.v2"],
  ["gh-merge-base", "release.v2", "release.v2"],
] as const)(
  "reads a recorded %s for a branch whose name holds pattern characters",
  ([key, value, baseRef]) =>
    Effect.gen(function* () {
      const branch = "fix/a+b.(c)";
      const cwd = yield* makeFeatureBranch(branch);
      yield* git(cwd, ["branch", "release.v2", "main"]);
      yield* git(cwd, ["config", `branch.${branch}.${key}`, value]);
      // A branch whose name matches the escaped one only as a pattern must not leak its base.
      yield* git(cwd, ["config", "branch.fix/aab.xcx.houston-merge-base", "main"]);

      const status = yield* localStatus(cwd);

      assert.equal(status.branchChanges?.baseRef, baseRef);
    }).pipe(Effect.scoped, Effect.provide(makeLayer([]))),
);
