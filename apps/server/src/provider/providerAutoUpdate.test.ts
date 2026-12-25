import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProviderUpdateError,
  type ServerProvider,
  type ServerProviderAutoUpdateState,
  type ServerProviderUpdateState,
  type ServerSettings,
} from "@houston-app/contracts";
import {
  autoUpdateRefusal,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
} from "@houston-app/provider-core/server/maintenanceResolver";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import type { ProviderMaintenanceCapabilities } from "@houston-app/provider-core/server/maintenanceResolver";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderUpdateGate from "../houston/runStart/ProviderUpdateGate.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ProviderAutoUpdate from "./providerAutoUpdate.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const CODEX = ProviderDriverKind.make("codex");
const CURSOR = ProviderDriverKind.make("cursor");
const CODEX_ID = ProviderInstanceId.make("codex");
const CURSOR_ID = ProviderInstanceId.make("cursor");

const REFUSAL =
  "auto-update unsupported: cursor (Houston has no verified update command for the Cursor CLI)";

const provider = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: CODEX_ID,
  driver: CODEX,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  versionAdvisory: {
    status: "behind_latest",
    currentVersion: "1.0.0",
    latestVersion: "1.1.0",
    updateCommand: "npm install -g @openai/codex@latest",
    canUpdate: true,
    checkedAt: "2026-04-10T00:00:00.000Z",
    message: null,
  },
  ...overrides,
});

const upToDate = provider({
  versionAdvisory: {
    status: "current",
    currentVersion: "1.1.0",
    latestVersion: "1.1.0",
    updateCommand: null,
    canUpdate: true,
    checkedAt: "2026-04-10T00:00:00.000Z",
    message: null,
  },
});

const unsupportedCursor = provider({
  instanceId: CURSOR_ID,
  driver: CURSOR,
  versionAdvisory: {
    status: "behind_latest",
    currentVersion: "1.0.0",
    latestVersion: "1.1.0",
    updateCommand: null,
    canUpdate: false,
    checkedAt: "2026-04-10T00:00:00.000Z",
    message: null,
    autoUpdateRefusal: REFUSAL,
  },
});

const updatableCapabilities = (driver: ProviderDriverKind) =>
  makeProviderMaintenanceCapabilities({
    provider: driver,
    packageName: null,
    updateExecutable: "provider-cli",
    updateArgs: ["update"],
    updateLockKey: driver,
  });

interface Harness {
  readonly states: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly state: ServerProviderAutoUpdateState | null;
  }>;
  readonly counts: {
    readonly refresh: number;
    readonly update: number;
    readonly activeRuns: number;
  };
}

/** Fakes the registry, the runner and the run query; nothing here spawns a process or opens a socket. */
const makeHarness = Effect.fn("providerAutoUpdate.test.makeHarness")(function* (input: {
  readonly settings: Partial<
    Pick<ServerSettings, "autoUpdateProviders" | "enableProviderUpdateChecks">
  > & {
    readonly providerInstances?: ServerSettings["providerInstances"];
  };
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly refreshed?: ServerProvider;
  /** What the registry reports per driver; a driver not listed can run an update. */
  readonly maintenance?: Partial<Record<string, ProviderMaintenanceCapabilities>>;
  readonly activeRuns: Ref.Ref<number>;
  readonly update?: Effect.Effect<ServerProviderUpdateState, ServerProviderUpdateError>;
}) {
  const statesRef = yield* Ref.make<Harness["states"]>([]);
  const countsRef = yield* Ref.make({ refresh: 0, update: 0, activeRuns: 0 });
  const bump = (key: keyof Harness["counts"]) =>
    Ref.update(countsRef, (counts) => ({ ...counts, [key]: counts[key] + 1 }));

  const registry = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed(input.providers),
    getProviderMaintenanceCapabilitiesForInstance: (_instanceId, driver) =>
      Effect.succeed(input.maintenance?.[driver] ?? updatableCapabilities(driver)),
    refreshInstance: () =>
      bump("refresh").pipe(Effect.as(input.refreshed ? [input.refreshed] : input.providers)),
    setProviderAutoUpdateState: (change) =>
      Ref.update(statesRef, (states) => [...states, change]).pipe(Effect.as(input.providers)),
  });
  const runner = Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({
    updateProvider: (target) =>
      bump("update").pipe(
        Effect.andThen(
          input.update ??
            Effect.succeed<ServerProviderUpdateState>({
              status: "succeeded",
              startedAt: null,
              finishedAt: null,
              message: "Provider updated.",
              output: null,
            }),
        ),
        Effect.map((updateState) => ({
          providers: input.providers.map((candidate) =>
            typeof target !== "string" && candidate.instanceId === target.instanceId
              ? { ...candidate, updateState }
              : candidate,
          ),
        })),
      ),
  });
  const gate = yield* Effect.service(ProviderUpdateGate.ProviderUpdateGate).pipe(
    Effect.provide(ProviderUpdateGate.layer),
  );
  const updater = yield* ProviderAutoUpdate.makeAutoUpdater({
    countActiveRuns: () => bump("activeRuns").pipe(Effect.andThen(Ref.get(input.activeRuns))),
    gate,
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        registry,
        runner,
        ServerSettingsService.ServerSettingsService.layerTest(input.settings),
      ),
    ),
  );
  return {
    updater,
    read: Effect.gen(function* () {
      return { states: yield* Ref.get(statesRef), counts: yield* Ref.get(countsRef) } as Harness;
    }),
  };
});

