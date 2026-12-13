import type { AgentScopePressureCandidate } from "@houston-app/shared/AgentScope";

import { MEMORY_PRESSURE_STOP_SECONDS } from "@houston-app/shared/AgentScope";

/** One sample of the host's and the agents slice's pressure, and the machine's free memory. */
export interface MemoryPressureSample {
  readonly hostSomeAvg10: number | undefined;
  readonly sliceSomeAvg10: number | undefined;
  readonly memAvailableBytes: number | undefined;
  readonly memTotalBytes: number | undefined;
}

export const MEMORY_PRESSURE_SAMPLE_INTERVAL_MS = 5_000;
export const MEMORY_PRESSURE_THRESHOLD_PERCENT = 10;
export const MEMORY_PRESSURE_DURATION_MS = MEMORY_PRESSURE_STOP_SECONDS * 1_000;
/** After one stop, reclaim gets a minute before the next scope is taken. */
export const MEMORY_PRESSURE_STOP_COOLDOWN_MS = 60_000;
/** A stop can lose work; an episode takes at most this many scopes. */
export const MEMORY_PRESSURE_MAX_STOPS_PER_EPISODE = 3;
/** Five minutes below the threshold ends the episode and forgives its budget. */
export const MEMORY_PRESSURE_EPISODE_END_MS = 5 * 60_000;
/** A scope below this frees too little to justify a kill. */
export const MEMORY_PRESSURE_MIN_VICTIM_BYTES = 512 * 1024 ** 2;

const SOME_AVG10 = /\bsome\s+avg10=([0-9]+(?:\.[0-9]+)?)/;

