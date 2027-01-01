// @effect-diagnostics nodeBuiltinImport:off - only node:perf_hooks exposes the event loop delay histogram, node:os the load average, node:diagnostics_channel the spawn timings, and a sample must not yield between its readings.
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePerfHooks from "node:perf_hooks";

import type { ServerEventLoopStall } from "@houston-app/contracts";
import { RotatingFileSink } from "@houston-app/shared/logging";
import {
  takeStatementTimings,
  type StatementTimings,
} from "@houston-app/shared/sqliteStatementTimings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as Metrics from "./Metrics.ts";

// Subtract the histogram's timer resolution; this can undercount stalls by up to RESOLUTION_MS.
// The histogram also wakes an idle process this often, so finer costs every install.
const RESOLUTION_MS = 250;
const STALL_THRESHOLD_MS = 2000;
// A late wake-up before a block counts as idle, so the idle part of a gap can exceed the resolution.
const IDLE_ALLOWANCE_MS = 1000;
const SAMPLE_INTERVAL = "30 seconds";
const STALL_LOG_MAX_BYTES = 256 * 1024;
// Long enough that users felt it. Shorter stalls stay in the log only.
const NOTICEABLE_STALL_MS = 5000;
// Clients show what they get, so an old stall must not explain a new drop.
const NOTICEABLE_STALL_MAX_AGE_MS = 5 * 60_000;

export class EventLoopMonitor extends Context.Reference<{
  /**
   * The latest stall of 5 s or more, if seen in the last 5 minutes. It samples
   * first, so a stall that ended just before a client reconnected is included.
   */
  readonly latestNoticeableStall: Effect.Effect<ServerEventLoopStall | undefined>;
}>("houston/observability/EventLoopMonitor", {
  // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
  defaultValue: () => ({ latestNoticeableStall: Effect.succeed(undefined) }),
}) {}

/** Delay in ns, active time in ms, CPU in µs. */
export interface EventLoopReadings {
  readonly delayMaxNs: number;
  readonly activeMs: number;
  readonly utilization: number;
  readonly usage: Pick<
    NodeJS.ResourceUsage,
    | "userCPUTime"
    | "systemCPUTime"
    | "majorPageFault"
    | "minorPageFault"
    | "involuntaryContextSwitches"
  >;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  /** CPU of the main thread alone in µs, undefined where the runtime cannot read it. */
  readonly threadUsage?: NodeJS.CpuUsage | undefined;
  /** Time in ms the main thread was ready to run but had no CPU. Linux only. */
  readonly threadWaitMs?: number | undefined;
  /** Wall time the readings cover. */
  readonly elapsedMs: number;
  /** One-minute load average, undefined on Windows. */
  readonly loadAverage: number | undefined;
  readonly cpuCount: number;
  /** What the main SQLite connection ran in the same window. */
  readonly sqlite?: StatementTimings | undefined;
  /** The child process whose launch held the main thread longest in the same window. */
  readonly slowestSpawn?: SpawnTiming | undefined;
  /** Every child process launched in the same window, absent when there was none. */
  readonly spawnTotals?: SpawnTotals | undefined;
}

export type SpawnLabel = "claude" | "git" | "env" | "shell" | "other";

export interface SpawnTiming {
  readonly label: SpawnLabel;
  readonly durationMs: number;
}

export interface SpawnTotals {
  readonly count: number;
  /** Synchronous launch time of all of them. */
  readonly totalMs: number;
}

const SHELLS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "dash",
  "zsh",
  "fish",
  "cmd",
  "powershell",
  "pwsh",
]);
const EXE_SUFFIX = /\.exe$/;

/** A fixed word for the launched executable, so the log never holds a path. */
export const spawnLabel = (file: string): SpawnLabel => {
  const path = file.toLowerCase().replaceAll("\\", "/");
  const name = path.slice(path.lastIndexOf("/") + 1).replace(EXE_SUFFIX, "");
  // The native installer's executables are named after their version.
  if (name === "claude" || path.includes("/claude/versions/")) return "claude";
  if (name === "git" || name === "env") return name;
  return SHELLS.has(name) ? "shell" : "other";
};