const codexOptIn = { providerInstances: { [CODEX_ID]: { driver: CODEX, autoUpdate: true } } };

describe("provider auto-update", () => {
  it.effect("does no check, probe, update or run query while every toggle is off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: {},
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
      });
      const delay = yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.deepStrictEqual(seen.counts, { refresh: 0, update: 0, activeRuns: 0 });
      assert.deepStrictEqual(seen.states, []);
      assert.isTrue(Duration.equals(delay, ProviderAutoUpdate.CHECK_INTERVAL));
    }),
  );

  it.effect("does nothing when provider update checks are off, even with the toggle on", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { ...codexOptIn, autoUpdateProviders: true, enableProviderUpdateChecks: false },
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      assert.deepStrictEqual((yield* harness.read).counts, {
        refresh: 0,
        update: 0,
        activeRuns: 0,
      });
    }),
  );

  it.effect("updates a behind provider once while idle and records the result", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.strictEqual(seen.counts.update, 1);
      assert.strictEqual(seen.states.length, 1);
      assert.strictEqual(seen.states[0]?.instanceId, CODEX_ID);
      assert.strictEqual(seen.states[0]?.state?.outcome, "updated");
      assert.strictEqual(seen.states[0]?.state?.message, "Provider updated.");
    }),
  );

  it.effect("defers while a run is active, then updates once the provider is idle", () =>
    Effect.gen(function* () {
      const activeRuns = yield* Ref.make(2);
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [provider()],
        activeRuns,
      });

      const deferredDelay = yield* harness.updater.checkOnce;
      const deferred = yield* harness.read;
      assert.strictEqual(deferred.counts.update, 0);
      assert.strictEqual(deferred.counts.refresh, 0);
      assert.strictEqual(deferred.states[0]?.state?.outcome, "deferred");
      assert.include(deferred.states[0]?.state?.message ?? "", "2 active runs on codex");
      assert.isTrue(Duration.equals(deferredDelay, ProviderAutoUpdate.DEFERRED_RETRY));

      yield* Ref.set(activeRuns, 0);
      yield* TestClock.adjust(ProviderAutoUpdate.DEFERRED_RETRY);
      yield* harness.updater.checkOnce;
      const done = yield* harness.read;
      assert.strictEqual(done.counts.update, 1);
      assert.strictEqual(done.states.at(-1)?.state?.outcome, "updated");
    }),
  );

  it.effect("defers when a run starts while the version probe runs", () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const updater = yield* ProviderAutoUpdate.makeAutoUpdater({
        // The first read sees an idle provider; the read after the probe sees a run.
        countActiveRuns: () =>
          Ref.updateAndGet(reads, (n) => n + 1).pipe(Effect.map((n) => (n > 1 ? 1 : 0))),
        gate: yield* Effect.service(ProviderUpdateGate.ProviderUpdateGate).pipe(
          Effect.provide(ProviderUpdateGate.layer),
        ),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([provider()]),
              getProviderMaintenanceCapabilitiesForInstance: (_instanceId, driver) =>
                Effect.succeed(updatableCapabilities(driver)),
              refreshInstance: () => Effect.succeed([provider()]),
              setProviderAutoUpdateState: () => Effect.succeed([]),
            }),
            Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({
              updateProvider: () => Effect.die("must not update while a run is active"),
            }),
            ServerSettingsService.ServerSettingsService.layerTest(codexOptIn),
          ),
        ),
      );
      const delay = yield* updater.checkOnce;
      assert.isTrue(Duration.equals(delay, ProviderAutoUpdate.DEFERRED_RETRY));
      assert.strictEqual(yield* Ref.get(reads), 2);
    }),
  );

  it.effect("does not update a provider that is already current", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [provider()],
        refreshed: upToDate,
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.strictEqual(seen.counts.refresh, 1);
      assert.strictEqual(seen.counts.update, 0);
      assert.strictEqual(seen.states[0]?.state?.outcome, "current");
    }),
  );

  it.effect("the all-providers toggle covers instances that did not opt in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { autoUpdateProviders: true },
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      assert.strictEqual((yield* harness.read).counts.update, 1);
    }),
  );

  it.effect("skips unsupported providers without trying anything", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { autoUpdateProviders: true },
        providers: [unsupportedCursor],
        maintenance: {
          [CURSOR]: makeManualOnlyProviderMaintenanceCapabilities({
            provider: CURSOR,
            packageName: null,
            manualReason: "Houston has no verified update command for the Cursor CLI",
          }),
        },
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.deepStrictEqual(seen.counts, { refresh: 0, update: 0, activeRuns: 0 });
      assert.deepStrictEqual(
        seen.states.map((change) => change.state?.message),
        [REFUSAL],
      );
    }),
  );

  it.effect("records the refusal, not 'Up to date', when the snapshot lacks it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { autoUpdateProviders: true },
        providers: [
          provider({
            instanceId: CURSOR_ID,
            driver: CURSOR,
            versionAdvisory: {
              status: "current",
              currentVersion: "1.0.0",
              latestVersion: null,
              updateCommand: null,
              canUpdate: false,
              checkedAt: "2026-04-10T00:00:00.000Z",
              message: null,
            },
          }),
        ],
        maintenance: {
          [CURSOR]: makeManualOnlyProviderMaintenanceCapabilities({
            provider: CURSOR,
            packageName: null,
            manualReason: "Houston has no verified update command for the Cursor CLI",
          }),
        },
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.deepStrictEqual(seen.counts, { refresh: 0, update: 0, activeRuns: 0 });
      assert.strictEqual(seen.states.length, 1);
      assert.strictEqual(seen.states[0]?.state?.outcome, "unchanged");
      assert.strictEqual(seen.states[0]?.state?.message, REFUSAL);
    }),
  );

  it.effect("surfaces the command, exit code and stderr tail of a failed update", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
        update: Effect.succeed<ServerProviderUpdateState>({
          status: "failed",
          startedAt: null,
          finishedAt: null,
          message: "Update command exited with code 243: EACCES",
          output: null,
          command: "npm install -g @openai/codex@latest",
          exitCode: 243,
          stderrTail: "npm error EACCES: permission denied",
        }),
      });
      yield* harness.updater.checkOnce;
      const state = (yield* harness.read).states[0]?.state;
      assert.strictEqual(state?.outcome, "failed");
      assert.strictEqual(state?.command, "npm install -g @openai/codex@latest");
      assert.strictEqual(state?.exitCode, 243);
      assert.strictEqual(state?.stderrTail, "npm error EACCES: permission denied");
    }),
  );

  it.effect("defers when a manual update of the provider is already running", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
        update: Effect.fail(
          new ServerProviderUpdateError({
            provider: CODEX,
            reason: "An update is already running for this provider.",
          }),
        ),
      });
      const delay = yield* harness.updater.checkOnce;
      const state = (yield* harness.read).states[0]?.state;
      assert.strictEqual(state?.outcome, "deferred");
      assert.include(state?.message ?? "", "already running");
      assert.isTrue(Duration.equals(delay, ProviderAutoUpdate.DEFERRED_RETRY));
    }),
  );

  it.effect("reports any other refused update as failed with the runner's reason", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [provider()],
        activeRuns: yield* Ref.make(0),
        update: Effect.fail(
          new ServerProviderUpdateError({
            provider: CODEX,
            reason: "This provider does not support one-click updates.",
          }),
        ),
      });
      yield* harness.updater.checkOnce;
      const state = (yield* harness.read).states[0]?.state;
      assert.strictEqual(state?.outcome, "failed");
      assert.strictEqual(state?.message, "This provider does not support one-click updates.");
    }),
  );

  it.effect("updates when the snapshot carries a refusal the driver's capabilities do not", () =>
    Effect.gen(function* () {
      const staleRefusal = provider({
        versionAdvisory: {
          ...provider().versionAdvisory!,
          autoUpdateRefusal: "auto-update unsupported: codex (generic first-snapshot refusal)",
        },
      });
      const harness = yield* makeHarness({
        settings: codexOptIn,
        providers: [staleRefusal],
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.strictEqual(seen.counts.update, 1);
      assert.strictEqual(seen.states.at(-1)?.state?.outcome, "updated");
    }),
  );

  it.effect("holds new runs back from the provider while the update installs", () =>
    Effect.gen(function* () {
      const gate = yield* Effect.service(ProviderUpdateGate.ProviderUpdateGate).pipe(
        Effect.provide(ProviderUpdateGate.layer),
      );
      const seen: Array<boolean> = [];
      const updater = yield* ProviderAutoUpdate.makeAutoUpdater({
        countActiveRuns: () => Effect.succeed(0),
        gate,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([provider()]),
              getProviderMaintenanceCapabilitiesForInstance: (_instanceId, driver) =>
                Effect.succeed(updatableCapabilities(driver)),
              refreshInstance: () => Effect.succeed([provider()]),
              setProviderAutoUpdateState: () => Effect.succeed([]),
            }),
            Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({
              updateProvider: () =>
                gate.isUpdating(CODEX_ID).pipe(
                  Effect.tap((updating) => Effect.sync(() => seen.push(updating))),
                  Effect.as({ providers: [] }),
                ),
            }),
            ServerSettingsService.ServerSettingsService.layerTest(codexOptIn),
          ),
        ),
      );
      yield* updater.checkOnce;
      assert.deepStrictEqual(seen, [true]);
      assert.isFalse(yield* gate.isUpdating(CODEX_ID));
    }),
  );

  it.effect("keeps probing a busy provider on its retry pace without re-probing the others", () =>
    Effect.gen(function* () {
      const OPENCODE = ProviderDriverKind.make("opencode");
      const OPENCODE_ID = ProviderInstanceId.make("opencode");
      const busy = provider();
      const idle = provider({ instanceId: OPENCODE_ID, driver: OPENCODE });
      const probes = yield* Ref.make<ReadonlyArray<string>>([]);
      const updater = yield* ProviderAutoUpdate.makeAutoUpdater({
        countActiveRuns: (instanceIds) => Effect.succeed(instanceIds.includes(CODEX_ID) ? 1 : 0),
        gate: yield* Effect.service(ProviderUpdateGate.ProviderUpdateGate).pipe(
          Effect.provide(ProviderUpdateGate.layer),
        ),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([busy, idle]),
              getProviderMaintenanceCapabilitiesForInstance: (_instanceId, driver) =>
                Effect.succeed(updatableCapabilities(driver)),
              refreshInstance: (instanceId) =>
                Ref.update(probes, (all) => [...all, instanceId]).pipe(Effect.as([busy, idle])),
              setProviderAutoUpdateState: () => Effect.succeed([]),
            }),
            Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({
              updateProvider: () => Effect.succeed({ providers: [] }),
            }),
            ServerSettingsService.ServerSettingsService.layerTest({ autoUpdateProviders: true }),
          ),
        ),
      );

      const first = yield* updater.checkOnce;
      assert.isTrue(Duration.equals(first, ProviderAutoUpdate.DEFERRED_RETRY));
      assert.deepStrictEqual(yield* Ref.get(probes), [OPENCODE_ID]);

      yield* TestClock.adjust(ProviderAutoUpdate.DEFERRED_RETRY);
      yield* updater.checkOnce;
      yield* TestClock.adjust(ProviderAutoUpdate.DEFERRED_RETRY);
      yield* updater.checkOnce;
      // The idle provider was updated and is not due for hours; only the busy one is retried.
      assert.deepStrictEqual(yield* Ref.get(probes), [OPENCODE_ID]);
    }),
  );

  it.effect("clears a published result once the provider is no longer opted in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: {},
        providers: [
          provider({
            autoUpdate: {
              checkedAt: "2026-04-10T00:00:00.000Z",
              outcome: "updated",
              message: "Provider updated.",
            },
          }),
        ],
        activeRuns: yield* Ref.make(0),
      });
      yield* harness.updater.checkOnce;
      const seen = yield* harness.read;
      assert.deepStrictEqual(seen.states, [{ instanceId: CODEX_ID, state: null }]);
      assert.strictEqual(seen.counts.update, 0);
    }),
  );
});