/** `some avg10` from a PSI file, as a percentage; undefined when the file is absent or malformed. */
export function parseSomeAvg10(text: string): number | undefined {
  const match = SOME_AVG10.exec(text);
  if (match === null) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** One /proc/meminfo field in bytes (the kernel reports kB); undefined when absent or malformed. */
export function parseMeminfoBytes(text: string, field: string): number | undefined {
  const match = new RegExp(`^${field}:\\s+(\\d+)\\s+kB$`, "m").exec(text);
  if (match === null) return undefined;
  const kiloBytes = Number(match[1]);
  return Number.isSafeInteger(kiloBytes) ? kiloBytes * 1024 : undefined;
}

/**
 * The stop's trigger: both PSI files at or above the threshold AND free memory below a tenth of
 * RAM. The host's `some` includes the agents' stalls, so one scope reclaiming at its own limit
 * raises both PSI figures; only the free-memory floor tells that from a machine shortage.
 */
export function isMemoryPressureHigh(sample: MemoryPressureSample): boolean {
  const { hostSomeAvg10, sliceSomeAvg10, memAvailableBytes, memTotalBytes } = sample;
  if (
    hostSomeAvg10 === undefined ||
    sliceSomeAvg10 === undefined ||
    memAvailableBytes === undefined ||
    memTotalBytes === undefined ||
    memTotalBytes <= 0
  ) {
    return false;
  }
  return (
    hostSomeAvg10 >= MEMORY_PRESSURE_THRESHOLD_PERCENT &&
    sliceSomeAvg10 >= MEMORY_PRESSURE_THRESHOLD_PERCENT &&
    memAvailableBytes < memTotalBytes * (MEMORY_PRESSURE_THRESHOLD_PERCENT / 100)
  );
}

/** Both PSI figures below the threshold; the free-memory floor alone does not keep an episode open. */
export function isMemoryPressureCalm(sample: MemoryPressureSample): boolean {
  return (
    (sample.hostSomeAvg10 ?? 0) < MEMORY_PRESSURE_THRESHOLD_PERCENT &&
    (sample.sliceSomeAvg10 ?? 0) < MEMORY_PRESSURE_THRESHOLD_PERCENT
  );
}

/** What one episode remembers between samples. */
export interface MemoryPressureEpisodeState {
  /** Consecutive samples above the trigger; the 60 s window is counted in samples, so a
   * suspend or a stalled event loop cannot bridge it with two far-apart readings. */
  readonly highSamples: number;
  /** First sample of the current run below both PSI thresholds, for the episode's end. */
  readonly calmSinceMs: number | undefined;
  readonly lastStopMs: number | undefined;
  readonly stops: number;
}

/** Samples in one 60 s window: the sample at 0 s plus one every 5 s through 60 s. */
export const MEMORY_PRESSURE_WINDOW_SAMPLES =
  MEMORY_PRESSURE_DURATION_MS / MEMORY_PRESSURE_SAMPLE_INTERVAL_MS + 1;

export const initialMemoryPressureEpisode: MemoryPressureEpisodeState = {
  highSamples: 0,
  calmSinceMs: undefined,
  lastStopMs: undefined,
  stops: 0,
};

export type MemoryPressureStep = "idle" | "pending" | "stop";

/** Advances the episode by one sample: the 60 s rule, the cooldown, the budget and the end. */
export function stepMemoryPressureEpisode(
  state: MemoryPressureEpisodeState,
  sample: MemoryPressureSample,
  nowMs: number,
): { readonly state: MemoryPressureEpisodeState; readonly step: MemoryPressureStep } {
  if (!isMemoryPressureHigh(sample)) {
    const calmSinceMs = isMemoryPressureCalm(sample) ? (state.calmSinceMs ?? nowMs) : undefined;
    const ended =
      calmSinceMs !== undefined && nowMs - calmSinceMs >= MEMORY_PRESSURE_EPISODE_END_MS;
    return {
      state: ended ? initialMemoryPressureEpisode : { ...state, highSamples: 0, calmSinceMs },
      step: "idle",
    };
  }
  const highSamples = state.highSamples + 1;
  const cooledDown =
    state.lastStopMs === undefined || nowMs - state.lastStopMs >= MEMORY_PRESSURE_STOP_COOLDOWN_MS;
  const due =
    highSamples >= MEMORY_PRESSURE_WINDOW_SAMPLES &&
    cooledDown &&
    state.stops < MEMORY_PRESSURE_MAX_STOPS_PER_EPISODE;
  return {
    state: { ...state, highSamples, calmSinceMs: undefined },
    step: due ? "stop" : "pending",
  };
}

/** One scope was stopped: start the next 60 s window and charge the episode's budget. */
export function afterMemoryPressureStop(
  state: MemoryPressureEpisodeState,
  nowMs: number,
): MemoryPressureEpisodeState {
  return { highSamples: 0, calmSinceMs: undefined, lastStopMs: nowMs, stops: state.stops + 1 };
}

/** The stop could not be made: wait out a cooldown without spending the budget. */
export function afterMemoryPressureRetry(
  state: MemoryPressureEpisodeState,
): MemoryPressureEpisodeState {
  return { ...state, highSamples: 0, calmSinceMs: undefined };
}

/** Nothing eligible: back to watching, and another 60 s must pass before the next attempt. */
export function afterMemoryPressureNoVictim(
  state: MemoryPressureEpisodeState,
): MemoryPressureEpisodeState {
  return { ...state, highSamples: 0 };
}

/**
 * One candidate with the activity of the thread it serves, so a stop can prefer the
 * scope that loses the least work.
 */
export interface MemoryPressureCandidate extends AgentScopePressureCandidate {
  /** Whether the thread it serves has a running turn. */
  readonly runningTurn: boolean;
}

/** The static rules a victim must pass, before any activity is read. */
export function isMemoryPressureEligible(candidate: AgentScopePressureCandidate): boolean {
  return (
    !candidate.memoryLimitNone &&
    candidate.threadIds.length === 1 &&
    candidate.reclaimableBytes >= MEMORY_PRESSURE_MIN_VICTIM_BYTES
  );
}

const largerCandidate = <A extends AgentScopePressureCandidate>(
  current: A | undefined,
  candidate: A,
): A =>
  current === undefined || candidate.reclaimableBytes > current.reclaimableBytes
    ? candidate
    : current;

/**
 * The victim: the largest eligible idle scope when one exists, otherwise the largest
 * eligible running scope. Page cache is ignored because a kill does not return it with
 * swap off.
 */
export function selectMemoryPressureVictim(
  candidates: ReadonlyArray<MemoryPressureCandidate>,
): MemoryPressureCandidate | undefined {
  let idle: MemoryPressureCandidate | undefined;
  let running: MemoryPressureCandidate | undefined;
  for (const candidate of candidates) {
    if (!isMemoryPressureEligible(candidate)) continue;
    if (candidate.runningTurn) running = largerCandidate(running, candidate);
    else idle = largerCandidate(idle, candidate);
  }
  return idle ?? running;
}

/** The figure the failure names: the host's machine-wide `some avg10`, rounded to a percent. */
export function memoryPressureMeasurePercent(sample: MemoryPressureSample): number {
  return Math.round(sample.hostSomeAvg10 ?? 0);
}
