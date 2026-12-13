import * as NodeV8 from "node:v8";
import * as NodeVM from "node:vm";

import { SourceControlProviderKind } from "@houston-app/contracts";
import { assert, it, describe } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Scheduler from "effect/Scheduler";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import type {
  BackgroundScope,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  VcsStatusStreamEvent,
} from "@houston-app/contracts";
import { GitCommandError, GitManagerError } from "@houston-app/contracts";

import * as VcsStatusBroadcaster from "./VcsStatusBroadcaster.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { symlinksSupported } from "@houston-app/shared/testing/symlinks";

NodeV8.setFlagsFromString("--expose-gc");
const collectGarbage = NodeVM.runInNewContext("gc") as () => void;
// WeakRefs created in a job keep their targets alive until it ends.
const eventLoopTurn = Effect.promise(
  // oxlint-disable-next-line houston/no-real-time-wait-in-tests -- a zero-delay macrotask boundary that ends the job holding the WeakRef targets, not a wait for time
  () => new Promise<void>((resolve) => setImmediate(resolve)),
);

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const baseLocalStatus: VcsStatusLocalResult = {
  isRepo: true,
  sourceControlProvider: {
    kind: SourceControlProviderKind.make("github"),
    name: "GitHub",
    baseUrl: "https://github.com",
  },
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature/status-broadcast",
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
};

const baseRemoteStatus: VcsStatusRemoteResult = {
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

const remoteStatusWithPr: VcsStatusRemoteResult = {
  ...baseRemoteStatus,
  pr: {
    number: 2978,
    title: "[codex] Rewrite client connection architecture",
    url: "https://github.com/example/houston/pull/2978",
    baseRef: "main",
    headRef: "upstream-topic",
    state: "open",
  },
};

function layerTestFor(state: {
  currentLocalStatus: VcsStatusLocalResult;
  // The branch the remote read saw, as GitManager reports it; older fakes omit it.
  currentRemoteStatus: (VcsStatusRemoteResult & { branch?: string | null }) | null;
  localStatusCalls: number;
  remoteStatusCalls: number;
  localInvalidationCalls: number;
  remoteInvalidationCalls: number;
  remoteStatusRefreshUpstreamValues?: Array<boolean | undefined>;
  remoteStatusError?: GitManagerError;
  backgroundWorkEnabled?: boolean;
  automaticFetchInterval?: Effect.Effect<Duration.Duration>;
  beforeRemoteStatus?: Effect.Effect<void>;
  beforeLocalStatus?: Effect.Effect<void>;
  fileSystem?: FileSystem.FileSystem;
  pullCurrentBranch?: GitWorkflowService.GitWorkflowService["Service"]["pullCurrentBranch"];
  currentUpstream?: GitWorkflowService.GitWorkflowService["Service"]["currentUpstream"];
  fetchRemote?: GitWorkflowService.GitWorkflowService["Service"]["fetchRemote"];
  statusDetailsRemote?: GitWorkflowService.GitWorkflowService["Service"]["statusDetailsRemote"];
  fastForwardToUpstream?: GitWorkflowService.GitWorkflowService["Service"]["fastForwardToUpstream"];
  resolveCommit?: GitWorkflowService.GitWorkflowService["Service"]["resolveCommit"];
}) {
  return VcsStatusBroadcaster.layer.pipe(
    Layer.provideMerge(
      state.fileSystem
        ? Layer.succeed(FileSystem.FileSystem, state.fileSystem)
        : NodeServices.layer,
    ),
    Layer.provide(layerBackgroundPolicy(() => state.backgroundWorkEnabled !== false)),
    Layer.provide(
      Layer.succeed(
        VcsStatusBroadcaster.VcsAutomaticFetchInterval,
        state.automaticFetchInterval ?? Effect.succeed(Duration.seconds(30)),
      ),
    ),
    Layer.provide(
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        localStatus: () =>
          Effect.suspend(() => {
            state.localStatusCalls += 1;
            return (state.beforeLocalStatus ?? Effect.void).pipe(
              Effect.as(state.currentLocalStatus),
            );
          }),
        currentBranch: () => Effect.sync(() => state.currentLocalStatus.refName),
        remoteStatus: (_input, options) =>
          Effect.suspend(() => {
            return (state.beforeRemoteStatus ?? Effect.void).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  state.remoteStatusCalls += 1;
                  state.remoteStatusRefreshUpstreamValues?.push(options?.refreshUpstream);
                  return state.currentRemoteStatus;
                }),
              ),
              Effect.tap(() =>
                state.remoteStatusError ? Effect.fail(state.remoteStatusError) : Effect.void,
              ),
            );
          }),
        invalidateLocalStatus: () =>
          Effect.sync(() => {
            state.localInvalidationCalls += 1;
          }),
        invalidateRemoteStatus: () =>
          Effect.sync(() => {
            state.remoteInvalidationCalls += 1;
          }),
        invalidateStatus: () =>
          Effect.sync(() => {
            state.localInvalidationCalls += 1;
            state.remoteInvalidationCalls += 1;
          }),
        ...(state.pullCurrentBranch ? { pullCurrentBranch: state.pullCurrentBranch } : {}),
        ...(state.currentUpstream ? { currentUpstream: state.currentUpstream } : {}),
        ...(state.fetchRemote ? { fetchRemote: state.fetchRemote } : {}),
        ...(state.statusDetailsRemote ? { statusDetailsRemote: state.statusDetailsRemote } : {}),
        ...(state.fastForwardToUpstream
          ? { fastForwardToUpstream: state.fastForwardToUpstream }
          : {}),
        ...(state.resolveCommit ? { resolveCommit: state.resolveCommit } : {}),
      }),
    ),
  );
}

function layerBackgroundPolicy(shouldRunScopeWork: (scope: BackgroundScope) => boolean) {
  return Layer.mock(BackgroundPolicy.BackgroundPolicy)({
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    snapshot: Effect.succeed({
      hostPower: {
        source: "unknown",
        idle: "unknown",
        idleSeconds: null,
        locked: "unknown",
        suspended: false,
        onBattery: "unknown",
        lowPowerMode: "unknown",
        thermalState: "unknown",
        stale: true,
        updatedAt: TEST_EPOCH,
      },
      leases: [],
      activeForegroundLeaseCount: 0,
      activeScopeKeys: [],
      shouldRunOpportunisticWork: false,
      updatedAt: TEST_EPOCH,
    }),
    shouldRunScopeWork: (scope) => Effect.sync(() => shouldRunScopeWork(scope)),
    shouldRunOpportunisticWork: Effect.succeed(true),
  });
}