describe("provider auto-update loop", () => {
  it.effect(
    "waits out the startup delay, checks on the interval, and wakes on opt-in changes",
    () =>
      Effect.gen(function* () {
        const checks = yield* Ref.make(0);
        const changes = yield* Queue.unbounded<string>();
        const fiber = yield* ProviderAutoUpdate.runAutoUpdateLoop({
          updater: {
            checkOnce: Ref.update(checks, (n) => n + 1).pipe(
              Effect.as(ProviderAutoUpdate.CHECK_INTERVAL),
            ),
          },
          settingsChanges: Stream.fromQueue(changes),
        }).pipe(Effect.forkChild);

        yield* Queue.offer(changes, "off");
        yield* TestClock.adjust(Duration.minutes(1));
        assert.strictEqual(yield* Ref.get(checks), 0);
        yield* TestClock.adjust(Duration.minutes(1));
        assert.strictEqual(yield* Ref.get(checks), 1);

        yield* TestClock.adjust(Duration.hours(5));
        assert.strictEqual(yield* Ref.get(checks), 1);
        yield* TestClock.adjust(Duration.hours(1));
        assert.strictEqual(yield* Ref.get(checks), 2);

        yield* Queue.offer(changes, "on");
        yield* TestClock.adjust(ProviderAutoUpdate.SETTINGS_CHANGE_DEBOUNCE);
        assert.strictEqual(yield* Ref.get(checks), 3);

        yield* Fiber.interrupt(fiber);
      }),
  );
});

