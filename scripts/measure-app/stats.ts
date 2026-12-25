/** Parsing and statistics behind `scripts/measure-app.ts`. Covered by `scripts/measure-app.test.mjs`. */

import { quantile } from "../../apps/server/scripts/db-load/stats.ts";

export interface SampleSummary {
  readonly n: number;
  readonly median: number;
  readonly p95: number;
  readonly max: number;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function summarizeSamples(values: ReadonlyArray<number>): SampleSummary {
  if (values.length === 0) throw new Error("no samples to summarize");
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    median: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    max: round(sorted.at(-1)!),
  };
}

export interface ProcStat {
  readonly pid: number;
  readonly ppid: number;
  /** utime + stime, in clock ticks, of the process's own threads. */
  readonly ticks: number;
}

/** One `/proc/<pid>/stat` line. The name may hold spaces and parentheses, so split after it. */
export function parseProcStat(raw: string): ProcStat | undefined {
  const close = raw.lastIndexOf(")");
  const pid = Number.parseInt(raw, 10);
  const fields = raw
    .slice(close + 2)
    .trim()
    .split(/\s+/u);
  const ppid = Number(fields[1]);
  const ticks = Number(fields[11]) + Number(fields[12]);
  if (close < 0 || !Number.isInteger(pid) || !Number.isFinite(ppid) || !Number.isFinite(ticks)) {
    return undefined;
  }
  return { pid, ppid, ticks };
}

/** PSS plus swap of a renderer's mappings in MB, by what each one holds. */
export interface MappingMegabytes {
  /** `[anon:v8]`: Blink's heap, where the DOM and layout objects live. */
  readonly domAndLayout: number;
  /** `[anon:v8-sandbox]`: the JavaScript heap, array buffers and wasm. */
  readonly javascriptAndBuffers: number;
  /** `[anon:v8]` that is executable. */
  readonly compiledCode: number;
  readonly partitionAlloc: number;
  readonly files: number;
  readonly other: number;
  readonly total: number;
}

function mappingKind(permissions: string, name: string): keyof MappingMegabytes {
  if (name === "[anon:v8]") return permissions.includes("x") ? "compiledCode" : "domAndLayout";
  if (name === "[anon:v8-sandbox]") return "javascriptAndBuffers";
  if (name === "[anon:partition_alloc]") return "partitionAlloc";
  return name.startsWith("/") ? "files" : "other";
}

/** The text of `/proc/<pid>/smaps`. */
export function parseSmaps(raw: string): MappingMegabytes {
  const kilobytes = {
    domAndLayout: 0,
    javascriptAndBuffers: 0,
    compiledCode: 0,
    partitionAlloc: 0,
    files: 0,
    other: 0,
    total: 0,
  };
  let kind: keyof MappingMegabytes = "other";
  for (const line of raw.split("\n")) {
    const mapping = /^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$/u.exec(line);
    if (mapping) {
      kind = mappingKind(mapping[1]!, mapping[2]!);
      continue;
    }
    const counted = /^(?:Pss|SwapPss):\s+(\d+) kB/u.exec(line);
    if (!counted) continue;
    kilobytes[kind] += Number(counted[1]);
    kilobytes.total += Number(counted[1]);
  }
  return Object.fromEntries(
    Object.entries(kilobytes).map(([key, value]) => [key, round(value / 1024)]),
  ) as unknown as MappingMegabytes;
}

export interface NodeCounts {
  /** Every DOM node the renderer process holds, in the document or not. */
  readonly nodesAlive: number;
  readonly nodesInDocument: number;
}

/**
 * How many more nodes the document does not explain at `after` than at `before`, for each
 * 1,000 items streamed between them.
 */
export function unexplainedNodesPer1000Items(
  before: NodeCounts,
  after: NodeCounts,
  items: number,
): number {
  if (items <= 0) throw new Error("no items were streamed");
  const unexplained = (counts: NodeCounts) => counts.nodesAlive - counts.nodesInDocument;
  return Math.round(((unexplained(after) - unexplained(before)) * 1000) / items);
}

export interface TickReading {
  readonly atMs: number;
  readonly ticks: number;
}

/** Linux reports process times to user space in USER_HZ, which is 100 on every supported arch. */
const TICKS_PER_SECOND = 100;

