import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import type {
  GitManagerServiceError,
  VcsStatusInput,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  VcsStatusResult,
  VcsStatusStreamEvent,
  VcsStatusSubscriptionInput,
} from "@houston-app/contracts";
import { DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL } from "@houston-app/contracts";
import { resolveServerBackgroundActivitySettings } from "@houston-app/shared/backgroundActivitySettings";
import { mergeGitStatusParts } from "@houston-app/shared/git";
import * as KeyedLock from "@houston-app/shared/KeyedLock";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";

const VCS_STATUS_REFRESH_FAILURE_BASE_DELAY = Duration.seconds(30);
const VCS_STATUS_REFRESH_FAILURE_MAX_DELAY = Duration.minutes(15);
// Pane reveals and post-action refreshes arrive back to back; a refresh that finished within this
// window already reflects every request in the burst.
const VCS_STATUS_REFRESH_REUSE_WINDOW = Duration.millis(500);
// Eight fetch loops at the 30s interval keep a project's repositories refreshed without opening a
// remote read more often than once per four seconds on average.
const VCS_STATUS_MAX_REMOTE_POLLERS = 8;
const MAX_FAILURE_DIAGNOSTIC_VALUES = 8;
const MAX_FAILURE_DIAGNOSTIC_VALUE_LENGTH = 128;

function boundedDiagnosticValue(value: string): string {
  return value.slice(0, MAX_FAILURE_DIAGNOSTIC_VALUE_LENGTH);
}

function diagnosticValueTag(value: unknown): string {
  try {
    if (
      typeof value === "object" &&
      value !== null &&
      "_tag" in value &&
      typeof value._tag === "string"
    ) {
      return boundedDiagnosticValue(value._tag);
    }
    if (value instanceof Error) {
      return boundedDiagnosticValue(value.name);
    }
    return typeof value;
  } catch {
    return "Uninspectable";
  }
}