// Node publishes these around the synchronous part of `spawn`, `exec` and `execFile`; the
// `*Sync` calls are not covered. Where a runtime has no such channels nothing is published.
const watchSpawns = Effect.acquireRelease(
  Effect.sync(() => {
    let current: { readonly label: SpawnLabel; readonly startedAt: number } | undefined;
    let slowest: SpawnTiming | undefined;
    let count = 0;
    let totalMs = 0;
    const onStart = (message: unknown) => {
      const file = (message as { options?: { file?: unknown } }).options?.file;
      current = {
        label: typeof file === "string" ? spawnLabel(file) : "other",
        startedAt: NodePerfHooks.performance.now(),
      };
    };
    // A failed launch publishes `error` in place of `end`, after holding the thread as long.
    const onDone = () => {
      if (current === undefined) return;
      const durationMs = NodePerfHooks.performance.now() - current.startedAt;
      count += 1;
      totalMs += durationMs;
      if (slowest === undefined || durationMs > slowest.durationMs) {
        slowest = { label: current.label, durationMs };
      }
      current = undefined;
    };
    const subscriptions = [
      ["tracing:child_process.spawn:start", onStart],
      ["tracing:child_process.spawn:end", onDone],
      ["tracing:child_process.spawn:error", onDone],
    ] as const;
    for (const [name, listener] of subscriptions) {
      NodeDiagnosticsChannel.subscribe(name, listener);
    }
    return {
      take: () => {
        const taken = {
          slowestSpawn: slowest,
          spawnTotals: count === 0 ? undefined : { count, totalMs },
        };
        slowest = undefined;
        count = 0;
        totalMs = 0;
        return taken;
      },
      unsubscribe: () => {
        for (const [name, listener] of subscriptions) {
          NodeDiagnosticsChannel.unsubscribe(name, listener);
        }
      },
    };
  }),
  (watch) => Effect.sync(watch.unsubscribe),
);

// Missing before Node 22.19 and 23.9, and it throws on a platform libuv cannot read it on.
const readThreadCpuUsage = (): NodeJS.CpuUsage | undefined => {
  try {
    return process.threadCpuUsage?.();
  } catch {
    return undefined;
  }
};

// Time on CPU, time waiting for one, timeslices; the times in ns.
const SCHEDSTAT_LINE = /^\d+ (\d+) \d+\s*$/;

/** The run-queue wait in ns from a `schedstat` line. */
export const parseSchedstatWaitNs = (line: string): number | undefined => {
  const wait = SCHEDSTAT_LINE.exec(line)?.[1];
  return wait === undefined ? undefined : Number(wait);
};

// Linux only. The file covers the main thread alone, and a kernel can be built without it.
const readThreadWaitNs = (): number | undefined => {
  try {
    return parseSchedstatWaitNs(NodeFS.readFileSync("/proc/self/schedstat", "utf8"));
  } catch {
    return undefined;
  }
};

// Node skips the first gap after a reset, so a stall right at a sample boundary can be missed.
export const makeNodeSampler = Effect.gen(function* () {
  const histogram = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const histogram = NodePerfHooks.monitorEventLoopDelay({ resolution: RESOLUTION_MS });
      histogram.enable();
      return histogram;
    }),
    (histogram) => Effect.sync(() => histogram.disable()),
  );
  const spawns = yield* watchSpawns;
  let elu = NodePerfHooks.performance.eventLoopUtilization();
  let usage = process.resourceUsage();
  let threadUsage = readThreadCpuUsage();
  let threadWaitNs = readThreadWaitNs();
  let sampledAt = NodePerfHooks.performance.now();

  return Effect.sync(() => {
    const nextElu = NodePerfHooks.performance.eventLoopUtilization();
    const nextUsage = process.resourceUsage();
    const nextThreadUsage = readThreadCpuUsage();
    const nextThreadWaitNs = readThreadWaitNs();
    const nextSampledAt = NodePerfHooks.performance.now();
    const memory = process.memoryUsage();
    const loop = NodePerfHooks.performance.eventLoopUtilization(nextElu, elu);
    const readings: EventLoopReadings = {
      delayMaxNs: histogram.max,
      activeMs: loop.active,
      utilization: loop.utilization,
      usage: {
        userCPUTime: nextUsage.userCPUTime - usage.userCPUTime,
        systemCPUTime: nextUsage.systemCPUTime - usage.systemCPUTime,
        majorPageFault: nextUsage.majorPageFault - usage.majorPageFault,
        minorPageFault: nextUsage.minorPageFault - usage.minorPageFault,
        involuntaryContextSwitches:
          nextUsage.involuntaryContextSwitches - usage.involuntaryContextSwitches,
      },
      threadUsage:
        threadUsage === undefined || nextThreadUsage === undefined
          ? undefined
          : {
              user: nextThreadUsage.user - threadUsage.user,
              system: nextThreadUsage.system - threadUsage.system,
            },
      threadWaitMs:
        threadWaitNs === undefined || nextThreadWaitNs === undefined
          ? undefined
          : (nextThreadWaitNs - threadWaitNs) / 1e6,
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      elapsedMs: nextSampledAt - sampledAt,
      // Windows has no load average and reports 0, which a running process never sees elsewhere.
      loadAverage: NodeOS.loadavg()[0] || undefined,
      cpuCount: NodeOS.availableParallelism(),
      sqlite: takeStatementTimings(),
      ...spawns.take(),
    };
    histogram.reset();
    elu = nextElu;
    usage = nextUsage;
    threadUsage = nextThreadUsage;
    threadWaitNs = nextThreadWaitNs;
    sampledAt = nextSampledAt;
    return readings;
  });
});