/** Percent of one core in each interval between consecutive readings of one process. */
export function cpuPercentSamples(readings: ReadonlyArray<TickReading>): number[] {
  const samples: number[] = [];
  for (let index = 1; index < readings.length; index += 1) {
    const seconds = (readings[index]!.atMs - readings[index - 1]!.atMs) / 1000;
    if (seconds <= 0) continue;
    const used = (readings[index]!.ticks - readings[index - 1]!.ticks) / TICKS_PER_SECOND;
    samples.push((used / seconds) * 100);
  }
  return samples;
}

/** Median CPU of each quarter of the window: a turn that costs more as it grows climbs. */
export function cpuMedianByQuarter(readings: ReadonlyArray<TickReading>): number[] {
  // The first second is the ramp-up.
  const samples = cpuPercentSamples(readings.slice(1));
  const edge = (quarter: number) => Math.floor((quarter * samples.length) / 4);
  return [0, 1, 2, 3]
    .map((quarter) => samples.slice(edge(quarter), edge(quarter + 1)))
    .filter((part) => part.length > 0)
    .map((part) => summarizeSamples(part).median);
}

/** Event Timing never reports an event faster than this, the smallest threshold it accepts. */
export const EVENT_TIMING_FLOOR_MS = 16;

export interface EventTimingSummary {
  readonly keys: number;
  /** Keys slow enough for Event Timing to report. */
  readonly reported: number;
  /** A median or p95 that fell on an unreported key reads as the floor: an upper bound. */
  readonly median: number;
  readonly p95: number;
  readonly p95AtFloor: boolean;
  readonly max: number;
}

/**
 * Percentiles over all keys sent, not only the reported ones: an unreported key was faster
 * than the floor, so it ranks below every reported duration.
 */
export function summarizeEventTiming(
  durations: ReadonlyArray<number>,
  keys: number,
): EventTimingSummary {
  if (keys <= 0 || durations.length > keys) {
    throw new Error(`Event Timing reported ${durations.length} of ${keys} keys`);
  }
  const all = [
    ...Array.from({ length: keys - durations.length }, () => 0),
    ...[...durations].sort((a, b) => a - b),
  ];
  const atLeastFloor = (value: number) => round(Math.max(value, EVENT_TIMING_FLOOR_MS));
  return {
    keys,
    reported: durations.length,
    median: atLeastFloor(quantile(all, 0.5)),
    p95: atLeastFloor(quantile(all, 0.95)),
    p95AtFloor: quantile(all, 0.95) < EVENT_TIMING_FLOOR_MS,
    max: atLeastFloor(all.at(-1)!),
  };
}

/** One `/sys/class/power_supply` entry; an attribute that could not be read is undefined. */
export interface PowerSupply {
  readonly type: string | undefined;
  readonly online: string | undefined;
  readonly status: string | undefined;
  /** "Device" is a peripheral's own battery, such as a mouse's, which does not power the machine. */
  readonly scope: string | undefined;
}

export type PowerSource = "mains" | "battery" | null;

/**
 * What powers the machine, or null when that cannot be told. A machine with no battery of its
 * own is on mains. Otherwise any adapter that is online wins over the battery's status.
 */
export function powerSource(supplies: ReadonlyArray<PowerSupply> | undefined): PowerSource {
  if (supplies === undefined) return null;
  const own = supplies.filter((supply) => supply.scope !== "Device");
  if (own.length > 0 && own.every((supply) => supply.type === undefined)) return null;
  const batteries = own.filter((supply) => supply.type === "Battery");
  if (batteries.length === 0) return "mains";
  const adapters = own.filter((supply) => supply.type !== "Battery" && supply.online !== undefined);
  // 1 is a fixed supply and 2 a programmable one (USB PD); only 0 is offline.
  if (adapters.some((supply) => supply.online !== "0")) return "mains";
  // Some firmware leaves an adapter's `online` stale; a battery that charges has external power.
  if (batteries.some((supply) => supply.status === "Charging")) return "mains";
  if (adapters.length > 0) return "battery";
  if (batteries.some((supply) => supply.status === "Discharging")) return "battery";
  const charged = ["Full", "Not charging"];
  return batteries.some((supply) => charged.includes(supply.status ?? "")) ? "mains" : null;
}