function diagnosticFailureOperation(value: unknown): string | undefined {
  try {
    if (
      typeof value === "object" &&
      value !== null &&
      "operation" in value &&
      typeof value.operation === "string"
    ) {
      return boundedDiagnosticValue(value.operation);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function addUniqueDiagnosticValue(values: Array<string>, value: string | undefined): void {
  if (
    value !== undefined &&
    values.length < MAX_FAILURE_DIAGNOSTIC_VALUES &&
    !values.includes(value)
  ) {
    values.push(value);
  }
}

function remoteRefreshFailureDiagnostics(cause: Cause.Cause<unknown>) {
  const failureTags: Array<string> = [];
  const failureOperations: Array<string> = [];
  const defectTags: Array<string> = [];
  let failureCount = 0;
  let defectCount = 0;
  let interruptionCount = 0;

  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) {
      failureCount += 1;
      addUniqueDiagnosticValue(failureTags, diagnosticValueTag(reason.error));
      addUniqueDiagnosticValue(failureOperations, diagnosticFailureOperation(reason.error));
      continue;
    }
    if (Cause.isDieReason(reason)) {
      defectCount += 1;
      addUniqueDiagnosticValue(defectTags, diagnosticValueTag(reason.defect));
      continue;
    }
    interruptionCount += 1;
  }

  return {
    reasonCount: cause.reasons.length,
    failureCount,
    failureTags,
    failureOperations,
    defectCount,
    defectTags,
    interruptionCount,
  };
}

interface VcsStatusChange {
  readonly cwd: string;
  readonly event: VcsStatusStreamEvent;
}

const MAX_PENDING_CHANGES = 16;

interface LatestVcsStatus {
  readonly local: VcsStatusLocalResult;
  readonly remote: VcsStatusRemoteResult | null;
}

interface PendingStatusChanges {
  readonly recent: ReadonlyArray<{
    readonly sequence: number;
    readonly event: VcsStatusStreamEvent;
  }>;
  readonly droppedThroughSequence: number;
  readonly latest: LatestVcsStatus;
  readonly nextSequence: number;
}

// The subscription is drained into a one-slot buffer from the stream's first pull, before the
// reader takes the snapshot, so a connection that stops reading keeps a bounded backlog. A
// reader that keeps up gets every change; one more than MAX_PENDING_CHANGES behind gets the
// latest state instead.
const withBoundedStatusBacklog = (
  changes: Stream.Stream<VcsStatusStreamEvent>,
  first: VcsStatusStreamEvent,
  initial: LatestVcsStatus,
): Stream.Stream<VcsStatusStreamEvent> =>
  changes.pipe(
    Stream.scan(
      (): PendingStatusChanges => ({
        recent: [],
        droppedThroughSequence: 0,
        latest: initial,
        nextSequence: 1,
      }),
      (pending, event): PendingStatusChanges => {
        const recent: Array<{ readonly sequence: number; readonly event: VcsStatusStreamEvent }> = [
          ...pending.recent,
          { sequence: pending.nextSequence, event },
        ];
        const dropped = recent.length > MAX_PENDING_CHANGES ? recent.shift() : undefined;
        return {
          recent,
          droppedThroughSequence: dropped?.sequence ?? pending.droppedThroughSequence,
          latest:
            event._tag === "localUpdated"
              ? { ...pending.latest, local: event.local }
              : event._tag === "remoteUpdated"
                ? { ...pending.latest, remote: event.remote }
                : pending.latest,
          nextSequence: pending.nextSequence + 1,
        };
      },
    ),
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.mapAccum(
      (): number | null => null,
      (previousSequence, pending) => {
        const sentSequence = previousSequence ?? 0;
        // Cleared first, as a checkout publishes, so no state pairs one branch's local status
        // with another branch's remote.
        const catchUp: ReadonlyArray<VcsStatusStreamEvent> = [
          { _tag: "remoteUpdated", remote: null },
          { _tag: "localUpdated", local: pending.latest.local },
          ...(pending.latest.remote
            ? [{ _tag: "remoteUpdated" as const, remote: pending.latest.remote }]
            : []),
        ];
        const unsent =
          pending.droppedThroughSequence > sentSequence
            ? catchUp
            : pending.recent
                .filter((item) => item.sequence > sentSequence)
                .map((item) => item.event);
        return [
          Math.max(sentSequence, pending.recent.at(-1)?.sequence ?? sentSequence),
          previousSequence === null ? [first, ...unsent] : unsent,
        ] as const;
      },
    ),
  );

interface CachedValue<T> {
  readonly fingerprint: string;
  readonly value: T;
}

interface CachedRemoteStatus extends CachedValue<VcsStatusRemoteResult | null> {
  readonly branch: string | null;
}

interface CachedVcsStatus {
  readonly local: CachedValue<VcsStatusLocalResult> | null;
  readonly remote: CachedRemoteStatus | null;
}

interface ActiveRemotePoller {
  readonly fiber: Fiber.Fiber<void, never>;
  readonly subscriberCount: number;
  readonly demandCwds: Ref.Ref<ReadonlyMap<string, number>>;
}

type RemoteStatusValue = VcsStatusRemoteResult & {
  readonly branch?: string | null;
  readonly refsChanged?: boolean;
};

interface RemoteStatusRead {
  readonly remote: CachedRemoteStatus | null;
  readonly refsChanged: boolean;
  readonly localRefreshed: boolean;
}

function stripRemoteReadMetadata(value: RemoteStatusValue): VcsStatusRemoteResult {
  if (value.refsChanged === undefined) return value;
  const { refsChanged: _refsChanged, ...rest } = value;
  return rest;
}

export class VcsAutomaticFetchInterval extends Context.Reference<Effect.Effect<Duration.Duration>>(
  "houston/vcs/VcsAutomaticFetchInterval",
  { defaultValue: () => Effect.succeed(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL) },
) {}

export const layerAutomaticFetchInterval = Layer.effect(
  VcsAutomaticFetchInterval,
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return serverSettings.getSettings.pipe(
      Effect.map(
        (settings) => resolveServerBackgroundActivitySettings(settings).automaticGitFetchInterval,
      ),
      Effect.orElseSucceed(() => DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL),
    );
  }),
);

export class VcsAutoPullPolicy extends Context.Reference<{
  readonly isEnabled: (cwd: string) => Effect.Effect<boolean, never>;
}>("houston/vcs/VcsAutoPullPolicy", {
  defaultValue: () => ({ isEnabled: () => Effect.succeed(false) }),
}) {}

export const layerAutoPullPolicy = Layer.effect(
  VcsAutoPullPolicy,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return {
      isEnabled: Effect.fn("VcsAutoPullPolicy.isEnabled")(
        function* (cwd: string) {
          const project = yield* projects.findActiveByWorkspaceRoot(cwd);
          if (project._tag === "None") return false;
          const settings = yield* serverSettings.getSettings;
          return resolveProjectSettings(settings, project.value.projectId).settings.defaultAutoPull;
        },
        Effect.orElseSucceed(() => false),
      ),
    };
  }),
);

function remoteRefreshFailureDelay(
  consecutiveFailures: number,
  configuredInterval: Duration.Duration,
) {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const backoffMs =
    Duration.toMillis(VCS_STATUS_REFRESH_FAILURE_BASE_DELAY) * Math.pow(2, exponent);
  const cappedBackoff = Duration.min(
    Duration.millis(backoffMs),
    VCS_STATUS_REFRESH_FAILURE_MAX_DELAY,
  );
  return Duration.max(configuredInterval, cappedBackoff);
}