export const stallMs = ({ delayMaxNs, activeMs }: EventLoopReadings) => {
  const gapMs = Math.round(delayMaxNs / 1e6);
  // libuv clocks run during macOS/Windows sleep; idle poll time distinguishes it from stalls.
  // The whole gap meets the threshold, so the undercount does not hide a stall just over it.
  if (gapMs <= STALL_THRESHOLD_MS || activeMs < gapMs - IDLE_ALLOWANCE_MS) return undefined;
  return gapMs - RESOLUTION_MS;
};

// Untraced: it runs inside every 30-second tick, which already has the monitor's own span.
const recordGauges = Effect.fnUntraced(function* (readings: EventLoopReadings) {
  const cpuMs = (readings.usage.userCPUTime + readings.usage.systemCPUTime) / 1000;
  yield* Metric.update(Metrics.serverResidentBytes, readings.rssBytes);
  yield* Metric.update(Metrics.serverHeapUsedBytes, readings.heapUsedBytes);
  yield* Metric.update(Metrics.serverEventLoopUtilization, readings.utilization);
  yield* Metric.update(
    Metrics.serverEventLoopDelayMax,
    Math.max(0, Math.round(readings.delayMaxNs / 1e6) - RESOLUTION_MS),
  );
  if (readings.elapsedMs > 0) {
    yield* Metric.update(Metrics.serverCpuUtilization, cpuMs / readings.elapsedMs);
  }
});

// Local stall log only: the slowest statement of the window is what a SQLite stall looks like,
// and a window with many fast statements shows a burst. Labels carry no values or paths.
const sqliteFields = (window: StatementTimings | undefined) => {
  if (window === undefined) return {};
  const { statements, statementMs, slowest } = window;
  return {
    sqliteStatements: statements,
    sqliteStatementMs: Math.round(statementMs),
    ...(slowest === undefined
      ? {}
      : {
          sqliteSlowestMs: Math.round(slowest.durationMs),
          sqliteSlowestLabel: slowest.label,
          ...(slowest.span === undefined ? {} : { sqliteSlowestSpan: slowest.span }),
          ...(slowest.traceId === undefined ? {} : { sqliteSlowestTraceId: slowest.traceId }),
          ...(slowest.spanId === undefined ? {} : { sqliteSlowestSpanId: slowest.spanId }),
        }),
  };
};

// The total shows a run of short launches that no single one would.
const spawnFields = ({ slowestSpawn, spawnTotals }: EventLoopReadings) => ({
  ...(spawnTotals === undefined
    ? {}
    : { spawnCount: spawnTotals.count, spawnTotalMs: Math.round(spawnTotals.totalMs) }),
  ...(slowestSpawn === undefined
    ? {}
    : {
        spawnSlowestMs: Math.round(slowestSpawn.durationMs),
        spawnSlowestLabel: slowestSpawn.label,
      }),
});

const encodeStallLine = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export interface StallLogOptions {
  readonly filePath: string;
  readonly maxBytes: number;
}

