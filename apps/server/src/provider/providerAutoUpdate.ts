import {
  ServerProviderUpdateError,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderAutoUpdateState,
  type ServerProviderUpdateState,
  type ServerSettings,
} from "@houston-app/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { autoUpdateRefusal } from "@houston-app/provider-core/server/maintenanceResolver";
import {
  ProviderUpdateGate,
  type ProviderUpdateGateShape,
} from "../houston/runStart/ProviderUpdateGate.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings_ from "../serverSettings.ts";
import { deriveProviderInstanceConfigMap } from "./ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";

const isServerProviderUpdateError = Schema.is(ServerProviderUpdateError);

// Provider CLIs ship at most a few releases a day, and the latest-version lookup is cached for
// an hour, so a shorter interval would only re-read the same answer. A failed update is retried
// at this pace instead of in a loop.
export const CHECK_INTERVAL = Duration.hours(6);

// Startup probes, model catalogs and the first provider refresh all run in the first minutes;
// an installer started then competes with them for disk and network.
export const FIRST_CHECK_DELAY = Duration.minutes(2);

// Reading active runs is a local query, so a deferred update lands soon after the provider goes
// idle without polling every few seconds.
export const DEFERRED_RETRY = Duration.minutes(5);

// Turning a toggle on should act soon, but a burst of edits to several toggles should settle
// into one check.
export const SETTINGS_CHANGE_DEBOUNCE = Duration.seconds(5);

/** A run in any of these states may be driving the provider's CLI, or will be shortly. */
export const BUSY_RUN_STATUSES = ["preparing", "queued", "starting", "running", "waiting"] as const;

export type CountActiveRuns = (
  instanceIds: ReadonlyArray<ProviderInstanceId>,
) => Effect.Effect<number>;