describe("active-run query", () => {
  it.effect("counts busy runs on any instance of the driver and ignores finished ones", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const insert = (runId: string, instanceId: string, status: string) =>
        sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
          ) VALUES (${runId}, ${`thread-${runId}`}, 1, ${instanceId}, ${instanceId}, ${status}, '2026-04-10T00:00:00.000Z', '{}')
        `;
      yield* insert("a", "codex", "completed");
      yield* insert("b", "codex", "failed");
      yield* insert("c", "other", "running");
      const count = ProviderAutoUpdate.countActiveRunsInSql(sql);
      const codex = [ProviderInstanceId.make("codex"), ProviderInstanceId.make("codex-work")];
      assert.strictEqual(yield* count(codex), 0);

      yield* insert("d", "codex-work", "waiting");
      yield* insert("e", "codex", "queued");
      assert.strictEqual(yield* count(codex), 2);
      assert.strictEqual(yield* count([]), 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("autoUpdateRefusal", () => {
  it("names the provider and the reason when no update command exists", () => {
    assert.strictEqual(
      autoUpdateRefusal(CURSOR, {
        provider: CURSOR,
        packageName: null,
        update: null,
        manualReason: "Houston has no verified update command for the Cursor CLI",
      }),
      REFUSAL,
    );
  });

  it("falls back to a generic reason and stays silent when an update exists", () => {
    assert.strictEqual(
      autoUpdateRefusal(CODEX, { provider: CODEX, packageName: null, update: null }),
      "auto-update unsupported: codex (this install has no package-manager or self-update command Houston can run safely)",
    );
    assert.isNull(
      autoUpdateRefusal(CODEX, {
        provider: CODEX,
        packageName: null,
        update: null,
        managedUpdate: { lockKey: "codex-managed", run: () => Effect.void },
      }),
    );
  });
});