export const layerWith = (
  makeSampler: Effect.Effect<Effect.Effect<EventLoopReadings>, never, Scope.Scope>,
  stallLog: StallLogOptions,
) =>
  Layer.effect(
    EventLoopMonitor,
    Effect.gen(function* () {
      const sample = yield* makeSampler;
      // Clients sample on connect as well as the timer, and the sampler resets shared state.
      const sampling = yield* Semaphore.make(1);
      const warmedUp = yield* Ref.make(false);
      const latestNoticeableStall = yield* Ref.make<
        { readonly stall: ServerEventLoopStall; readonly detectedAtMs: number } | undefined
      >(undefined);
      const stallSink = yield* Effect.try(
        () =>
          new RotatingFileSink({
            filePath: stallLog.filePath,
            maxBytes: stallLog.maxBytes,
            maxFiles: 1,
            throwOnError: true,
          }),
      ).pipe(
        Effect.catch(() =>
          Effect.logWarning("event loop stall log unavailable", {
            filePath: stallLog.filePath,
          }).pipe(Effect.as(undefined)),
        ),
      );
      const tick = Effect.gen(function* () {
        const readings = yield* sample;
        yield* recordGauges(readings);
        const delayMaxMs = stallMs(readings);
        if (delayMaxMs === undefined) return;
        const { utilization, usage, threadUsage, threadWaitMs, rssBytes, loadAverage, cpuCount } =
          readings;
        const now = yield* DateTime.now;
        const detectedAt = DateTime.formatIso(now);
        if (delayMaxMs >= NOTICEABLE_STALL_MS) {
          yield* Ref.set(latestNoticeableStall, {
            detectedAtMs: DateTime.toEpochMillis(now),
            stall: {
              detectedAt,
              durationMs: delayMaxMs,
              ...(loadAverage === undefined
                ? {}
                : { loadAverage: Math.round(loadAverage * 10) / 10 }),
              cpuCount,
            },
          });
        }
        const attributes = {
          delayMaxMs,
          utilization: Math.round(utilization * 100) / 100,
          cpuUserMs: Math.round(usage.userCPUTime / 1000),
          cpuSystemMs: Math.round(usage.systemCPUTime / 1000),
          // The totals above count every thread; these say whether the loop's own was running.
          ...(threadUsage === undefined
            ? {}
            : {
                threadCpuUserMs: Math.round(threadUsage.user / 1000),
                threadCpuSystemMs: Math.round(threadUsage.system / 1000),
              }),
          // Active time beyond CPU and this wait is time spent blocked, at least: the wait also
          // counts late wake-ups from idle, which active time leaves out.
          activeMs: Math.round(readings.activeMs),
          ...(threadWaitMs === undefined ? {} : { threadWaitMs: Math.round(threadWaitMs) }),
          majorPageFaults: usage.majorPageFault,
          minorPageFaults: usage.minorPageFault,
          involuntaryContextSwitches: usage.involuntaryContextSwitches,
          rssMb: Math.round(rssBytes / 1024 / 1024),
        };
        yield* Effect.logWarning(`event loop stalled for ${delayMaxMs} ms`).pipe(
          Effect.withSpan("server.eventLoop.stall", { root: true, level: "Warn", attributes }),
        );
        if (stallSink !== undefined) {
          yield* encodeStallLine({
            time: detectedAt,
            ...attributes,
            ...sqliteFields(readings.sqlite),
            ...spawnFields(readings),
          }).pipe(
            Effect.flatMap((line) => Effect.try(() => stallSink.write(`${line}\n`))),
            Effect.catch(() =>
              Effect.logWarning("event loop stall log write failed", {
                filePath: stallLog.filePath,
              }),
            ),
          );
        }
      }).pipe(sampling.withPermits(1));
      const wait = Effect.sleep(SAMPLE_INTERVAL);
      // The first sample includes migrations and bootstrap; skip expected startup stalls.
      yield* wait.pipe(
        Effect.andThen(sampling.withPermits(1)(sample)),
        Effect.andThen(Ref.set(warmedUp, true)),
        Effect.andThen(wait.pipe(Effect.andThen(tick), Effect.forever)),
        Effect.forkScoped,
      );

      return EventLoopMonitor.of({
        latestNoticeableStall: Effect.gen(function* () {
          if (yield* Ref.get(warmedUp)) yield* tick;
          const latest = yield* Ref.get(latestNoticeableStall);
          if (latest === undefined) return undefined;
          const ageMs = DateTime.toEpochMillis(yield* DateTime.now) - latest.detectedAtMs;
          return ageMs <= NOTICEABLE_STALL_MAX_AGE_MS ? latest.stall : undefined;
        }),
      });
    }),
  );

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const { serverTracePath } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layerWith(makeNodeSampler, {
      filePath: path.join(path.dirname(serverTracePath), "event-loop-stalls.ndjson"),
      maxBytes: STALL_LOG_MAX_BYTES,
    });
  }),
);