/** The concurrent remote pollers one server runs; past it, a repository reads local status only. */
export class VcsStatusRemotePollerLimit extends Context.Reference<number>(
  "houston/vcs/VcsStatusBroadcaster/VcsStatusRemotePollerLimit",
  { defaultValue: () => VCS_STATUS_MAX_REMOTE_POLLERS },
) {}

export class VcsStatusBroadcaster extends Context.Service<
  VcsStatusBroadcaster,
  {
    readonly streamBranchChanges: Stream.Stream<{
      readonly cwd: string;
      readonly refName: string | null;
    }>;
    readonly getStatus: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    readonly refreshLocalStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
    readonly refreshStatus: (
      cwd: string,
      options?: { readonly localOnly?: boolean; readonly force?: boolean },
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    readonly refreshPullRequestStatus: (
      cwd: string,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
    readonly streamStatus: (
      input: VcsStatusSubscriptionInput,
    ) => Stream.Stream<VcsStatusStreamEvent, GitManagerServiceError>;
  }
>()("@houston-app/cli/vcs/VcsStatusBroadcaster") {}

function fingerprintStatusPart(status: unknown): string {
  return JSON.stringify(status);
}

const normalizeCwd = (cwd: string) =>
  Effect.service(FileSystem.FileSystem).pipe(
    Effect.flatMap((fs) => fs.realPath(cwd)),
    Effect.orElseSucceed(() => cwd),
  );

/** @public */
export const make = Effect.gen(function* () {
  const automaticFetchInterval = yield* VcsAutomaticFetchInterval;
  const autoPullPolicy = yield* VcsAutoPullPolicy;
  const workflow = yield* GitWorkflowService.GitWorkflowService;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const fs = yield* FileSystem.FileSystem;
  const changesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<VcsStatusChange>(),
    (pubsub) => PubSub.shutdown(pubsub),
  );
  const branchChangesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<{ readonly cwd: string; readonly refName: string | null }>(),
    (pubsub) => PubSub.shutdown(pubsub),
  );
  const broadcasterScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );
  const cacheRef = yield* Ref.make(new Map<string, CachedVcsStatus>());
  // One permit per cwd for remote reads that write the cache. Without it a
  // periodic poll that started before an agent creates a PR can finish after the
  // turn-end refresh and overwrite the fresh PR with its stale `pr: null`.
  const remoteWriteLocks = yield* KeyedLock.make<string>();
  const withRemoteWriteLock = <A, E, R>(cwd: string, effect: Effect.Effect<A, E, R>) =>
    remoteWriteLocks.withLock(cwd, effect);
  const refreshStatusLocks = yield* KeyedLock.make<string>();
  const refreshStatusKey = (cwd: string, localOnly: boolean) =>
    `${cwd}\0${localOnly ? "local" : "full"}`;
  const recentRefreshResults = new Map<
    string,
    { readonly completedAt: number; readonly result: VcsStatusResult }
  >();
  const clearRecentRefreshResults = (cwd: string) => {
    recentRefreshResults.delete(refreshStatusKey(cwd, false));
    recentRefreshResults.delete(refreshStatusKey(cwd, true));
  };
  const pollersRef = yield* SynchronizedRef.make(new Map<string, ActiveRemotePoller>());
  const pollerLimit = yield* VcsStatusRemotePollerLimit;
  // Repositories that wanted a remote poller while the limit was reached, with the count at the
  // request, so their status can say which limit dropped them to local reads.
  const cappedPollersRef = yield* Ref.make(
    new Map<string, { readonly limit: number; readonly count: number }>(),
  );

  const withPollingLimit = Effect.fn("VcsStatusBroadcaster.withPollingLimit")(function* (
    cwd: string,
    local: VcsStatusLocalResult,
  ) {
    const capped = yield* Ref.get(cappedPollersRef);
    const entry = capped.get(cwd);
    return entry === undefined
      ? local
      : {
          ...local,
          remotePollingLimit: { limit: entry.limit, count: entry.count, repository: cwd },
        };
  });

  const getCachedStatus = Effect.fn("VcsStatusBroadcaster.getCachedStatus")(function* (
    cwd: string,
  ) {
    return yield* Ref.get(cacheRef).pipe(Effect.map((cache) => cache.get(cwd) ?? null));
  });

  const updateCachedLocalStatus = Effect.fn("VcsStatusBroadcaster.updateCachedLocalStatus")(
    function* (cwd: string, rawLocal: VcsStatusLocalResult, options?: { publish?: boolean }) {
      const local = yield* withPollingLimit(cwd, rawLocal);
      const nextLocal = { fingerprint: fingerprintStatusPart(local), value: local };
      const [localChanged, branchChanged, remoteCleared] = yield* Ref.modify(cacheRef, (cache) => {
        const previous = cache.get(cwd) ?? { local: null, remote: null };
        const remote = previous.remote?.branch === local.refName ? previous.remote : null;
        return [
          [
            previous.local?.fingerprint !== nextLocal.fingerprint,
            previous.local?.value.refName !== local.refName,
            previous.remote !== remote,
          ],
          new Map(cache).set(cwd, { local: nextLocal, remote }),
        ] as const;
      });
      if (branchChanged && local.isRepo) {
        yield* PubSub.publish(branchChangesPubSub, { cwd, refName: local.refName });
      }
      if (options?.publish && remoteCleared) {
        yield* PubSub.publish(changesPubSub, {
          cwd,
          event: { _tag: "remoteUpdated", remote: null },
        });
      }
      if (options?.publish && localChanged) {
        yield* PubSub.publish(changesPubSub, {
          cwd,
          event: { _tag: "localUpdated", local },
        });
      }
      if (localChanged || branchChanged || remoteCleared) clearRecentRefreshResults(cwd);
      return local;
    },
  );

  const updateCachedRemoteStatus = Effect.fn("VcsStatusBroadcaster.updateCachedRemoteStatus")(
    function* (cwd: string, remote: CachedRemoteStatus | null, options?: { publish?: boolean }) {
      const [changed, value] = yield* Ref.modify(cacheRef, (cache) => {
        const previous = cache.get(cwd) ?? { local: null, remote: null };
        const next = remote?.branch === previous.local?.value.refName ? remote : null;
        return [
          [previous.remote?.fingerprint !== next?.fingerprint, next?.value ?? null],
          new Map(cache).set(cwd, { ...previous, remote: next }),
        ] as const;
      });
      if (options?.publish && changed) {
        yield* PubSub.publish(changesPubSub, {
          cwd,
          event: { _tag: "remoteUpdated", remote: value },
        });
      }
      if (changed) clearRecentRefreshResults(cwd);
      return value;
    },
  );

  const loadLocalStatus = Effect.fn("VcsStatusBroadcaster.loadLocalStatus")(function* (
    cwd: string,
  ) {
    const local = yield* workflow.localStatus({ cwd });
    return yield* updateCachedLocalStatus(cwd, local);
  });

  const getOrLoadLocalStatus = Effect.fn("VcsStatusBroadcaster.getOrLoadLocalStatus")(function* (
    cwd: string,
  ) {
    const cached = yield* getCachedStatus(cwd);
    if (cached?.local) {
      const branch = yield* workflow.currentBranch(cwd);
      if (branch === cached.local.value.refName) return cached.local.value;
      return yield* refreshLocalStatusCore(cwd);
    }
    return yield* loadLocalStatus(cwd);
  });

  const getStatusParts = Effect.fn("VcsStatusBroadcaster.getStatusParts")(function* (cwd: string) {
    const cached = yield* getCachedStatus(cwd);
    if (cached?.local) {
      return { local: cached.local.value, remote: cached.remote?.value ?? null };
    }
    return { local: yield* loadLocalStatus(cwd), remote: null };
  });

  const withFileSystem = Effect.provideService(FileSystem.FileSystem, fs);

  const getStatus: VcsStatusBroadcaster["Service"]["getStatus"] = Effect.fn(
    "VcsStatusBroadcaster.getStatus",
  )(function* (input) {
    const cwd = yield* withFileSystem(normalizeCwd(input.cwd));
    yield* getOrLoadLocalStatus(cwd);
    const cached = yield* getCachedStatus(cwd);
    if (cached?.local && cached.remote) {
      return mergeGitStatusParts(cached.local.value, cached.remote.value);
    }
    return yield* withRemoteWriteLock(
      cwd,
      Effect.gen(function* () {
        const latest = yield* getCachedStatus(cwd);
        const refreshUpstream = !Duration.isZero(yield* automaticFetchInterval);
        const remoteRead = latest?.remote
          ? null
          : yield* readRemoteStatus(cwd, { refreshUpstream });
        if (remoteRead !== null && remoteRead.refsChanged && !remoteRead.localRefreshed) {
          yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
        }
        yield* updateCachedRemoteStatus(cwd, latest?.remote ?? remoteRead?.remote ?? null);
        const parts = yield* getStatusParts(cwd);
        return mergeGitStatusParts(parts.local, parts.remote);
      }),
    );
  });

  // A refresh that started after a request saw every change that request could mean, so queued
  // callers share it instead of each running git status again.
  const localRefreshLocks = yield* KeyedLock.make<string>();
  const localRefreshRequests = new Map<string, number>();
  const localRefreshResults = new Map<
    string,
    { readonly startedAt: number; readonly local: VcsStatusLocalResult }
  >();
  const refreshLocalStatusCore = Effect.fn("VcsStatusBroadcaster.refreshLocalStatusCore")(
    function* (cwd: string, options?: { readonly reuseConfigSnapshot?: boolean }) {
      const requestedAt = (localRefreshRequests.get(cwd) ?? 0) + 1;
      localRefreshRequests.set(cwd, requestedAt);
      return yield* localRefreshLocks.withLock(
        cwd,
        Effect.gen(function* () {
          const shared = localRefreshResults.get(cwd);
          if (shared !== undefined && shared.startedAt >= requestedAt) return shared.local;
          const startedAt = localRefreshRequests.get(cwd) ?? requestedAt;
          yield* workflow.invalidateLocalStatus(cwd);
          const local = yield* workflow.localStatus({ cwd }, options);
          localRefreshResults.set(cwd, { startedAt, local });
          return yield* updateCachedLocalStatus(cwd, local, { publish: true });
        }),
      );
    },
  );

  const refreshLocalStatus: VcsStatusBroadcaster["Service"]["refreshLocalStatus"] = Effect.fn(
    "VcsStatusBroadcaster.refreshLocalStatus",
  )(function* (rawCwd) {
    const cwd = yield* withFileSystem(normalizeCwd(rawCwd));
    clearRecentRefreshResults(cwd);
    return yield* refreshLocalStatusCore(cwd);
  });

  const readRemoteStatus = Effect.fn("VcsStatusBroadcaster.readRemoteStatus")(function* (
    cwd: string,
    options?: Parameters<GitWorkflowService.GitWorkflowService["Service"]["remoteStatus"]>[1],
  ): Effect.fn.Return<RemoteStatusRead, GitManagerServiceError> {
    // GitManager's remote TTL cache is keyed by cwd, not the checked-out branch.
    yield* workflow.invalidateRemoteStatus(cwd);
    const value = yield* workflow.remoteStatus({ cwd }, options);
    const result = value as RemoteStatusValue | null;
    const refsChanged = result?.refsChanged === true;
    const remoteValue = result === null ? null : stripRemoteReadMetadata(result);
    // The remote read reports the branch it saw; tests' workflow fakes may omit it.
    const branch =
      result?.branch !== undefined ? result.branch : yield* workflow.currentBranch(cwd);
    // Read after the remote read: a concurrent local refresh may have moved the checkout.
    const cached = yield* getCachedStatus(cwd);
    let localRefreshed = false;
    if (branch !== null && cached?.local != null && cached.local.value.refName !== branch) {
      // The checkout moved outside a turn: publish the new branch's remote part in this tick,
      // not one poll later, once the local read agrees with what the remote read saw. A remote
      // read that already saw the previous branch keeps that branch's own part until the next
      // local refresh; the pair is never mixed, so the display is at most one refresh late.
      const local = yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
      localRefreshed = true;
      if (local.refName !== branch) return { remote: null, refsChanged, localRefreshed };
    }
    return {
      remote:
        branch === null
          ? null
          : { branch, value: remoteValue, fingerprint: fingerprintStatusPart(remoteValue) },
      refsChanged,
      localRefreshed,
    };
  });

  const maybeAutoPull = Effect.fn("VcsStatusBroadcaster.maybeAutoPull")(function* (
    cwd: string,
    remoteRead: CachedRemoteStatus | null,
    policyCwds: ReadonlyArray<string>,
  ) {
    const remote = remoteRead?.value ?? null;
    let pullAttempted = false;
    return yield* Effect.gen(function* () {
      const autoPullEnabled = (yield* Effect.forEach(policyCwds, autoPullPolicy.isEnabled, {
        concurrency: "unbounded",
      })).some(Boolean);
      if (
        remote === null ||
        !remote.hasUpstream ||
        remote.aheadCount > 0 ||
        remote.behindCount <= 0 ||
        !autoPullEnabled
      ) {
        return null;
      }

      yield* workflow.invalidateLocalStatus(cwd);
      const local = yield* workflow.localStatus({ cwd });
      if (
        !local.isRepo ||
        !local.isDefaultRef ||
        local.hasWorkingTreeChanges ||
        local.refName !== remoteRead?.branch
      )
        return null;

      pullAttempted = true;
      yield* workflow.pullCurrentBranch(cwd);
      yield* workflow.invalidateStatus(cwd);
      yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
      const refreshedRemote = yield* readRemoteStatus(cwd, { refreshUpstream: false });
      yield* updateCachedRemoteStatus(cwd, refreshedRemote.remote, { publish: true });
      return yield* getStatusParts(cwd);
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Automatic project pull failed", {
            cwdLength: cwd.length,
            errorTag: error._tag,
          });
          if (!pullAttempted) return null;
          // A pull or its follow-up reads can fail after local state has changed.
          // Let a failed reconciliation reach the caller instead of publishing old status.
          yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
          yield* updateCachedRemoteStatus(cwd, remoteRead, { publish: true });
          return yield* getStatusParts(cwd);
        }),
      ),
    );
  });

  const refreshRemoteStatus = Effect.fn("VcsStatusBroadcaster.refreshRemoteStatus")(function* (
    cwd: string,
    options?: {
      readonly refreshUpstream?: boolean;
      readonly policyCwds?: ReadonlyArray<string>;
    },
  ) {
    return yield* withRemoteWriteLock(
      cwd,
      Effect.gen(function* () {
        const read = yield* readRemoteStatus(cwd, options);
        const pulled =
          options?.refreshUpstream === false
            ? null
            : yield* maybeAutoPull(cwd, read.remote, options?.policyCwds ?? [cwd]);
        if (pulled !== null) return pulled.remote;
        // A fetch that changed refs can move the base used for local Changes totals even when
        // divergence counts stay the same.
        if (read.refsChanged && !read.localRefreshed) {
          yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
        } else if (!read.localRefreshed) {
          const cached = yield* getCachedStatus(cwd);
          if (cached?.local == null) {
            yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
          }
        }
        return yield* updateCachedRemoteStatus(cwd, read.remote, { publish: true });
      }),
    );
  });

  const refreshStatus: VcsStatusBroadcaster["Service"]["refreshStatus"] = Effect.fn(
    "VcsStatusBroadcaster.refreshStatus",
  )(function* (rawCwd, options) {
    const cwd = yield* withFileSystem(normalizeCwd(rawCwd));
    const key = refreshStatusKey(cwd, options?.localOnly === true);
    const reuseWindowMs = Duration.toMillis(VCS_STATUS_REFRESH_REUSE_WINDOW);
    const recentResult = Effect.gen(function* () {
      if (options?.force === true) return null;
      const cached = recentRefreshResults.get(key);
      if (cached === undefined) return null;
      const now = yield* Clock.currentTimeMillis;
      return now - cached.completedAt < reuseWindowMs ? cached.result : null;
    });
    const shared = yield* recentResult;
    if (shared !== null) return shared;
    return yield* refreshStatusLocks.withLock(
      key,
      Effect.gen(function* () {
        const waitingShared = yield* recentResult;
        if (waitingShared !== null) return waitingShared;
        const previous = options?.localOnly ? yield* getCachedStatus(cwd) : null;
        const local = yield* refreshLocalStatusCore(cwd);
        let result: VcsStatusResult;
        if (options?.localOnly) {
          result = yield* withRemoteWriteLock(
            cwd,
            Effect.gen(function* () {
              if (previous?.local?.value.refName !== local.refName || !previous?.remote) {
                yield* workflow.invalidateRemoteStatus(cwd);
                yield* updateCachedRemoteStatus(
                  cwd,
                  { branch: local.refName, fingerprint: fingerprintStatusPart(null), value: null },
                  { publish: true },
                );
              }
              const parts = yield* getStatusParts(cwd);
              return mergeGitStatusParts(parts.local, parts.remote);
            }),
          );
        } else {
          result = yield* withRemoteWriteLock(
            cwd,
            Effect.gen(function* () {
              const refreshUpstream = !Duration.isZero(yield* automaticFetchInterval);
              // Bump the PR lookup epoch after earlier remote writers have finished.
              yield* workflow.invalidateStatus(cwd);
              const read = yield* readRemoteStatus(cwd, { refreshUpstream });
              // Fetch can move the base used for local Changes totals, and a checkout can move
              // while the remote read or its PR lookup runs.
              let branchMovedDuringRead = false;
              if (!read.localRefreshed) {
                const currentBranch = yield* workflow.currentBranch(cwd);
                const currentCached = yield* getCachedStatus(cwd);
                branchMovedDuringRead =
                  currentBranch !== (currentCached?.local?.value.refName ?? local.refName);
              }
              if ((read.refsChanged || branchMovedDuringRead) && !read.localRefreshed) {
                yield* refreshLocalStatusCore(cwd, { reuseConfigSnapshot: true });
              }
              // Without a fetch, the cached behind count cannot justify an automatic pull.
              const pulled = refreshUpstream
                ? yield* maybeAutoPull(cwd, read.remote, [rawCwd])
                : null;
              if (pulled !== null) return mergeGitStatusParts(pulled.local, pulled.remote);
              yield* updateCachedRemoteStatus(cwd, read.remote, { publish: true });
              const parts = yield* getStatusParts(cwd);
              return mergeGitStatusParts(parts.local, parts.remote);
            }),
          );
        }
        recentRefreshResults.set(key, {
          completedAt: yield* Clock.currentTimeMillis,
          result,
        });
        return result;
      }),
    );
  });

  const refreshPullRequestStatus: VcsStatusBroadcaster["Service"]["refreshPullRequestStatus"] =
    Effect.fn("VcsStatusBroadcaster.refreshPullRequestStatus")(function* (rawCwd) {
      const cwd = yield* withFileSystem(normalizeCwd(rawCwd));
      return yield* withRemoteWriteLock(
        cwd,
        Effect.gen(function* () {
          const cached = yield* getCachedStatus(cwd);
          if (!cached?.local || cached.remote?.value === null) return null;
          // Turn completion must update divergence even when background polling is paused.
          const read = yield* readRemoteStatus(cwd, {
            refreshUpstream: false,
            refreshMissingPullRequest: true,
          });
          return yield* updateCachedRemoteStatus(cwd, read.remote, { publish: true });
        }),
      );
    });

  // A subscription owns this loop; keep each poll's spans out of a never-ending parent span.
  const makeRemoteRefreshLoop = Effect.fnUntraced(function* (
    cwd: string,
    demandCwdsRef: Ref.Ref<ReadonlyMap<string, number>>,
    refreshImmediately: boolean,
  ) {
    const consecutiveFailuresRef = yield* Ref.make(0);
    const needsInitialRefreshRef = yield* Ref.make(refreshImmediately);
    const refreshRemoteStatusIfEnabled = Effect.gen(function* () {
      const configuredInterval = yield* automaticFetchInterval;
      const activeInterval = Duration.isZero(configuredInterval)
        ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL
        : configuredInterval;
      const needsInitialRefresh = yield* Ref.get(needsInitialRefreshRef);
      if (Duration.isZero(configuredInterval) && !needsInitialRefresh) {
        return activeInterval;
      }

      const demandCwds = yield* Ref.get(demandCwdsRef);
      const shouldRun =
        needsInitialRefresh ||
        (yield* Effect.forEach(
          [...demandCwds.keys()],
          (demandCwd) =>
            backgroundPolicy.shouldRunScopeWork({
              type: "vcs-status",
              cwd: demandCwd,
            }),
          { concurrency: "unbounded" },
        )).some(Boolean);
      if (!shouldRun) {
        return activeInterval;
      }

      const exit = yield* refreshRemoteStatus(cwd, {
        refreshUpstream: !Duration.isZero(configuredInterval),
        policyCwds: [...demandCwds.keys()],
      }).pipe(Effect.exit);
      if (Exit.isSuccess(exit)) {
        yield* Ref.set(needsInitialRefreshRef, false);
        yield* Ref.set(consecutiveFailuresRef, 0);
        return activeInterval;
      }

      const interruptionReasons = exit.cause.reasons.filter(Cause.isInterruptReason);
      if (interruptionReasons.length > 0) {
        return yield* Effect.failCause(Cause.fromReasons<never>(interruptionReasons));
      }

      const consecutiveFailures = yield* Ref.updateAndGet(
        consecutiveFailuresRef,
        (count) => count + 1,
      );
      const nextDelay = remoteRefreshFailureDelay(consecutiveFailures, activeInterval);
      yield* Effect.logWarning("VCS remote status refresh failed", {
        cwdLength: cwd.length,
        ...remoteRefreshFailureDiagnostics(exit.cause),
        consecutiveFailures,
        nextDelayMs: Duration.toMillis(nextDelay),
      });
      return nextDelay;
    });

    if (!refreshImmediately) {
      const configuredInterval = yield* automaticFetchInterval;
      yield* Effect.sleep(
        Duration.isZero(configuredInterval)
          ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL
          : configuredInterval,
      );
    }

    return yield* refreshRemoteStatusIfEnabled.pipe(
      Effect.repeat(
        Schedule.identity<Duration.Duration>().pipe(
          Schedule.addDelay(({ output: delay }) => Effect.succeed(delay)),
        ),
      ),
      Effect.asVoid,
    );
  });

  const retainRemotePoller = Effect.fn("VcsStatusBroadcaster.retainRemotePoller")(function* (
    cwd: string,
    demandCwd: string,
    refreshImmediately: boolean,
  ) {
    const retained = yield* SynchronizedRef.modifyEffect(pollersRef, (activePollers) => {
      const existing = activePollers.get(cwd);
      if (existing) {
        return Ref.update(existing.demandCwds, (demandCwds) => {
          const next = new Map(demandCwds);
          next.set(demandCwd, (next.get(demandCwd) ?? 0) + 1);
          return next;
        }).pipe(
          Effect.map(() => {
            const nextPollers = new Map(activePollers);
            nextPollers.set(cwd, {
              ...existing,
              subscriberCount: existing.subscriberCount + 1,
            });
            return [true, nextPollers] as const;
          }),
        );
      }

      if (activePollers.size >= pollerLimit) {
        return Effect.succeed([false, activePollers] as const);
      }

      return Ref.make<ReadonlyMap<string, number>>(new Map([[demandCwd, 1]])).pipe(
        Effect.flatMap((demandCwds) =>
          makeRemoteRefreshLoop(cwd, demandCwds, refreshImmediately).pipe(
            Effect.forkIn(broadcasterScope),
            Effect.map((fiber) => {
              const nextPollers = new Map(activePollers);
              nextPollers.set(cwd, {
                fiber,
                subscriberCount: 1,
                demandCwds,
              });
              return [true, nextPollers] as const;
            }),
          ),
        ),
      );
    });
    yield* Ref.update(cappedPollersRef, (capped) => {
      const next = new Map(capped);
      if (retained) next.delete(cwd);
      return next;
    });
    return retained;
  });

  const releaseRemotePoller = Effect.fn("VcsStatusBroadcaster.releaseRemotePoller")(function* (
    cwd: string,
    demandCwd: string,
  ) {
    const pollerToInterrupt = yield* SynchronizedRef.modifyEffect(pollersRef, (activePollers) => {
      const existing = activePollers.get(cwd);
      if (!existing) {
        return Effect.succeed([null, activePollers] as const);
      }

      if (existing.subscriberCount > 1) {
        return Ref.update(existing.demandCwds, (demandCwds) => {
          const nextDemandCwds = new Map(demandCwds);
          const count = nextDemandCwds.get(demandCwd) ?? 0;
          if (count <= 1) {
            nextDemandCwds.delete(demandCwd);
          } else {
            nextDemandCwds.set(demandCwd, count - 1);
          }
          return nextDemandCwds;
        }).pipe(
          Effect.as([
            null,
            new Map(activePollers).set(cwd, {
              ...existing,
              subscriberCount: existing.subscriberCount - 1,
            }),
          ] as const),
        );
      }

      return Effect.succeed([
        existing.fiber,
        new Map([...activePollers].filter(([activeCwd]) => activeCwd !== cwd)),
      ] as const);
    });

    if (pollerToInterrupt) {
      yield* Fiber.interrupt(pollerToInterrupt).pipe(Effect.ignore);
    }
  });

  const streamStatus: VcsStatusBroadcaster["Service"]["streamStatus"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const cwd = yield* withFileSystem(normalizeCwd(input.cwd));
        const subscription = yield* PubSub.subscribe(changesPubSub);
        const initialLocal = yield* getOrLoadLocalStatus(cwd);
        const cachedStatus = yield* getCachedStatus(cwd);
        const initialRemote = cachedStatus?.remote?.value ?? null;
        if (input.includeRemote !== false) {
          const retained = yield* retainRemotePoller(
            cwd,
            input.cwd,
            cachedStatus?.remote === null || cachedStatus?.remote === undefined,
          );
          if (!retained) {
            const count = (yield* SynchronizedRef.get(pollersRef)).size + 1;
            yield* Ref.update(cappedPollersRef, (capped) =>
              new Map(capped).set(cwd, { limit: pollerLimit, count }),
            );
          }
        }
        const release =
          input.includeRemote === false
            ? Effect.void
            : releaseRemotePoller(cwd, input.cwd).pipe(Effect.ignore, Effect.asVoid);

        const initial: LatestVcsStatus = {
          local: yield* withPollingLimit(cwd, initialLocal),
          remote: initialRemote,
        };
        return withBoundedStatusBacklog(
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.cwd === cwd),
            Stream.map((change) => change.event),
          ),
          { _tag: "snapshot", ...initial },
          initial,
        ).pipe(Stream.ensuring(release));
      }),
    );

  return VcsStatusBroadcaster.of({
    streamBranchChanges: Stream.fromPubSub(branchChangesPubSub),
    getStatus,
    refreshLocalStatus,
    refreshStatus,
    refreshPullRequestStatus,
    streamStatus,
  });
});

export const layer = Layer.effect(VcsStatusBroadcaster, make);
