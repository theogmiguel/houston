import { assert, describe, expect, it } from "@effect/vitest";
import {
  AgentScope,
  type AgentScopePressureCandidate,
  type AgentScopePressureStopInput,
  type AgentScopeShape,
} from "@houston-app/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";

import {
  initialMemoryPressureEpisode,
  MEMORY_PRESSURE_MAX_STOPS_PER_EPISODE,
  MEMORY_PRESSURE_MIN_VICTIM_BYTES,
  MEMORY_PRESSURE_SAMPLE_INTERVAL_MS,
  selectMemoryPressureVictim,
  stepMemoryPressureEpisode,
} from "./memoryPressure.ts";
import { HostPressureSource, make, type MemoryPressureWatchShape } from "./memoryPressureWatch.ts";

const MiB = 1024 ** 2;
const TOTAL = 16 * 1024 ** 3;

interface Reading {
  readonly hostSomeAvg10: number | undefined;
  readonly sliceSomeAvg10: number | undefined;
  readonly memAvailableBytes: number | undefined;
}

const high: Reading = {
  hostSomeAvg10: 42,
  sliceSomeAvg10: 42,
  memAvailableBytes: TOTAL / 20,
};

const candidate = (
  unit: string,
  overrides: Partial<AgentScopePressureCandidate> = {},
): AgentScopePressureCandidate => ({
  unit,
  threadIds: [`thread:${unit}`],
  memoryLimitNone: false,
  reclaimableBytes: 1024 * MiB,
  ...overrides,
});

interface WatchFixture {
  readonly watch: MemoryPressureWatchShape;
  readonly enabled: Ref.Ref<boolean>;
  readonly reading: Ref.Ref<Reading>;
  readonly candidates: Ref.Ref<ReadonlyArray<AgentScopePressureCandidate>>;
  readonly stops: Array<AgentScopePressureStopInput>;
}

const fixture = (options: {
  readonly enabled?: boolean;
  readonly reading?: Reading;
  readonly candidates?: ReadonlyArray<AgentScopePressureCandidate>;
  readonly killSucceeds?: boolean;
}): Effect.Effect<WatchFixture> =>
  Effect.gen(function* () {
    const enabled = yield* Ref.make(options.enabled ?? true);
    const reading = yield* Ref.make<Reading>(options.reading ?? high);
    const candidates = yield* Ref.make(options.candidates ?? [candidate("houston-agent-1.scope")]);
    const stops: Array<AgentScopePressureStopInput> = [];
    const agentScope: AgentScopeShape = {
      ...AgentScope.defaultValue(),
      slicePressure: Ref.get(reading).pipe(Effect.map((current) => current.sliceSomeAvg10)),
      pressureCandidates: Ref.get(candidates),
      stopForPressure: (input) =>
        Effect.sync(() => {
          if (options.killSucceeds === false) return false;
          stops.push(input);
          return true;
        }),
    };
    const watch = yield* make({ enabled: Ref.get(enabled) }).pipe(
      Effect.provideService(HostPressureSource, {
        read: Ref.get(reading).pipe(
          Effect.map((current) => ({
            hostSomeAvg10: current.hostSomeAvg10,
            memAvailableBytes: current.memAvailableBytes,
            memTotalBytes: TOTAL,
          })),
        ),
      }),
      Effect.provideService(AgentScope, agentScope),
    );
    return { watch, enabled, reading, candidates, stops };
  });

/** Samples at 0, 5, 10 ... `throughMs`, as the loop would. */
const runFor = (watch: MemoryPressureWatchShape, throughMs: number, fromMs = 0) =>
  Effect.gen(function* () {
    for (let nowMs = fromMs; nowMs <= throughMs; nowMs += MEMORY_PRESSURE_SAMPLE_INTERVAL_MS) {
      yield* TestClock.setTime(nowMs);
      yield* watch.sample;
    }
  });