export const countActiveRunsInSql =
  (sql: SqlClient.SqlClient): CountActiveRuns =>
  (instanceIds) =>
    instanceIds.length === 0
      ? Effect.succeed(0)
      : sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs
          WHERE status IN ${sql.in([...BUSY_RUN_STATUSES])}
            AND provider_instance_id IN ${sql.in([...instanceIds])}
        `.pipe(
          Effect.map((rows) => Number(rows[0]?.count ?? 0)),
          // An unreadable table must defer the update, never allow it.
          Effect.orElseSucceed(() => Number.POSITIVE_INFINITY),
        );

type AutoUpdateSettings = Pick<
  ServerSettings,
  "autoUpdateProviders" | "enableProviderUpdateChecks" | "providerInstances"
>;

/** Provider instances the user opted in, individually or through the all-providers toggle. */
export function autoUpdateTargets(
  settings: AutoUpdateSettings,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  if (!settings.enableProviderUpdateChecks) return [];
  const instances = deriveProviderInstanceConfigMap(settings as ServerSettings);
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      (settings.autoUpdateProviders || instances[provider.instanceId]?.autoUpdate === true),
  );
}

/** Changes in what the updater would act on, ignoring unrelated settings edits. */
function settingsFingerprint(settings: AutoUpdateSettings): string {
  const instances = deriveProviderInstanceConfigMap(settings as ServerSettings);
  return JSON.stringify([
    settings.enableProviderUpdateChecks,
    settings.autoUpdateProviders,
    Object.entries(instances)
      .filter(([, instance]) => instance.autoUpdate === true)
      .map(([instanceId]) => instanceId)
      .toSorted(),
  ]);
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

function describeActiveRuns(count: number, driver: string): string {
  return Number.isFinite(count)
    ? `Update ready; waiting for ${count} active ${count === 1 ? "run" : "runs"} on ${driver} to finish.`
    : `Update ready; waiting until active runs on ${driver} can be read.`;
}

export interface ProviderAutoUpdaterShape {
  /** Runs one pass over every opted-in provider and returns how long to wait before the next. */
  readonly checkOnce: Effect.Effect<Duration.Duration>;
}

export const makeAutoUpdater = Effect.fn("ProviderAutoUpdate.make")(function* (input: {
  readonly countActiveRuns: CountActiveRuns;
  /** Holds new runs back from the providers being updated, from the last idle check on. */
  readonly gate: ProviderUpdateGateShape;
}) {
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const runner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
  const settingsService = yield* ServerSettings_.ServerSettingsService;

  const publish = (instanceId: ProviderInstanceId, state: ServerProviderAutoUpdateState | null) =>
    providerRegistry.setProviderAutoUpdateState({ instanceId, state });

  const record = Effect.fn("ProviderAutoUpdate.record")(function* (
    provider: ServerProvider,
    state: Omit<ServerProviderAutoUpdateState, "checkedAt">,
  ) {
    yield* publish(provider.instanceId, { checkedAt: yield* nowIso, ...state });
  });

  const siblingInstanceIds = (provider: ServerProvider, providers: ReadonlyArray<ServerProvider>) =>
    providers
      .filter((candidate) => candidate.driver === provider.driver)
      .map((candidate) => candidate.instanceId);

  const installIfIdle = Effect.fn("ProviderAutoUpdate.installIfIdle")(function* (
    provider: ServerProvider,
    siblings: ReadonlyArray<ProviderInstanceId>,
  ) {
    const busyAfterProbe = yield* input.countActiveRuns(siblings);
    if (busyAfterProbe > 0) {
      yield* record(provider, {
        outcome: "deferred",
        message: describeActiveRuns(busyAfterProbe, provider.driver),
      });
      return DEFERRED_RETRY;
    }

    const outcome: ServerProviderUpdateState | "already-running" | undefined = yield* runner
      .updateProvider({ provider: provider.driver, instanceId: provider.instanceId })
      .pipe(
        Effect.map(
          (payload): ServerProviderUpdateState | undefined =>
            payload.providers.find((candidate) => candidate.instanceId === provider.instanceId)
              ?.updateState,
        ),
        Effect.catchIf(
          isServerProviderUpdateError,
          (error): Effect.Effect<ServerProviderUpdateState | "already-running"> =>
            Effect.succeed(
              error.reason === ProviderMaintenanceRunner.UPDATE_ALREADY_RUNNING_REASON
                ? "already-running"
                : {
                    status: "failed",
                    startedAt: null,
                    finishedAt: null,
                    message: error.reason,
                    output: null,
                  },
            ),
        ),
      );
    if (outcome === "already-running") {
      // A manual update is installing this provider; checking again later finds it current.
      yield* record(provider, {
        outcome: "deferred",
        message: "Update ready; another update of this provider is already running.",
      });
      return DEFERRED_RETRY;
    }
    if (outcome === undefined) {
      yield* record(provider, { outcome: "failed", message: "The update left no result." });
      return CHECK_INTERVAL;
    }
    const failed = outcome.status === "failed";
    yield* record(provider, {
      outcome: failed ? "failed" : outcome.status === "succeeded" ? "updated" : "unchanged",
      message: outcome.message,
      ...(outcome.command === undefined ? {} : { command: outcome.command }),
      ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
      ...(outcome.stderrTail === undefined ? {} : { stderrTail: outcome.stderrTail }),
    });
    return CHECK_INTERVAL;
  });

  /** Returns the delay this provider asks for before the next pass. */
  const checkProvider = Effect.fn("ProviderAutoUpdate.checkProvider")(function* (
    provider: ServerProvider,
  ) {
    // The snapshot's own refusal is not consulted: a first snapshot is built without the
    // driver's capabilities and carries a generic one, so the capabilities decide.
    const refusal = autoUpdateRefusal(
      provider.driver,
      yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
        provider.instanceId,
        provider.driver,
      ),
    );
    if (refusal !== null) {
      yield* record(provider, { outcome: "unchanged", message: refusal });
      return CHECK_INTERVAL;
    }

    const siblings = siblingInstanceIds(provider, yield* providerRegistry.getProviders);
    const busy = yield* input.countActiveRuns(siblings);
    if (busy > 0) {
      if (provider.versionAdvisory?.status !== "behind_latest") {
        yield* record(provider, { outcome: "current", message: "Up to date." });
        return CHECK_INTERVAL;
      }
      yield* record(provider, {
        outcome: "deferred",
        message: describeActiveRuns(busy, provider.driver),
      });
      return DEFERRED_RETRY;
    }

    const refreshed = (yield* providerRegistry.refreshInstance(provider.instanceId)).find(
      (candidate) => candidate.instanceId === provider.instanceId,
    );
    if (refreshed?.versionAdvisory?.status !== "behind_latest") {
      yield* record(provider, { outcome: "current", message: "Up to date." });
      return CHECK_INTERVAL;
    }

    // Holding new runs back first closes the window between the idle check and the install; a
    // run admitted earlier is already counted.
    return yield* input.gate.whileUpdating(siblings, installIfIdle(provider, siblings));
  });

  // When each instance is next due. A busy provider asks for a retry in minutes; the others keep
  // their own slower pace instead of being probed again on every one of those passes.
  const nextCheckAtMs = new Map<ProviderInstanceId, number>();

  const checkOnce: ProviderAutoUpdaterShape["checkOnce"] = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings.pipe(Effect.orDie);
    const providers = yield* providerRegistry.getProviders;
    const targets = autoUpdateTargets(settings, providers);
    const targeted = new Set(targets.map((provider) => provider.instanceId));

    // Off means off: results from an earlier opt-in leave the snapshot, and nothing else runs.
    yield* Effect.forEach(
      providers.filter(
        (provider) => provider.autoUpdate !== undefined && !targeted.has(provider.instanceId),
      ),
      (provider) => publish(provider.instanceId, null),
      { discard: true },
    );
    // An opt-out forgets the schedule, so turning the provider back on checks it at once.
    for (const instanceId of nextCheckAtMs.keys()) {
      if (!targeted.has(instanceId)) nextCheckAtMs.delete(instanceId);
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const delays = yield* Effect.forEach(
      targets,
      (provider) => {
        const dueAtMs = nextCheckAtMs.get(provider.instanceId);
        if (dueAtMs !== undefined && dueAtMs > nowMs) {
          return Effect.succeed(Duration.millis(dueAtMs - nowMs));
        }
        return checkProvider(provider).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Provider auto-update check failed", {
              provider: provider.driver,
              instanceId: provider.instanceId,
              cause,
            }).pipe(
              Effect.andThen(
                record(provider, {
                  outcome: "failed",
                  message: "The automatic update check failed unexpectedly.",
                }),
              ),
              Effect.as(CHECK_INTERVAL),
            ),
          ),
          Effect.tap((delay) =>
            Effect.sync(() => {
              nextCheckAtMs.set(provider.instanceId, nowMs + Duration.toMillis(delay));
            }),
          ),
        );
      },
      { concurrency: 1 },
    );
    return delays.reduce(
      (soonest, delay) => (Duration.isLessThan(delay, soonest) ? delay : soonest),
      CHECK_INTERVAL,
    );
  });

  return { checkOnce } satisfies ProviderAutoUpdaterShape;
});

/**
 * Checks on a fixed pace, and again soon after an opt-in changes. With nothing opted in, a pass
 * reads settings and does no other work.
 */
export const runAutoUpdateLoop = Effect.fn("ProviderAutoUpdate.loop")(function* (input: {
  readonly updater: ProviderAutoUpdaterShape;
  readonly settingsChanges: Stream.Stream<string>;
}) {
  const wake = yield* Queue.sliding<void>(1);
  yield* input.settingsChanges.pipe(
    Stream.changes,
    // The first value is the state at startup, which the first check already covers.
    Stream.drop(1),
    Stream.debounce(SETTINGS_CHANGE_DEBOUNCE),
    Stream.runForEach(() => Queue.offer(wake, undefined)),
    Effect.forkScoped,
  );
  yield* Effect.sleep(FIRST_CHECK_DELAY);
  while (true) {
    const delay = yield* input.updater.checkOnce;
    yield* Queue.take(wake).pipe(Effect.timeoutOption(delay));
  }
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const settings = yield* ServerSettings_.ServerSettingsService;
    const updater = yield* makeAutoUpdater({
      countActiveRuns: countActiveRunsInSql(sql),
      gate: yield* ProviderUpdateGate,
    });
    const changes = yield* settings.subscribeChanges;
    const initial = yield* settings.getSettings.pipe(Effect.orDie);
    yield* forkParked(
      runAutoUpdateLoop({
        updater,
        settingsChanges: Stream.concat(
          Stream.succeed(settingsFingerprint(initial)),
          Stream.map(changes, settingsFingerprint),
        ),
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("provider auto-update stopped", { cause })),
      ),
    );
  }),
);
