import { AgentScope, type AgentMemoryPressureStop } from "@houston-app/shared/AgentScope";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  afterMemoryPressureNoVictim,
  afterMemoryPressureRetry,
  afterMemoryPressureStop,
  initialMemoryPressureEpisode,
  isMemoryPressureEligible,
  MEMORY_PRESSURE_SAMPLE_INTERVAL_MS,
  MEMORY_PRESSURE_THRESHOLD_PERCENT,
  memoryPressureMeasurePercent,
  parseMeminfoBytes,
  parseSomeAvg10,
  selectMemoryPressureVictim,
  stepMemoryPressureEpisode,
  type MemoryPressureCandidate,
  type MemoryPressureEpisodeState,
  type MemoryPressureSample,
} from "./memoryPressure.ts";

const HOST_PRESSURE_PATH = "/proc/pressure/memory";
const MEMINFO_PATH = "/proc/meminfo";

export interface HostPressureReading {
  readonly hostSomeAvg10: number | undefined;
  readonly memAvailableBytes: number | undefined;
  readonly memTotalBytes: number | undefined;
}

/** The host's own pressure and memory figures; a fake replaces it in tests. */
export class HostPressureSource extends Context.Service<
  HostPressureSource,
  { readonly read: Effect.Effect<HostPressureReading> }
>()("@houston-app/cli/process/memoryPressureWatch/HostPressureSource") {}

export const layerHostPressureSource = Layer.effect(
  HostPressureSource,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const read = Effect.gen(function* () {
      const pressure = yield* fileSystem
        .readFileString(HOST_PRESSURE_PATH)
        .pipe(Effect.orElseSucceed(() => ""));
      const meminfo = yield* fileSystem
        .readFileString(MEMINFO_PATH)
        .pipe(Effect.orElseSucceed(() => ""));
      return {
        hostSomeAvg10: parseSomeAvg10(pressure),
        memAvailableBytes: parseMeminfoBytes(meminfo, "MemAvailable"),
        memTotalBytes: parseMeminfoBytes(meminfo, "MemTotal"),
      };
    });
    return HostPressureSource.of({ read });
  }),
);

/**
 * The thread side of a pressure stop: whether a candidate's thread has a running turn, and
 * the notice posted into that thread's timeline so the user learns why the agent ended even
 * when no failure item exists.
 */
export class PressureStopReporter extends Context.Service<
  PressureStopReporter,
  {
    readonly runningTurn: (threadId: string) => Effect.Effect<boolean>;
    readonly postNotice: (input: {
      readonly threadId: string;
      readonly stop: AgentMemoryPressureStop;
    }) => Effect.Effect<void>;
  }
>()("@houston-app/cli/process/memoryPressureWatch/PressureStopReporter") {}

/** The sampling loop reads /proc pressure, so only Linux starts it. */
export function startsMemoryPressureLoop(platform: NodeJS.Platform): boolean {
  return platform === "linux";
}

export interface MemoryPressureWatchShape {
  /** One sample: reads the sources and stops a scope when the episode says so. */
  readonly sample: Effect.Effect<void>;
  /** The 5 s loop the layer forks. */
  readonly run: Effect.Effect<never>;
}

/**
 * Stops the largest eligible agent scope once both the host and the agents slice stay above
 * 10% `some avg10` with free memory below a tenth of RAM for 60 s. An idle scope is preferred
 * over a running one, so a stop loses as little work as possible. The switch is read at each
 * sample, so turning it off stops the watcher without a restart.
 */
export const make = Effect.fn("make")(function* (options: {
  readonly enabled: Effect.Effect<boolean>;
  readonly runningTurn: (threadId: string) => Effect.Effect<boolean>;
  readonly postNotice: (input: {
    readonly threadId: string;
    readonly stop: AgentMemoryPressureStop;
  }) => Effect.Effect<void>;
}) {
  const source = yield* HostPressureSource;
  const agentScope = yield* AgentScope;
  const episode = yield* Ref.make<MemoryPressureEpisodeState>(initialMemoryPressureEpisode);

  const sample = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (!(yield* options.enabled)) {
      yield* Ref.set(episode, initialMemoryPressureEpisode);
      return;
    }
    const host = yield* source.read;
    const reading: MemoryPressureSample = {
      ...host,
      sliceSomeAvg10: yield* agentScope.slicePressure,
    };
    const { state, step } = stepMemoryPressureEpisode(yield* Ref.get(episode), reading, nowMs);
    if (step !== "stop") {
      yield* Ref.set(episode, state);
      return;
    }
    const candidates: Array<MemoryPressureCandidate> = [];
    for (const candidate of yield* agentScope.pressureCandidates) {
      // Only an eligible scope can lose a victim race, so a terminal or shared server never
      // costs a projection read.
      const runningTurn = isMemoryPressureEligible(candidate)
        ? yield* options.runningTurn(candidate.threadIds[0] ?? "")
        : true;
      candidates.push({ ...candidate, runningTurn });
    }
    const victim = selectMemoryPressureVictim(candidates);
    if (victim === undefined) {
      yield* Ref.set(episode, afterMemoryPressureNoVictim(state));
      return;
    }
    const measurePercent = memoryPressureMeasurePercent(reading);
    const stopCount = state.stops + 1;
    const stop: AgentMemoryPressureStop = {
      unit: victim.unit,
      measurePercent,
      thresholdPercent: MEMORY_PRESSURE_THRESHOLD_PERCENT,
    };
    const stopped = yield* agentScope.stopForPressure({ ...stop, stopCount });
    if (stopped) {
      yield* Effect.logWarning("Agent scope was stopped for machine memory pressure", {
        unit: victim.unit,
        measurePercent,
        thresholdPercent: MEMORY_PRESSURE_THRESHOLD_PERCENT,
        stopCount,
      });
      yield* Effect.forEach(
        victim.threadIds,
        (threadId) => options.postNotice({ threadId, stop }),
        { discard: true },
      );
    }
    yield* Ref.set(
      episode,
      stopped ? afterMemoryPressureStop(state, nowMs) : afterMemoryPressureRetry(state),
    );
  });

  const run: Effect.Effect<never> = Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(MEMORY_PRESSURE_SAMPLE_INTERVAL_MS);
      yield* sample;
    }
  });
  return { sample, run };
});

export class MemoryPressureWatch extends Context.Service<
  MemoryPressureWatch,
  MemoryPressureWatchShape
>()("@houston-app/cli/process/memoryPressureWatch") {}

export const layer = Layer.effect(
  MemoryPressureWatch,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const platform = yield* HostProcess.Platform;
    const reporter = yield* PressureStopReporter;
    const watch = yield* make({
      enabled: settings.getSettings.pipe(
        Effect.map((current) => current.agentMemoryPressureStop === "auto"),
        Effect.orElseSucceed(() => false),
      ),
      runningTurn: reporter.runningTurn,
      postNotice: reporter.postNotice,
    });
    // Windows has no /proc pressure files; the row reports the named refusal instead.
    if (startsMemoryPressureLoop(platform)) yield* forkParked(watch.run);
    return watch;
  }),
);