describe("MemoryPressureWatch", () => {
  it.effect("stops one eligible scope after 60 s of high pressure and low memory", () =>
    Effect.gen(function* () {
      const { watch, stops } = yield* fixture({});
      yield* runFor(watch, 55_000);
      expect(stops).toEqual([]);
      yield* runFor(watch, 60_000, 60_000);
      expect(stops).toEqual([
        {
          unit: "houston-agent-1.scope",
          measurePercent: 42,
          thresholdPercent: 10,
          stopCount: 1,
        },
      ]);
    }),
  );

  it.effect("needs both PSI files high and free memory below a tenth of RAM", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<Reading> = [
        { ...high, hostSomeAvg10: 9.9 },
        { ...high, sliceSomeAvg10: 9.9 },
        // Both high because one scope reclaims at its own limit, but memory is available.
        { ...high, memAvailableBytes: TOTAL / 10 },
      ];
      for (const reading of cases) {
        const { watch, stops } = yield* fixture({ reading });
        yield* runFor(watch, 120_000);
        expect(stops).toEqual([]);
      }
    }),
  );

  it.effect("does not start the 60 s window over when one sample dips below", () =>
    Effect.gen(function* () {
      const { watch, reading, stops } = yield* fixture({});
      yield* runFor(watch, 40_000);
      yield* Ref.set(reading, { ...high, hostSomeAvg10: 2 });
      yield* runFor(watch, 45_000, 45_000);
      yield* Ref.set(reading, high);
      yield* runFor(watch, 105_000, 50_000);
      expect(stops).toEqual([]);
      yield* runFor(watch, 110_000, 110_000);
      expect(stops).toHaveLength(1);
    }),
  );

  it.effect("does nothing while the setting is off", () =>
    Effect.gen(function* () {
      const { watch, stops } = yield* fixture({ enabled: false });
      yield* runFor(watch, 120_000);
      expect(stops).toEqual([]);
    }),
  );

  it.effect("waits a cooldown after a stop and takes at most three scopes an episode", () =>
    Effect.gen(function* () {
      const { watch, stops } = yield* fixture({
        candidates: [candidate("houston-agent-1.scope"), candidate("houston-agent-2.scope")],
      });
      yield* runFor(watch, 60_000);
      expect(stops).toHaveLength(1);
      // Still high: the next stop waits 60 s from the last one.
      yield* runFor(watch, 115_000, 65_000);
      expect(stops).toHaveLength(1);
      yield* runFor(watch, 120_000, 120_000);
      expect(stops).toHaveLength(2);
      yield* runFor(watch, 240_000, 180_000);
      expect(stops).toHaveLength(MEMORY_PRESSURE_MAX_STOPS_PER_EPISODE);
    }),
  );

  it.effect("ends the episode after five minutes below the threshold, with a fresh budget", () =>
    Effect.gen(function* () {
      const { watch, reading, stops } = yield* fixture({});
      yield* runFor(watch, 60_000);
      expect(stops.map((stop) => stop.stopCount)).toEqual([1]);
      yield* Ref.set(reading, { ...high, hostSomeAvg10: 1, sliceSomeAvg10: 1 });
      // Five minutes of calm from the first low sample at 65 s end the episode at 365 s.
      yield* runFor(watch, 365_000, 65_000);
      yield* Ref.set(reading, high);
      yield* runFor(watch, 430_000, 370_000);
      expect(stops.map((stop) => stop.stopCount)).toEqual([1, 1]);
    }),
  );

  it.effect("skips a scope with no agent limit or no single served thread", () =>
    Effect.gen(function* () {
      const { watch, stops } = yield* fixture({
        candidates: [
          candidate("houston-opencode-1.scope", {
            memoryLimitNone: true,
            reclaimableBytes: 8 * 1024 * MiB,
          }),
          candidate("houston-codex-1.scope", {
            threadIds: ["thread:a", "thread:b"],
            reclaimableBytes: 6 * 1024 * MiB,
          }),
          candidate("houston-terminal-1.scope", {
            threadIds: [],
            reclaimableBytes: 5 * 1024 * MiB,
          }),
          candidate("houston-small.scope", {
            reclaimableBytes: MEMORY_PRESSURE_MIN_VICTIM_BYTES - 1,
          }),
        ],
      });
      yield* runFor(watch, 120_000);
      expect(stops).toEqual([]);
    }),
  );

  it.effect("picks a per-thread Codex scope over a larger shared one", () =>
    Effect.gen(function* () {
      const { watch, stops } = yield* fixture({
        candidates: [
          candidate("houston-codex-shared.scope", {
            memoryLimitNone: true,
            reclaimableBytes: 4 * 1024 * MiB,
          }),
          candidate("houston-codex-per-thread.scope", { reclaimableBytes: 1024 * MiB }),
        ],
      });
      yield* runFor(watch, 60_000);
      expect(stops.map((stop) => stop.unit)).toEqual(["houston-codex-per-thread.scope"]);
    }),
  );

  it.effect("logs one line per stop with the unit, measure, threshold and count", () =>
    Effect.gen(function* () {
      const lines: Array<unknown> = [];
      const logger = Logger.make(({ message }) => lines.push(message));
      const { watch } = yield* fixture({});
      yield* runFor(watch, 60_000).pipe(
        Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
      );
      const stopLines = lines.filter(
        (line) =>
          Array.isArray(line) && line[0] === "Agent scope was stopped for machine memory pressure",
      );
      expect(stopLines).toHaveLength(1);
      assert.deepEqual((stopLines[0] as ReadonlyArray<unknown>)[1], {
        unit: "houston-agent-1.scope",
        measurePercent: 42,
        thresholdPercent: 10,
        stopCount: 1,
      });
    }),
  );
});

describe("selectMemoryPressureVictim", () => {
  it("takes the largest anon+shmem scope, ignoring a bigger one that is exempt", () => {
    expect(
      selectMemoryPressureVictim([
        candidate("small.scope", { reclaimableBytes: 600 * MiB }),
        candidate("big.scope", { reclaimableBytes: 3 * 1024 * MiB }),
        candidate("exempt.scope", { memoryLimitNone: true, reclaimableBytes: 9 * 1024 * MiB }),
        candidate("shared.scope", {
          threadIds: ["thread:a", "thread:b"],
          reclaimableBytes: 9 * 1024 * MiB,
        }),
      ])?.unit,
    ).toBe("big.scope");
  });
});

describe("stepMemoryPressureEpisode", () => {
  it("starts calm once both PSI figures are below the threshold", () => {
    const calm = { ...high, memTotalBytes: TOTAL, hostSomeAvg10: 1, sliceSomeAvg10: 1 };
    const first = stepMemoryPressureEpisode(initialMemoryPressureEpisode, calm, 1_000);
    expect(first.state.calmSinceMs).toBe(1_000);
    const later = stepMemoryPressureEpisode(first.state, calm, 2_000);
    expect(later.state.calmSinceMs).toBe(1_000);
  });
});