describe("VcsStatusBroadcaster", () => {
  it.effect("refreshes queued behind a running one share the next git status read", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      fileSystem: FileSystem.makeNoop({ realPath: (cwd) => Effect.succeed(cwd) }),
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      state.beforeLocalStatus = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      const running = yield* broadcaster
        .refreshLocalStatus("/repo")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(started);
      // Requested while the first read runs, so that read may predate their change.
      state.currentLocalStatus = { ...baseLocalStatus, hasWorkingTreeChanges: true };
      const queued = yield* Effect.all(
        [broadcaster.refreshLocalStatus("/repo"), broadcaster.refreshLocalStatus("/repo")],
        { concurrency: "unbounded" },
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);

      assert.isFalse((yield* Fiber.join(running)).hasWorkingTreeChanges);
      const [second, third] = yield* Fiber.join(queued);
      assert.isTrue(second.hasWorkingTreeChanges);
      assert.isTrue(third.hasWorkingTreeChanges);
      assert.strictEqual(state.localStatusCalls, 2);

      yield* broadcaster.refreshLocalStatus("/repo");
      assert.strictEqual(state.localStatusCalls, 3);
    }).pipe(Effect.provide(layerTestFor(state)), Effect.scoped);
  });

  it.effect("publishes terminal branch switches and validates cached status reads", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: remoteStatusWithPr,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      const branchEvents = yield* broadcaster.streamBranchChanges.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped({ startImmediately: true }),
      );
      const subscribed = yield* Deferred.make<void>();
      const events = yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
        Stream.tap((event) =>
          event._tag === "snapshot" ? Deferred.succeed(subscribed, undefined) : Effect.void,
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);

      state.currentLocalStatus = { ...baseLocalStatus, refName: "main" };
      const refreshed = yield* broadcaster.refreshStatus("/repo", { localOnly: true });
      assert.equal(refreshed.refName, "main");
      assert.isNull(refreshed.pr);
      assert.equal(state.localInvalidationCalls, 1);
      assert.equal(state.remoteStatusCalls, 1);
      assert.equal(state.remoteInvalidationCalls, 2);
      assert.deepStrictEqual((yield* Fiber.join(events)).slice(1), [
        { _tag: "remoteUpdated", remote: null },
        { _tag: "localUpdated", local: state.currentLocalStatus },
      ]);
      assert.isNull((yield* broadcaster.getStatus({ cwd: "/repo" })).pr);
      state.currentLocalStatus = { ...state.currentLocalStatus, hasWorkingTreeChanges: true };
      yield* broadcaster.refreshLocalStatus("/repo");
      state.currentLocalStatus = { ...baseLocalStatus, refName: "union" };
      state.currentRemoteStatus = null;
      const queried = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.equal(queried.refName, "union");
      assert.isNull(queried.pr);
      const snapshot = yield* broadcaster
        .streamStatus({ cwd: "/repo", includeRemote: false })
        .pipe(Stream.take(1), Stream.runCollect);
      assert.deepStrictEqual(snapshot[0], {
        _tag: "snapshot",
        local: state.currentLocalStatus,
        remote: null,
      });
      assert.deepStrictEqual(yield* Fiber.join(branchEvents), [
        { cwd: "/repo", refName: "main" },
        { cwd: "/repo", refName: "union" },
      ]);
    }).pipe(Effect.provide(layerTestFor(state)));
  });

  it.effect(
    "preserves cached remote status when a local-only refresh stays on the same branch",
    () => {
      const state = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: { ...remoteStatusWithPr, aheadCount: 2, behindCount: 3 },
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
      };

      return Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const initial = yield* broadcaster.getStatus({ cwd: "/repo" });
        const refreshed = yield* broadcaster.refreshStatus("/repo", { localOnly: true });
        assert.deepStrictEqual(refreshed, initial);
        assert.deepStrictEqual(yield* broadcaster.getStatus({ cwd: "/repo" }), refreshed);
        assert.equal(state.localInvalidationCalls, 1);
        assert.equal(state.remoteInvalidationCalls, 1);
        assert.equal(state.remoteStatusCalls, 1);
      }).pipe(Effect.provide(layerTestFor(state)));
    },
  );

  it.effect("clears the previous branch's remote status after an in-flight PR refresh", () => {
    const remoteReadStarted = Deferred.makeUnsafe<void>();
    const releaseRemoteRead = Deferred.makeUnsafe<void>();
    const state = {
      currentLocalStatus: baseLocalStatus,
      // The in-flight read saw the old branch before the checkout switched.
      currentRemoteStatus: { ...remoteStatusWithPr, branch: baseLocalStatus.refName },
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      beforeRemoteStatus: Effect.void,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      state.beforeRemoteStatus = Deferred.succeed(remoteReadStarted, undefined).pipe(
        Effect.andThen(Deferred.await(releaseRemoteRead)),
      );
      const remoteRefresh = yield* broadcaster
        .refreshPullRequestStatus("/repo")
        .pipe(Effect.forkScoped);
      yield* Deferred.await(remoteReadStarted);
      state.currentLocalStatus = { ...baseLocalStatus, refName: "main" };
      const localRefresh = yield* broadcaster
        .refreshStatus("/repo", { localOnly: true })
        .pipe(Effect.forkScoped);
      yield* Deferred.succeed(releaseRemoteRead, undefined);
      yield* Fiber.join(remoteRefresh);
      yield* Fiber.join(localRefresh);

      const status = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.equal(status.refName, "main");
      assert.isNull(status.pr);
      assert.equal(status.aheadCount, 0);
      assert.equal(status.behindCount, 0);
      assert.equal(state.remoteStatusCalls, 2);
    }).pipe(Effect.provide(layerTestFor(state)));
  });

  it.effect.skipIf(!symlinksSupported)(
    "automatically pulls an enabled clean default branch when status detects it is behind",
    () => {
      let remoteStatus: VcsStatusRemoteResult = { ...baseRemoteStatus, behindCount: 2 };
      let pullCalls = 0;
      let configuredWorkspaceRoot = "";
      const localStatus: VcsStatusLocalResult = {
        ...baseLocalStatus,
        isDefaultRef: true,
        refName: "main",
      };
      const layerTest = VcsStatusBroadcaster.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provide(layerBackgroundPolicy(() => true)),
        Layer.provide(
          Layer.succeed(VcsStatusBroadcaster.VcsAutoPullPolicy, {
            isEnabled: (cwd) => Effect.succeed(cwd === configuredWorkspaceRoot),
          }),
        ),
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            localStatus: () => Effect.succeed(localStatus),
            currentBranch: () => Effect.succeed(localStatus.refName),
            remoteStatus: () => Effect.succeed(remoteStatus),
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
            invalidateStatus: () => Effect.void,
            pullCurrentBranch: () =>
              Effect.sync(() => {
                pullCalls += 1;
                remoteStatus = { ...remoteStatus, behindCount: 0 };
                return {
                  status: "pulled" as const,
                  refName: "main",
                  upstreamRef: "origin/main",
                };
              }),
          }),
        ),
      );

      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const realDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "houston-vcs-auto-pull-real-",
        });
        const linkParent = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "houston-vcs-auto-pull-link-",
        });
        configuredWorkspaceRoot = path.join(linkParent, "repo-link");
        yield* fileSystem.symlink(realDir, configuredWorkspaceRoot);

        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const status = yield* broadcaster.refreshStatus(configuredWorkspaceRoot);

        assert.equal(pullCalls, 1);
        assert.equal(status.behindCount, 0);
      }).pipe(Effect.provide(layerTest));
    },
  );

  it.effect("refreshes a loaded cwd without reusing a previous branch's PR", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: { ...baseRemoteStatus, aheadCount: 3, behindCount: 5 },
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      remoteStatusRefreshUpstreamValues: [],
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

      assert.isNull(yield* broadcaster.refreshPullRequestStatus("/repo"));
      assert.equal(state.remoteStatusCalls, 0);

      yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.equal(state.remoteStatusCalls, 1);

      state.backgroundWorkEnabled = false;
      state.currentRemoteStatus = { ...remoteStatusWithPr, aheadCount: 7 };
      const refreshed = yield* broadcaster.refreshPullRequestStatus("/repo");
      assert.deepStrictEqual(refreshed, state.currentRemoteStatus);
      const merged = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.equal(merged.aheadCount, 7);
      assert.equal(merged.behindCount, 0);
      assert.equal(state.remoteStatusRefreshUpstreamValues?.at(-1), false);
      assert.equal(state.remoteStatusCalls, 2);
      assert.equal(state.remoteInvalidationCalls, 2);

      state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/next" };
      state.currentRemoteStatus = baseRemoteStatus;
      yield* broadcaster.refreshLocalStatus("/repo");
      const refreshedBranch = yield* broadcaster.refreshPullRequestStatus("/repo");
      assert.deepStrictEqual(refreshedBranch, baseRemoteStatus);
      assert.equal(state.remoteStatusCalls, 3);
      const refreshedStatus = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.equal(refreshedStatus.refName, "feature/next");
      assert.isNull(refreshedStatus.pr);
      assert.equal(state.remoteStatusCalls, 3);
      assert.equal(state.remoteInvalidationCalls, 3);
    }).pipe(Effect.provide(layerTestFor(state)));
  });

  it.effect("a poll that started before the turn-end refresh cannot overwrite its PR", () => {
    const releaseFirstPoll = Deferred.makeUnsafe<void>();
    const firstPollStarted = Deferred.makeUnsafe<void>();
    let remoteReads = 0;
    const layer = VcsStatusBroadcaster.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(layerBackgroundPolicy(() => true)),
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          currentBranch: () => Effect.succeed(baseLocalStatus.refName),
          remoteStatus: () =>
            Effect.gen(function* () {
              remoteReads += 1;
              if (remoteReads === 2) {
                yield* Deferred.succeed(firstPollStarted, undefined);
                yield* Deferred.await(releaseFirstPoll);
                return baseRemoteStatus;
              }
              return remoteReads === 1 ? baseRemoteStatus : remoteStatusWithPr;
            }),
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: () => Effect.void,
          invalidateStatus: () => Effect.void,
        }),
      ),
    );

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });

      const poll = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
      yield* Deferred.await(firstPollStarted);
      const refresh = yield* broadcaster.refreshPullRequestStatus("/repo").pipe(Effect.forkScoped);
      yield* Deferred.succeed(releaseFirstPoll, undefined);
      yield* Fiber.join(poll);
      const refreshed = yield* Fiber.join(refresh);

      assert.deepStrictEqual(refreshed, remoteStatusWithPr);
      const final = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.deepStrictEqual(final.pr, remoteStatusWithPr.pr);
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

  it.effect("an initial status read cannot overwrite an explicit refresh", () => {
    const firstReadStarted = Deferred.makeUnsafe<void>();
    const releaseFirstRead = Deferred.makeUnsafe<void>();
    let remoteReads = 0;
    const layer = VcsStatusBroadcaster.layer.pipe(
      Layer.provide(FileSystem.layerNoop({ realPath: (path) => Effect.succeed(path) })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(layerBackgroundPolicy(() => true)),
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () => Effect.succeed(baseLocalStatus),
          currentBranch: () => Effect.succeed(baseLocalStatus.refName),
          remoteStatus: () =>
            Effect.gen(function* () {
              remoteReads += 1;
              if (remoteReads === 1) {
                yield* Deferred.succeed(firstReadStarted, undefined);
                yield* Deferred.await(releaseFirstRead);
                return baseRemoteStatus;
              }
              return remoteStatusWithPr;
            }),
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: () => Effect.void,
          invalidateStatus: () => Effect.void,
        }),
      ),
    );
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const initial = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
      yield* Deferred.await(firstReadStarted);
      const refresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
      yield* TestClock.adjust(Duration.zero);
      yield* Deferred.succeed(releaseFirstRead, undefined);
      yield* Fiber.join(initial);
      yield* Fiber.join(refresh);
      assert.deepStrictEqual(
        (yield* broadcaster.getStatus({ cwd: "/repo" })).pr,
        remoteStatusWithPr.pr,
      );
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

  it.effect("keeps the published local snapshot when a refresh remote read fails", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      failRemoteStatus: false,
    };
    const layerTest = VcsStatusBroadcaster.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(layerBackgroundPolicy(() => true)),
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () =>
            Effect.sync(() => {
              state.localStatusCalls += 1;
              return state.currentLocalStatus;
            }),
          currentBranch: () => Effect.succeed(state.currentLocalStatus.refName),
          remoteStatus: () =>
            Effect.suspend(() => {
              state.remoteStatusCalls += 1;
              return state.failRemoteStatus
                ? Effect.fail(
                    new GitManagerError({
                      operation: "VcsStatusBroadcaster.test",
                      cwd: "/repo",
                      detail: "remote status failed",
                    }),
                  )
                : Effect.succeed(state.currentRemoteStatus);
            }),
          invalidateLocalStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
            }),
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
          invalidateStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
              state.remoteInvalidationCalls += 1;
            }),
        }),
      ),
    );

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });

      state.currentLocalStatus = {
        ...baseLocalStatus,
        refName: "feature/partial-refresh",
      };
      state.currentRemoteStatus = {
        ...baseRemoteStatus,
        aheadCount: 3,
      };
      state.failRemoteStatus = true;

      const refreshExit = yield* broadcaster.refreshStatus("/repo").pipe(Effect.exit);
      const snapshot = yield* Stream.runHead(
        broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }),
      );

      assert.isTrue(Exit.isFailure(refreshExit));
      assert.isTrue(Option.isSome(snapshot));
      const event = Option.getOrThrow(snapshot);
      assert.equal(event._tag, "snapshot");
      if (event._tag === "snapshot") {
        assert.equal(event.local.refName, "feature/partial-refresh");
        assert.isNull(event.remote);
      }
    }).pipe(Effect.provide(layerTest));
  });

  it.effect.skipIf(!symlinksSupported)(
    "normalizes symlinked CWDs before cache lookup and workflow calls",
    () => {
      const seenCwds: string[] = [];
      const state = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: baseRemoteStatus,
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
      };
      const layerTest = VcsStatusBroadcaster.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provide(layerBackgroundPolicy(() => true)),
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            localStatus: (input) =>
              Effect.sync(() => {
                seenCwds.push(input.cwd);
                state.localStatusCalls += 1;
                return state.currentLocalStatus;
              }),
            currentBranch: () => Effect.succeed(state.currentLocalStatus.refName),
            remoteStatus: (input) =>
              Effect.sync(() => {
                seenCwds.push(input.cwd);
                state.remoteStatusCalls += 1;
                return state.currentRemoteStatus;
              }),
            invalidateLocalStatus: () =>
              Effect.sync(() => {
                state.localInvalidationCalls += 1;
              }),
            invalidateRemoteStatus: () =>
              Effect.sync(() => {
                state.remoteInvalidationCalls += 1;
              }),
          } satisfies Partial<GitWorkflowService.GitWorkflowService["Service"]>),
        ),
      );

      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const realDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "houston-vcs-status-real-",
        });
        const linkParent = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "houston-vcs-status-link-",
        });
        const linkDir = path.join(linkParent, "repo-link");
        yield* fileSystem.symlink(realDir, linkDir);
        const realPath = yield* fileSystem.realPath(realDir);

        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        yield* broadcaster.getStatus({ cwd: linkDir });
        yield* broadcaster.getStatus({ cwd: realDir });

        assert.deepStrictEqual(seenCwds, [realPath, realPath]);
        assert.equal(state.localStatusCalls, 1);
        assert.equal(state.remoteStatusCalls, 1);
      }).pipe(Effect.provide(layerTest));
    },
  );

  it.effect("a remote poll refreshes Changes totals when divergence counts stay the same", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: {
        ...baseLocalStatus,
        branchChanges: { baseRef: "origin/main", insertions: 745, deletions: 24 },
      },
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      const subscribed = yield* Deferred.make<void>();
      const polled = yield* Deferred.make<void>();
      yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
        Stream.runForEach((event) => {
          if (event._tag === "snapshot") return Deferred.succeed(subscribed, undefined);
          if (event._tag === "remoteUpdated") return Deferred.succeed(polled, undefined);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      state.currentLocalStatus = {
        ...baseLocalStatus,
        branchChanges: { baseRef: "origin/main", insertions: 107, deletions: 4 },
      };
      state.currentRemoteStatus = remoteStatusWithPr;
      yield* TestClock.adjust("30 seconds");
      yield* Deferred.await(polled);
      const status = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.deepStrictEqual(status.branchChanges, state.currentLocalStatus.branchChanges);
    }).pipe(Effect.provide(layerTestFor(state)), Effect.scoped);
  });

  it.effect("a poll after a terminal branch switch publishes the new branch's remote part", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: { ...remoteStatusWithPr, branch: baseLocalStatus.refName },
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      const subscribed = yield* Deferred.make<void>();
      const remotePartPublished = yield* Deferred.make<void>();
      yield* broadcaster.streamStatus({ cwd: "/repo" }).pipe(
        Stream.runForEach((event) => {
          if (event._tag === "snapshot") return Deferred.succeed(subscribed, undefined);
          if (event._tag === "remoteUpdated" && event.remote?.pr != null) {
            return Deferred.succeed(remotePartPublished, undefined);
          }
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);

      // A terminal switched the checkout; the next poll's remote read sees the new branch while
      // the cached local status is still the old one.
      state.currentLocalStatus = { ...baseLocalStatus, refName: "other-branch" };
      state.currentRemoteStatus = { ...remoteStatusWithPr, branch: "other-branch" };
      yield* TestClock.adjust("30 seconds");
      yield* TestClock.adjust(Duration.zero);

      assert.isTrue(yield* Deferred.isDone(remotePartPublished));
    }).pipe(Effect.provide(layerTestFor(state)), Effect.scoped);
  });

  it.effect("an explicit refresh reads local totals after the fetch", () => {
    return Effect.gen(function* () {
      const fetchStarted = yield* Deferred.make<void>();
      const finishFetch = yield* Deferred.make<void>();
      let local: VcsStatusLocalResult = {
        ...baseLocalStatus,
        branchChanges: { baseRef: "origin/main", insertions: 745, deletions: 24 },
      };
      let cachedLocal: VcsStatusLocalResult | undefined;
      const readLocalStatus = () => Effect.sync(() => (cachedLocal ??= local));
      const layerTest = VcsStatusBroadcaster.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provide(layerBackgroundPolicy(() => true)),
        Layer.provide(
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            localStatus: readLocalStatus,
            invalidateStatus: () =>
              Effect.sync(() => {
                cachedLocal = undefined;
              }),
            invalidateLocalStatus: () =>
              Effect.sync(() => {
                cachedLocal = undefined;
              }),
            currentBranch: () => Effect.succeed(baseLocalStatus.refName),
            invalidateRemoteStatus: () => Effect.void,
            remoteStatus: () =>
              Deferred.succeed(fetchStarted, undefined).pipe(
                Effect.andThen(Deferred.await(finishFetch)),
                Effect.as(baseRemoteStatus),
              ),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const refresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Deferred.await(fetchStarted);
        // Another reader can refill the local cache while fetch is still running.
        yield* readLocalStatus();
        local = {
          ...baseLocalStatus,
          branchChanges: { baseRef: "origin/main", insertions: 0, deletions: 0 },
        };
        yield* Deferred.succeed(finishFetch, undefined);
        const status = yield* Fiber.join(refresh);
        assert.deepStrictEqual(status.branchChanges, local.branchChanges);
      }).pipe(Effect.provide(layerTest));
    });
  });

  it.effect("publishes local status while an earlier lookup holds the remote lock", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      const subscribed = yield* Deferred.make<void>();
      const published = yield* Deferred.make<VcsStatusLocalResult>();
      yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
        Stream.runForEach((event) => {
          if (event._tag === "snapshot") return Deferred.succeed(subscribed, undefined);
          if (event._tag === "localUpdated") return Deferred.succeed(published, event.local);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      state.beforeRemoteStatus = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      const earlier = yield* broadcaster.refreshPullRequestStatus("/repo").pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      state.currentLocalStatus = { ...baseLocalStatus, hasWorkingTreeChanges: true };
      const completed = yield* Deferred.make<void>();
      const refresh = yield* broadcaster
        .refreshStatus("/repo")
        .pipe(Effect.ensuring(Deferred.succeed(completed, undefined)), Effect.forkScoped);

      assert.deepStrictEqual(yield* Deferred.await(published), state.currentLocalStatus);
      assert.isFalse(yield* Deferred.isDone(completed));
      assert.isFalse(yield* Deferred.isDone(release));
      state.currentRemoteStatus = remoteStatusWithPr;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(earlier);
      const status = yield* Fiber.join(refresh);
      assert.isTrue(status.hasWorkingTreeChanges);
      assert.deepStrictEqual(status.pr, remoteStatusWithPr.pr);
    }).pipe(Effect.provide(layerTestFor(state)), Effect.scoped);
  });

  it.effect("publishes local changes before a remote error and propagates that error", () => {
    const remoteError = new GitManagerError({
      operation: "VcsStatusBroadcaster.remoteStatus",
      cwd: "/repo",
      detail: "The controlled remote lookup failed.",
    });
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: remoteStatusWithPr,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };

    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      const subscribed = yield* Deferred.make<void>();
      const published = yield* Deferred.make<VcsStatusLocalResult>();
      yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
        Stream.runForEach((event) => {
          if (event._tag === "snapshot") return Deferred.succeed(subscribed, undefined);
          if (event._tag === "localUpdated") return Deferred.succeed(published, event.local);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* Deferred.await(subscribed);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const completed = yield* Deferred.make<void>();
      state.beforeRemoteStatus = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      state.currentLocalStatus = { ...baseLocalStatus, hasWorkingTreeChanges: true };
      state.remoteStatusError = remoteError;
      const refresh = yield* broadcaster
        .refreshStatus("/repo")
        .pipe(
          Effect.result,
          Effect.ensuring(Deferred.succeed(completed, undefined)),
          Effect.forkScoped,
        );
      yield* Deferred.await(started);
      assert.isFalse(yield* Deferred.isDone(completed));
      const pending = Option.getOrThrow(
        yield* Stream.runHead(broadcaster.streamStatus({ cwd: "/repo", includeRemote: false })),
      );
      assert.equal(pending._tag, "snapshot");
      if (pending._tag === "snapshot") assert.isTrue(pending.local.hasWorkingTreeChanges);
      yield* Deferred.succeed(release, undefined);
      const result = yield* Fiber.join(refresh);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") assert.strictEqual(result.failure, remoteError);
      const cached = yield* broadcaster.getStatus({ cwd: "/repo" });
      assert.isTrue(cached.hasWorkingTreeChanges);
      assert.deepStrictEqual(cached.pr, remoteStatusWithPr.pr);
      assert.deepStrictEqual(yield* Deferred.await(published), state.currentLocalStatus);
    }).pipe(Effect.provide(layerTestFor(state)), Effect.scoped);
  });

  it.effect.each(["getStatus", "refreshStatus", "autoPull", "autoPullFailure"] as const)(
    "%s keeps response parts consistent when local state changes after the remote cache write",
    (operation) => {
      const state: Parameters<typeof layerTestFor>[0] = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: { ...remoteStatusWithPr, aheadCount: 3, behindCount: 5 },
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
        fileSystem: FileSystem.makeNoop({ realPath: (cwd) => Effect.succeed(cwd) }),
      };
      const autoPull = operation === "autoPull" || operation === "autoPullFailure";
      if (autoPull) {
        state.currentLocalStatus = { ...baseLocalStatus, isDefaultRef: true };
        state.currentRemoteStatus = { ...remoteStatusWithPr, aheadCount: 0, behindCount: 5 };
        state.pullCurrentBranch = () =>
          operation === "autoPullFailure"
            ? Effect.fail(
                new GitCommandError({
                  operation: "test.pull",
                  command: "pull",
                  cwd: "/repo",
                  detail: "Pull failed.",
                }),
              )
            : Effect.succeed({
                status: "pulled",
                refName: "feature/status-broadcast",
                upstreamRef: "origin/main",
              });
      }
      const layerTest = layerTestFor(state).pipe(
        Layer.provide(
          Layer.succeed(VcsStatusBroadcaster.VcsAutoPullPolicy, {
            isEnabled: () => Effect.succeed(autoPull),
          }),
        ),
      );
      return Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        let switched = false;
        let remoteWritten = false;
        const writeCompleted = yield* Deferred.make<void>();
        const localRefresh = yield* Effect.gen(function* () {
          yield* Deferred.await(writeCompleted);
          state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/next-status" };
          yield* broadcaster.refreshLocalStatus("/repo");
          switched = true;
        }).pipe(Effect.forkScoped);
        const scheduler = new Scheduler.MixedScheduler();
        const shouldYield = scheduler.shouldYield.bind(scheduler);
        scheduler.shouldYield = (fiber) => (remoteWritten && !switched) || shouldYield(fiber);
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (time, exit) => {
              end(time, exit);
              if (
                options.name !== "VcsStatusBroadcaster.updateCachedRemoteStatus" ||
                remoteWritten
              ) {
                return;
              }
              // Yield this reader after its write until the local refresh finishes.
              remoteWritten = true;
              Deferred.doneUnsafe(writeCompleted, Effect.void);
            };
            return span;
          },
        });
        const status = yield* (
          operation === "getStatus"
            ? broadcaster.getStatus({ cwd: "/repo" })
            : broadcaster.refreshStatus("/repo")
        ).pipe(Effect.withTracer(tracer), Effect.provideService(Scheduler.Scheduler, scheduler));
        yield* Fiber.join(localRefresh);
        assert.isTrue(switched);
        assert.equal(status.refName, "feature/next-status");
        assert.isNull(status.pr);
        assert.equal(status.aheadCount, 0);
        assert.equal(status.behindCount, 0);
      }).pipe(Effect.provide(layerTest), Effect.scoped);
    },
  );

  it.effect(
    "keeps an in-flight lookup on the branch it read and recovers on the next refresh",
    () => {
      const state: Parameters<typeof layerTestFor>[0] = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: {
          ...remoteStatusWithPr,
          aheadCount: 3,
          behindCount: 5,
          branch: baseLocalStatus.refName,
        },
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
      };

      return Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        state.beforeRemoteStatus = Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        const lookup = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Deferred.await(started);
        state.currentLocalStatus = { ...baseLocalStatus, refName: "feature/next-status" };
        yield* Deferred.succeed(release, undefined);
        const kept = yield* Fiber.join(lookup);
        // The remote read saw the old branch before the switch, so its part stays with that
        // branch; it is never paired with the branch that replaced it.
        assert.equal(kept.refName, baseLocalStatus.refName);
        assert.deepStrictEqual(kept.pr, remoteStatusWithPr.pr);
        assert.equal(kept.aheadCount, 3);
        assert.equal(kept.behindCount, 5);

        state.beforeRemoteStatus = Effect.void;
        state.currentRemoteStatus = {
          ...baseRemoteStatus,
          aheadCount: 2,
          branch: state.currentLocalStatus.refName,
          pr: { ...remoteStatusWithPr.pr!, number: 2979, headRef: "feature/next-status" },
        };
        state.backgroundWorkEnabled = false;
        const recovered = yield* broadcaster.refreshPullRequestStatus("/repo");
        assert.deepStrictEqual(recovered, state.currentRemoteStatus);
        const cached = yield* broadcaster.getStatus({ cwd: "/repo" });
        assert.equal(cached.refName, state.currentLocalStatus.refName);
        assert.deepStrictEqual(cached.pr, state.currentRemoteStatus.pr);
        assert.equal(cached.aheadCount, 2);
        assert.equal(state.remoteStatusCalls, 2);
      }).pipe(Effect.provide(layerTestFor(state)), Effect.scoped);
    },
  );

  it.effect("releases remote demand while passive observers remain", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    let remoteInterruptedDeferred: Deferred.Deferred<void, never> | null = null;
    let remoteStartedDeferred: Deferred.Deferred<void, never> | null = null;
    const layerTest = VcsStatusBroadcaster.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(layerBackgroundPolicy(() => true)),
      Layer.provide(
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          localStatus: () =>
            Effect.sync(() => {
              state.localStatusCalls += 1;
              return state.currentLocalStatus;
            }),
          currentBranch: () => Effect.succeed(state.currentLocalStatus.refName),
          remoteStatus: () =>
            Effect.sync(() => {
              state.remoteStatusCalls += 1;
            }).pipe(
              Effect.andThen(
                remoteStartedDeferred
                  ? Deferred.succeed(remoteStartedDeferred, undefined).pipe(Effect.ignore)
                  : Effect.void,
              ),
              Effect.andThen(Effect.never as Effect.Effect<VcsStatusRemoteResult | null, never>),
              Effect.onInterrupt(() =>
                remoteInterruptedDeferred
                  ? Deferred.succeed(remoteInterruptedDeferred, undefined).pipe(Effect.ignore)
                  : Effect.void,
              ),
            ),
          invalidateLocalStatus: () =>
            Effect.sync(() => {
              state.localInvalidationCalls += 1;
            }),
          invalidateRemoteStatus: () =>
            Effect.sync(() => {
              state.remoteInvalidationCalls += 1;
            }),
        } satisfies Partial<GitWorkflowService.GitWorkflowService["Service"]>),
      ),
    );

    return Effect.gen(function* () {
      const remoteInterrupted = yield* Deferred.make<void>();
      const remoteStarted = yield* Deferred.make<void>();
      remoteInterruptedDeferred = remoteInterrupted;
      remoteStartedDeferred = remoteStarted;

      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const firstSnapshot = yield* Deferred.make<VcsStatusStreamEvent>();
      const secondSnapshot = yield* Deferred.make<VcsStatusStreamEvent>();
      const firstScope = yield* Scope.make();
      const secondScope = yield* Scope.make();
      const passiveSnapshot = yield* Deferred.make<VcsStatusStreamEvent>();
      yield* Stream.runForEach(
        broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }),
        (event) =>
          event._tag === "snapshot"
            ? Deferred.succeed(passiveSnapshot, event).pipe(Effect.ignore)
            : Effect.void,
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(passiveSnapshot);
      assert.equal(state.remoteStatusCalls, 0);
      yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }), (event) =>
        event._tag === "snapshot"
          ? Deferred.succeed(firstSnapshot, event).pipe(Effect.ignore)
          : Effect.void,
      ).pipe(Effect.forkIn(firstScope));
      yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }), (event) =>
        event._tag === "snapshot"
          ? Deferred.succeed(secondSnapshot, event).pipe(Effect.ignore)
          : Effect.void,
      ).pipe(Effect.forkIn(secondScope));

      yield* Deferred.await(firstSnapshot);
      yield* Deferred.await(secondSnapshot);
      yield* Deferred.await(remoteStarted);

      assert.equal(state.remoteStatusCalls, 1);

      yield* Scope.close(firstScope, Exit.void);
      assert.isTrue(Option.isNone(yield* Deferred.poll(remoteInterrupted)));

      yield* Scope.close(secondScope, Exit.void).pipe(Effect.forkScoped);
      yield* Deferred.await(remoteInterrupted);
      assert.isTrue(Option.isSome(yield* Deferred.poll(remoteInterrupted)));
    }).pipe(Effect.provide(layerTest));
  });

  it.effect("a subscriber that stops reading does not keep every change it missed", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: null,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      fileSystem: FileSystem.makeNoop({ realPath: (cwd) => Effect.succeed(cwd) }),
    };
    const statusWithInsertions = (insertions: number): VcsStatusLocalResult => ({
      ...baseLocalStatus,
      hasWorkingTreeChanges: true,
      workingTree: { files: [], insertions, deletions: 0 },
    });
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const snapshotSeen = yield* Deferred.make<void>();
      const resumeReading = yield* Deferred.make<void>();
      const updates = yield* Queue.unbounded<VcsStatusStreamEvent>();
      yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
        Stream.runForEach((event) =>
          event._tag === "snapshot"
            ? Deferred.succeed(snapshotSeen, undefined).pipe(
                Effect.andThen(Deferred.await(resumeReading)),
              )
            : Queue.offer(updates, event),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(snapshotSeen);

      // Like a client that stopped acknowledging chunks while its repository kept changing.
      const missed = 200;
      for (let insertions = 1; insertions <= missed; insertions++) {
        state.currentLocalStatus = statusWithInsertions(insertions);
        yield* broadcaster.refreshLocalStatus("/repo");
      }
      const latest = missed + 1;
      state.currentLocalStatus = statusWithInsertions(latest);
      yield* broadcaster.refreshLocalStatus("/repo");
      yield* Deferred.succeed(resumeReading, undefined);

      let delivered = 0;
      while (true) {
        const update = yield* Queue.take(updates);
        delivered += 1;
        if (update._tag === "localUpdated" && update.local.workingTree.insertions === latest) {
          break;
        }
      }
      // The reader only needs the newest status; holding every missed change grows without bound.
      assert.isAtMost(delivered, 2);
    }).pipe(Effect.provide(layerTestFor(state)));
  });

  it.effect("a subscriber blocked on its snapshot does not keep the changes it missed", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: null,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      fileSystem: FileSystem.makeNoop({ realPath: (cwd) => Effect.succeed(cwd) }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const snapshotSeen = yield* Deferred.make<void>();
      yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
        Stream.runForEach(() =>
          Deferred.succeed(snapshotSeen, undefined).pipe(Effect.andThen(Effect.never)),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(snapshotSeen);

      const published: Array<WeakRef<VcsStatusLocalResult["workingTree"]>> = [];
      for (let insertions = 1; insertions <= 200; insertions++) {
        const workingTree = { files: [], insertions, deletions: 0 };
        published.push(new WeakRef(workingTree));
        state.currentLocalStatus = { ...baseLocalStatus, hasWorkingTreeChanges: true, workingTree };
        yield* broadcaster.refreshLocalStatus("/repo");
      }
      yield* eventLoopTurn;
      collectGarbage();

      const retained = published.filter((ref) => ref.deref() !== undefined).length;
      // At most the recent changes kept for a reader that keeps up, plus the cached status.
      assert.isAtMost(retained, 20);
    }).pipe(Effect.provide(layerTestFor(state)));
  });

  it.effect(
    "a stalled subscriber with an upstream receives the exact catch-up sequence on resume",
    () => {
      const state: Parameters<typeof layerTestFor>[0] = {
        currentLocalStatus: baseLocalStatus,
        currentRemoteStatus: baseRemoteStatus,
        localStatusCalls: 0,
        remoteStatusCalls: 0,
        localInvalidationCalls: 0,
        remoteInvalidationCalls: 0,
        fileSystem: FileSystem.makeNoop({ realPath: (cwd) => Effect.succeed(cwd) }),
      };
      const statusWithInsertions = (insertions: number): VcsStatusLocalResult => ({
        ...baseLocalStatus,
        hasWorkingTreeChanges: true,
        workingTree: { files: [], insertions, deletions: 0 },
      });
      const latestLocal = statusWithInsertions(61);
      const latestRemote: VcsStatusRemoteResult = {
        ...remoteStatusWithPr,
        aheadCount: 7,
        behindCount: 2,
      };
      return Effect.gen(function* () {
        const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        yield* broadcaster.getStatus({ cwd: "/repo" });
        const snapshotSeen = yield* Deferred.make<void>();
        const resumeReading = yield* Deferred.make<void>();
        const latestRemoteSeen = yield* Deferred.make<void>();
        const collected: Array<VcsStatusStreamEvent> = [];
        yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
          Stream.runForEach((event) =>
            event._tag === "snapshot"
              ? Deferred.succeed(snapshotSeen, undefined).pipe(
                  Effect.andThen(Deferred.await(resumeReading)),
                )
              : Effect.sync(() => {
                  collected.push(event);
                  return (
                    event._tag === "remoteUpdated" &&
                    JSON.stringify(event.remote) === JSON.stringify(latestRemote)
                  );
                }).pipe(
                  Effect.flatMap((isLatestRemote) =>
                    isLatestRemote ? Deferred.succeed(latestRemoteSeen, undefined) : Effect.void,
                  ),
                ),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(snapshotSeen);

        for (let insertions = 1; insertions <= 30; insertions++) {
          state.currentLocalStatus = statusWithInsertions(insertions);
          yield* broadcaster.refreshLocalStatus("/repo");
        }
        state.currentRemoteStatus = { ...baseRemoteStatus, aheadCount: 3 };
        yield* broadcaster.refreshStatus("/repo");
        for (let insertions = 31; insertions <= 60; insertions++) {
          state.currentLocalStatus = statusWithInsertions(insertions);
          yield* broadcaster.refreshLocalStatus("/repo");
        }
        state.currentLocalStatus = latestLocal;
        state.currentRemoteStatus = latestRemote;
        yield* broadcaster.refreshStatus("/repo");
        yield* Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, { discard: true });
        yield* Deferred.succeed(resumeReading, undefined);
        yield* Deferred.await(latestRemoteSeen);

        assert.deepStrictEqual(collected, [
          { _tag: "remoteUpdated", remote: null },
          { _tag: "localUpdated", local: latestLocal },
          { _tag: "remoteUpdated", remote: latestRemote },
        ]);
        let foldedLocal: VcsStatusLocalResult = baseLocalStatus;
        let foldedRemote: VcsStatusRemoteResult | null = baseRemoteStatus;
        for (const event of collected) {
          if (event._tag === "localUpdated") foldedLocal = event.local;
          if (event._tag === "remoteUpdated") foldedRemote = event.remote;
        }
        assert.deepStrictEqual(foldedLocal, latestLocal);
        assert.deepStrictEqual(foldedRemote, latestRemote);
      }).pipe(Effect.provide(layerTestFor(state)));
    },
  );

  it.effect("changes for another repository during a stall do not enter the catch-up", () => {
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      fileSystem: FileSystem.makeNoop({ realPath: (cwd) => Effect.succeed(cwd) }),
    };
    const repoStatusWithInsertions = (insertions: number): VcsStatusLocalResult => ({
      ...baseLocalStatus,
      hasWorkingTreeChanges: true,
      workingTree: { files: [], insertions, deletions: 0 },
    });
    const otherStatusWithInsertions = (insertions: number): VcsStatusLocalResult => ({
      ...baseLocalStatus,
      refName: "other-branch",
      hasWorkingTreeChanges: true,
      workingTree: { files: [], insertions: 9000 + insertions, deletions: 0 },
    });
    const latestLocal = repoStatusWithInsertions(21);
    const latestRemote: VcsStatusRemoteResult = {
      ...remoteStatusWithPr,
      aheadCount: 7,
      behindCount: 2,
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      yield* broadcaster.getStatus({ cwd: "/repo" });
      const snapshotSeen = yield* Deferred.make<void>();
      const resumeReading = yield* Deferred.make<void>();
      const latestRemoteSeen = yield* Deferred.make<void>();
      const collected: Array<VcsStatusStreamEvent> = [];
      yield* broadcaster.streamStatus({ cwd: "/repo", includeRemote: false }).pipe(
        Stream.runForEach((event) =>
          event._tag === "snapshot"
            ? Deferred.succeed(snapshotSeen, undefined).pipe(
                Effect.andThen(Deferred.await(resumeReading)),
              )
            : Effect.sync(() => {
                collected.push(event);
                return (
                  event._tag === "remoteUpdated" &&
                  JSON.stringify(event.remote) === JSON.stringify(latestRemote)
                );
              }).pipe(
                Effect.flatMap((isLatestRemote) =>
                  isLatestRemote ? Deferred.succeed(latestRemoteSeen, undefined) : Effect.void,
                ),
              ),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(snapshotSeen);

      for (let insertions = 1; insertions <= 20; insertions++) {
        state.currentLocalStatus = repoStatusWithInsertions(insertions);
        yield* broadcaster.refreshLocalStatus("/repo");
        state.currentLocalStatus = otherStatusWithInsertions(insertions);
        yield* broadcaster.refreshLocalStatus("/other-repo");
      }
      state.currentLocalStatus = latestLocal;
      state.currentRemoteStatus = latestRemote;
      yield* broadcaster.refreshStatus("/repo");
      for (let insertions = 21; insertions <= 40; insertions++) {
        state.currentLocalStatus = otherStatusWithInsertions(insertions);
        yield* broadcaster.refreshLocalStatus("/other-repo");
      }
      yield* Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, { discard: true });
      yield* Deferred.succeed(resumeReading, undefined);
      yield* Deferred.await(latestRemoteSeen);

      assert.deepStrictEqual(collected, [
        { _tag: "remoteUpdated", remote: null },
        { _tag: "localUpdated", local: latestLocal },
        { _tag: "remoteUpdated", remote: latestRemote },
      ]);
      for (const event of collected) {
        if (event._tag !== "localUpdated") continue;
        assert.equal(event.local.refName, baseLocalStatus.refName);
        assert.isBelow(event.local.workingTree.insertions, 9000);
      }
    }).pipe(Effect.provide(layerTestFor(state)));
  });

  it.effect("caps concurrent remote pollers and names the repository that fell back", () => {
    const state = {
      currentLocalStatus: baseLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
    };
    const layerTest = layerTestFor(state).pipe(
      Layer.provideMerge(Layer.succeed(VcsStatusBroadcaster.VcsStatusRemotePollerLimit, 2)),
    );
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const subscriptions: Array<Scope.Closeable> = [];
      const events: Array<VcsStatusStreamEvent> = [];
      for (const cwd of ["/repo-1", "/repo-2", "/repo-3"]) {
        const scope = yield* Scope.make();
        const snapshot = yield* Deferred.make<VcsStatusStreamEvent>();
        yield* Stream.runForEach(broadcaster.streamStatus({ cwd }), (event) =>
          event._tag === "snapshot"
            ? Deferred.succeed(snapshot, event).pipe(Effect.ignore)
            : Effect.void,
        ).pipe(Effect.forkIn(scope));
        subscriptions.push(scope);
        events.push(yield* Deferred.await(snapshot));
      }

      const first = events[0]!;
      const third = events[2]!;
      assert.equal(first._tag, "snapshot");
      assert.equal(third._tag, "snapshot");
      if (first._tag !== "snapshot" || third._tag !== "snapshot") return;
      assert.isUndefined(first.local.remotePollingLimit);
      assert.deepEqual(third.local.remotePollingLimit, {
        limit: 2,
        count: 3,
        repository: "/repo-3",
      });

      yield* Effect.forEach(subscriptions, (scope) => Scope.close(scope, Exit.void), {
        discard: true,
      });
    }).pipe(Effect.provide(layerTest), Effect.scoped);
  });

  const launchLocalStatus: VcsStatusLocalResult = {
    ...baseLocalStatus,
    isDefaultRef: true,
    refName: "main",
  };
  const launchRemoteStatus = (behindCount: number) => ({
    isRepo: true,
    defaultBranch: "main",
    isDefaultBranch: true,
    branch: "main",
    upstreamRef: "origin/main",
    hasUpstream: true,
    aheadCount: 0,
    behindCount,
    aheadOfDefaultCount: 0,
  });
  const layerLaunchFor = (
    state: Parameters<typeof layerTestFor>[0],
    enabled = true,
  ): Layer.Layer<VcsStatusBroadcaster.VcsStatusBroadcaster> =>
    layerTestFor(state).pipe(
      Layer.provide(
        Layer.succeed(VcsStatusBroadcaster.VcsAutoPullPolicy, {
          isEnabled: () => Effect.succeed(enabled),
        }),
      ),
    );

  it("orders the pull eligibility reasons", () => {
    const local = { isRepo: true, isDefaultRef: true, hasWorkingTreeChanges: false };
    const remote = { hasUpstream: true, aheadCount: 0, behindCount: 2 };
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility(remote, local, false),
      "skipped:disabled",
    );
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility(remote, { ...local, isRepo: false }, true),
      "skipped:not-a-repository",
    );
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility(remote, { ...local, isDefaultRef: false }, true),
      "skipped:not-on-default-branch",
    );
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility({ ...remote, hasUpstream: false }, local, true),
      "skipped:no-upstream",
    );
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility(
        remote,
        { ...local, hasWorkingTreeChanges: true },
        true,
      ),
      "skipped:working-tree-changes",
    );
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility({ ...remote, aheadCount: 1 }, local, true),
      "skipped:local-commits-ahead",
    );
    assert.equal(
      VcsStatusBroadcaster.autoPullEligibility({ ...remote, behindCount: 0 }, local, true),
      "up-to-date",
    );
    assert.isNull(VcsStatusBroadcaster.autoPullEligibility(remote, local, true));
  });

  it.effect("a launch pull fast-forwards an eligible checkout and records pulled", () => {
    const stages: Array<[string, string]> = [];
    let fetchCalls = 0;
    let mergeCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () =>
        Effect.sync(() => {
          fetchCalls += 1;
        }),
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () =>
        Effect.sync(() => {
          mergeCalls += 1;
        }),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const outcome = yield* broadcaster.autoPullForLaunch("/repo", (status, detail) =>
        Effect.sync(() => {
          stages.push([status, detail]);
        }),
      );
      assert.equal(outcome, "pulled");
      assert.equal(fetchCalls, 1);
      assert.equal(mergeCalls, 1);
      assert.deepEqual(stages, [["done", "pulled"]]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("a working-tree edit during the fetch blocks the launch fast-forward", () => {
    const stages: Array<[string, string]> = [];
    let mergeCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () =>
        Effect.sync(() => {
          // The fetch can take up to the bound; an edit made meanwhile must still block.
          state.currentLocalStatus = { ...launchLocalStatus, hasWorkingTreeChanges: true };
        }),
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () =>
        Effect.sync(() => {
          mergeCalls += 1;
        }),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const outcome = yield* broadcaster.autoPullForLaunch("/repo", (status, detail) =>
        Effect.sync(() => {
          stages.push([status, detail]);
        }),
      );
      assert.equal(outcome, "skipped:working-tree-changes");
      assert.equal(mergeCalls, 0);
      assert.deepEqual(stages, [["warning", "skipped:working-tree-changes"]]);
      // Read once for the early checks and once, invalidated, after the fetch.
      assert.equal(state.localStatusCalls, 2);
      assert.equal(state.localInvalidationCalls, 2);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("two launches in one checkout pull once under the lock", () => {
    let behindCount = 2;
    let mergeCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () => Effect.void,
      statusDetailsRemote: () =>
        Effect.suspend(() => Effect.succeed(launchRemoteStatus(behindCount))),
      fastForwardToUpstream: () =>
        Effect.sync(() => {
          mergeCalls += 1;
          behindCount = 0;
        }),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const outcomes = yield* Effect.all(
        [broadcaster.autoPullForLaunch("/repo"), broadcaster.autoPullForLaunch("/repo")],
        { concurrency: "unbounded" },
      );
      // The second launch read the status after the first merge, under the same lock.
      assert.equal(mergeCalls, 1);
      assert.deepEqual(outcomes.toSorted(), ["pulled", "up-to-date"]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("a launch pull records up-to-date without merging", () => {
    const stages: Array<[string, string]> = [];
    let mergeCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () => Effect.void,
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(0)),
      fastForwardToUpstream: () =>
        Effect.sync(() => {
          mergeCalls += 1;
        }),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const outcome = yield* broadcaster.autoPullForLaunch("/repo", (status, detail) =>
        Effect.sync(() => {
          stages.push([status, detail]);
        }),
      );
      assert.equal(outcome, "up-to-date");
      assert.equal(mergeCalls, 0);
      assert.deepEqual(stages, [["done", "up-to-date"]]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("an unreachable remote records failed and starts no merge", () => {
    const stages: Array<[string, string]> = [];
    let mergeCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () =>
        Effect.fail(
          new GitCommandError({
            operation: "GitVcsDriver.fetchRemote",
            command: "git",
            cwd: "/repo",
            detail: "Could not resolve host.",
            exitCode: 128,
            reason: "remote_unreachable",
          }),
        ),
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () =>
        Effect.sync(() => {
          mergeCalls += 1;
        }),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const outcome = yield* broadcaster.autoPullForLaunch("/repo", (status, detail) =>
        Effect.sync(() => {
          stages.push([status, detail]);
        }),
      );
      assert.equal(outcome, "failed");
      assert.equal(mergeCalls, 0);
      assert.deepEqual(stages, [["warning", "failed"]]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect.each([
    {
      name: "no upstream",
      upstream: null,
      local: launchLocalStatus,
      expected: "skipped:no-upstream",
      fetches: false,
    },
    {
      name: "a non-default branch",
      upstream: { branchName: "feature", remoteName: "origin", upstreamRef: "origin/feature" },
      local: { ...launchLocalStatus, isDefaultRef: false, refName: "feature" },
      expected: "skipped:not-on-default-branch",
      fetches: false,
    },
    {
      name: "a dirty checkout",
      upstream: { branchName: "main", remoteName: "origin", upstreamRef: "origin/main" },
      local: { ...launchLocalStatus, hasWorkingTreeChanges: true },
      expected: "skipped:working-tree-changes",
      fetches: true,
    },
  ])("a launch pull skips $name", ({ upstream, local, expected, fetches }) => {
    let fetchCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: local,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () => Effect.succeed(upstream),
      fetchRemote: () =>
        Effect.sync(() => {
          fetchCalls += 1;
        }),
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () => Effect.void,
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const outcome = yield* broadcaster.autoPullForLaunch("/repo");
      assert.equal(outcome, expected);
      assert.equal(fetchCalls, fetches ? 1 : 0);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("a fetch that never resolves records timed-out at the bound", () => {
    const stages: Array<[string, string]> = [];
    const fetchStarted = Deferred.makeUnsafe<void>();
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () =>
        Deferred.succeed(fetchStarted, undefined).pipe(Effect.andThen(Effect.never)),
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () => Effect.void,
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const fiber = yield* broadcaster
        .autoPullForLaunch("/repo", (status, detail) =>
          Effect.sync(() => {
            stages.push([status, detail]);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(fetchStarted);
      yield* TestClock.adjust("10 seconds");
      const outcome = yield* Fiber.join(fiber);
      assert.equal(outcome, "timed-out");
      assert.deepEqual(stages, [["warning", "timed-out"]]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("a merge that outlasts the bound still records pulled", () => {
    const stages: Array<[string, string]> = [];
    const mergeStarted = Deferred.makeUnsafe<void>();
    let mergeCalls = 0;
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () => Effect.void,
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () =>
        Deferred.succeed(mergeStarted, undefined).pipe(
          Effect.andThen(Effect.sleep("20 seconds")),
          Effect.tap(() =>
            Effect.sync(() => {
              mergeCalls += 1;
            }),
          ),
        ),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const fiber = yield* broadcaster
        .autoPullForLaunch("/repo", (status, detail) =>
          Effect.sync(() => {
            stages.push([status, detail]);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(mergeStarted);
      // The bound expires first; the merge is uninterruptible and finishes later.
      yield* TestClock.adjust("10 seconds");
      yield* TestClock.adjust("20 seconds");
      const outcome = yield* Fiber.join(fiber);
      assert.equal(outcome, "pulled");
      assert.equal(mergeCalls, 1);
      assert.deepEqual(stages, [["done", "pulled"]]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });

  it.effect("an interrupt during the merge lets it finish and keeps pulled", () => {
    const stages: Array<[string, string]> = [];
    const mergeStarted = Deferred.makeUnsafe<void>();
    const state: Parameters<typeof layerTestFor>[0] = {
      currentLocalStatus: launchLocalStatus,
      currentRemoteStatus: baseRemoteStatus,
      localStatusCalls: 0,
      remoteStatusCalls: 0,
      localInvalidationCalls: 0,
      remoteInvalidationCalls: 0,
      currentUpstream: () =>
        Effect.succeed({ branchName: "main", remoteName: "origin", upstreamRef: "origin/main" }),
      fetchRemote: () => Effect.void,
      statusDetailsRemote: () => Effect.succeed(launchRemoteStatus(2)),
      fastForwardToUpstream: () =>
        Deferred.succeed(mergeStarted, undefined).pipe(Effect.andThen(Effect.sleep("20 seconds"))),
      resolveCommit: () => Effect.succeed({ commitSha: "0123456789abcdef" }),
    };
    return Effect.gen(function* () {
      const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const fiber = yield* broadcaster
        .autoPullForLaunch("/repo", (status, detail) =>
          Effect.sync(() => {
            stages.push([status, detail]);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(mergeStarted);
      const interrupting = yield* Fiber.interrupt(fiber).pipe(Effect.forkScoped);
      // The interrupt is deferred by the uninterruptible merge; the clock lets it finish.
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(interrupting);
      const exit = yield* Fiber.await(fiber);
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
      assert.deepEqual(stages, [["done", "pulled"]]);
    }).pipe(Effect.provide(layerLaunchFor(state)), Effect.scoped);
  });
});
