// @effect-diagnostics nodeBuiltinImport:off - synchronous /proc reads; the FileSystem service only reads through the thread pool.
import type {
  HoustonThreadMemoryMachine,
  HoustonThreadMemorySample,
  HoustonThreadMemoryThread,
  HoustonThreadMemoryUnreadable,
  ThreadId,
} from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import * as ServerConfig from "../../config.ts";
import { ownedAgentSlice, parseProcStat } from "../../process/agentScope.ts";

const MEM_TOTAL = /^MemTotal:\s+(\d+)\s+kB$/m;
const MEM_AVAILABLE = /^MemAvailable:\s+(\d+)\s+kB$/m;
const VM_RSS = /^VmRSS:\s+(\d+)\s+kB$/m;
const THREAD_ENV_PREFIX = Buffer.from("HOUSTON_THREAD_ID=");
const NUMERIC = /^\d+$/;
const SAMPLE_INTERVAL = "5 seconds";
/** Processes read between event loop yields: a `/proc` read costs tens of microseconds, so a slice stays at a few milliseconds. */
const PROCESSES_PER_SLICE = 64;
/** Starting size of the shared read buffer: fits any `stat` or `status`; a longer file grows it. */
const PROC_BUFFER_BYTES = 8192;

/**
 * Synchronous `/proc` access. These files live in memory, and an asynchronous read costs several
 * thread pool round trips for each of them.
 */
export interface ProcReader {
  readonly list: () => ReadonlyArray<string> | null;
  /** The returned bytes are only valid until the next read. */
  readonly read: (path: string) => Buffer | null;
}

/**
 * Reads into one reused buffer. `/proc` files report no size, so `readFileSync` would allocate
 * 64 KiB for each and leave the garbage collector to pause the event loop.
 */
export function makeProcReader(): ProcReader {
  let buffer = Buffer.allocUnsafe(PROC_BUFFER_BYTES);
  return {
    list: () => {
      try {
        return NodeFS.readdirSync("/proc");
      } catch {
        return null;
      }
    },
    read: (path) => {
      let file: number | undefined;
      try {
        file = NodeFS.openSync(path, "r");
        let length = 0;
        for (;;) {
          const read = NodeFS.readSync(file, buffer, length, buffer.length - length, null);
          if (read === 0) return buffer.subarray(0, length);
          length += read;
          if (length === buffer.length) {
            const grown = Buffer.allocUnsafe(buffer.length * 2);
            buffer.copy(grown);
            buffer.fill(0);
            buffer = grown;
          }
        }
      } catch {
        return null;
      } finally {
        if (file !== undefined) NodeFS.closeSync(file);
      }
    },
  };
}

export const ProcReader = Context.Reference<ProcReader>(
  "@houston-app/cli/houston/memory/ThreadMemory/ProcReader",
  { defaultValue: makeProcReader },
);

/** The thread marker of one process, kept while the same process (by start time) stays alive. */
export interface CachedThreadId {
  readonly startTime: number;
  readonly threadId: string | null;
}

export interface MemoryProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly startTime: number;
  readonly residentBytes: number;
  readonly threadId: string | null;
}

export interface MachineReading {
  readonly totalBytes: number;
  readonly availableBytes: number;
}

export interface CgroupLimit {
  readonly maxBytes: number;
  readonly currentBytes: number;
}

export function parseMeminfo(text: string): MachineReading | null {
  const total = MEM_TOTAL.exec(text)?.[1];
  const available = MEM_AVAILABLE.exec(text)?.[1];
  if (total === undefined || available === undefined) return null;
  const totalBytes = Number(total) * 1024;
  const availableBytes = Number(available) * 1024;
  if (!Number.isSafeInteger(totalBytes) || !Number.isSafeInteger(availableBytes)) return null;
  return { totalBytes, availableBytes };
}

export function parseVmRssBytes(status: string): number | null {
  const value = VM_RSS.exec(status)?.[1];
  if (value === undefined) return null;
  const bytes = Number(value) * 1024;
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/**
 * `HOUSTON_THREAD_ID` from a `/proc/<pid>/environ` body, whose entries are NUL-separated. Only the
 * id is decoded, so the returned string never keeps the rest of the environment alive.
 */
export function parseThreadIdFromEnviron(environ: Buffer): string | null {
  let start = 0;
  while (start < environ.length) {
    const separator = environ.indexOf(0, start);
    const end = separator < 0 ? environ.length : separator;
    const valueStart = start + THREAD_ENV_PREFIX.length;
    if (valueStart <= end && environ.subarray(start, valueStart).equals(THREAD_ENV_PREFIX)) {
      return valueStart < end ? environ.toString("utf8", valueStart, end) : null;
    }
    start = end + 1;
  }
  return null;
}

export function machineReading(
  totalBytes: number,
  availableBytes: number,
): HoustonThreadMemoryMachine {
  const total = Math.max(0, Math.floor(totalBytes));
  const available = Math.min(total, Math.max(0, Math.floor(availableBytes)));
  return {
    totalBytes: total,
    availableBytes: available,
    usedBytes: total - available,
    leftPercent: total > 0 ? Math.max(0, Math.min(100, Math.round((available / total) * 100))) : 0,
  };
}

/**
 * Sums the RSS of the process trees owned by `threadIds`. A process belongs to the nearest ancestor
 * that carries a thread marker, so a shared tree is counted once and never against two threads.
 */
export function sumThreadProcesses(
  processes: ReadonlyArray<MemoryProcess>,
  threadIds: ReadonlyArray<string>,
): HoustonThreadMemoryThread | null {
  const wanted = new Set(threadIds);
  const byPid = new Map(processes.map((process) => [process.pid, process]));
  const owners = new Set<string>();
  let residentBytes = 0;

  const ownerOf = (process: MemoryProcess): string | null => {
    const seen = new Set<number>();
    let current: MemoryProcess | undefined = process;
    while (current !== undefined) {
      if (current.threadId !== null) return current.threadId;
      if (current.ppid <= 0 || seen.has(current.pid)) return null;
      seen.add(current.pid);
      current = byPid.get(current.ppid);
    }
    return null;
  };

  for (const process of processes) {
    const owner = ownerOf(process);
    if (owner === null || !wanted.has(owner)) continue;
    residentBytes += process.residentBytes;
    owners.add(owner);
  }

  if (owners.size === 0) return null;
  const target = threadIds[0];
  return {
    residentBytes,
    subagentCount: [...owners].filter((owner) => owner !== target).length,
  };
}

function descendantsOf(
  serverPid: number,
  stats: ReadonlyMap<number, { readonly ppid: number }>,
): ReadonlyArray<number> {
  const children = new Map<number, number[]>();
  for (const [pid, stat] of stats) {
    if (stat.ppid <= 0 || stat.ppid === pid) continue;
    const list = children.get(stat.ppid) ?? [];
    list.push(pid);
    children.set(stat.ppid, list);
  }
  const descendants: number[] = [];
  const queue = [...(children.get(serverPid) ?? [])];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    descendants.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return descendants;
}

const readOr = <A, E, R>(effect: Effect.Effect<A, E, R>, fallback: A): Effect.Effect<A, never, R> =>
  effect.pipe(Effect.orElseSucceed(() => fallback));

export const readLinuxProcesses = Effect.fn("ThreadMemory.readLinuxProcesses")(function* (
  proc: ProcReader,
  serverPid: number,
  threadIdCache: Map<number, CachedThreadId>,
) {
  const entries = proc.list();
  if (entries === null) return null;

  let processesRead = 0;
  const yieldBetweenSlices = () =>
    ++processesRead % PROCESSES_PER_SLICE === 0 ? Effect.yieldNow : Effect.void;

  const stats = new Map<number, { readonly ppid: number; readonly startTime: number }>();
  for (const entry of entries) {
    if (!NUMERIC.test(entry)) continue;
    const pid = Number(entry);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    yield* yieldBetweenSlices();
    const text = proc.read(`/proc/${pid}/stat`);
    const stat = text === null ? undefined : parseProcStat(text.toString("utf8"));
    if (stat === undefined) continue;
    stats.set(pid, { ppid: stat.ppid, startTime: stat.startTime });
  }

  const processes: MemoryProcess[] = [];
  const alive = new Set<number>();
  for (const pid of descendantsOf(serverPid, stats)) {
    const stat = stats.get(pid);
    if (stat === undefined) continue;
    yield* yieldBetweenSlices();
    const status = proc.read(`/proc/${pid}/status`);
    const residentBytes = status === null ? null : parseVmRssBytes(status.toString("utf8"));
    if (residentBytes === null) continue;

    let cached = threadIdCache.get(pid);
    if (cached === undefined || cached.startTime !== stat.startTime) {
      const environ = proc.read(`/proc/${pid}/environ`);
      cached = {
        startTime: stat.startTime,
        threadId: environ === null ? null : parseThreadIdFromEnviron(environ),
      };
      // The environment can hold credentials; do not leave it in the reader's buffer.
      environ?.fill(0);
      threadIdCache.set(pid, cached);
    }
    alive.add(pid);
    processes.push({
      pid,
      ppid: stat.ppid,
      startTime: stat.startTime,
      residentBytes,
      threadId: cached.threadId,
    });
  }
  for (const pid of threadIdCache.keys()) {
    if (!alive.has(pid)) threadIdCache.delete(pid);
  }
  return processes;
});

function parseCgroupMax(text: string): number | null {
  const value = text.trim();
  if (value === "max" || value.length === 0) return null;
  const bytes = Number(value);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

export const readCgroupLimit = Effect.fn("ThreadMemory.readCgroupLimit")(function* (
  fs: FileSystem.FileSystem,
  stateDir: string,
) {
  const slice = ownedAgentSlice(stateDir);
  for (const base of [`/sys/fs/cgroup/app-houston.slice/${slice}`, `/sys/fs/cgroup/${slice}`]) {
    const max = parseCgroupMax(yield* readOr(fs.readFileString(`${base}/memory.max`), ""));
    if (max === null) continue;
    const currentText = yield* readOr(fs.readFileString(`${base}/memory.current`), "");
    const current = Number(currentText.trim());
    if (!Number.isSafeInteger(current) || current < 0) continue;
    return { maxBytes: max, currentBytes: current } satisfies CgroupLimit;
  }
  return null;
});

export const readLinuxMachine = Effect.fn("ThreadMemory.readLinuxMachine")(function* (
  fs: FileSystem.FileSystem,
  stateDir: string,
) {
  const meminfo = yield* readOr(fs.readFileString("/proc/meminfo"), null);
  if (meminfo === null) return null;
  const reading = parseMeminfo(meminfo);
  if (reading === null) return null;
  const cgroup = yield* readCgroupLimit(fs, stateDir);
  if (cgroup === null) return machineReading(reading.totalBytes, reading.availableBytes);
  return machineReading(
    Math.min(reading.totalBytes, cgroup.maxBytes),
    Math.min(reading.availableBytes, Math.max(0, cgroup.maxBytes - cgroup.currentBytes)),
  );
});

export class ThreadMemory extends Context.Service<
  ThreadMemory,
  {
    readonly readMachine: Effect.Effect<HoustonThreadMemoryMachine | null>;
    /** A sample every few seconds. All subscribers share one reading of the process table. */
    readonly watch: <E, R>(
      threadIds: Effect.Effect<ReadonlyArray<ThreadId>, E, R>,
    ) => Stream.Stream<HoustonThreadMemorySample, E, R>;
  }
>()("@houston-app/cli/houston/memory/ThreadMemory") {}

interface MemorySnapshot {
  readonly sampledAt: number;
  readonly machine: HoustonThreadMemoryMachine | null;
  readonly processes: ReadonlyArray<MemoryProcess> | null;
}

function sample(
  snapshot: MemorySnapshot,
  threadIds: ReadonlyArray<ThreadId>,
): HoustonThreadMemorySample {
  const unreadable: Array<HoustonThreadMemoryUnreadable> = [];
  if (snapshot.machine === null) unreadable.push("machine");
  if (snapshot.processes === null) unreadable.push("thread");
  return {
    sampledAt: snapshot.sampledAt,
    machine: snapshot.machine,
    thread: snapshot.processes === null ? null : sumThreadProcesses(snapshot.processes, threadIds),
    unreadable,
  };
}

export const make = Effect.fn("ThreadMemory.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* ProcReader;
  const platform = yield* HostProcess.Platform;
  const config = yield* ServerConfig.ServerConfig;
  const warned = yield* Ref.make(false);

  const warnUnreadableOnce = (reason: string) =>
    Ref.getAndSet(warned, true).pipe(
      Effect.flatMap((alreadyWarned) =>
        alreadyWarned
          ? Effect.void
          : Effect.logWarning("Thread memory is unavailable.", { reason }),
      ),
    );

  const readMachine =
    platform === "linux"
      ? readLinuxMachine(fs, config.stateDir)
      : Effect.sync(() => machineReading(NodeOS.totalmem(), NodeOS.freemem()));

  const takeSnapshot = Effect.fn("ThreadMemory.takeSnapshot")(function* (
    threadIdCache: Map<number, CachedThreadId>,
  ) {
    const machine = yield* readMachine;
    let processes: ReadonlyArray<MemoryProcess> | null = null;
    if (platform === "linux") {
      processes = yield* readLinuxProcesses(proc, process.pid, threadIdCache);
      if (processes === null) yield* warnUnreadableOnce("process-table");
    } else {
      yield* warnUnreadableOnce(
        platform === "win32" ? "windows-process-tree" : "unsupported-platform",
      );
    }
    const sampledAt = DateTime.toEpochMillis(yield* DateTime.now);
    return { sampledAt, machine, processes } satisfies MemorySnapshot;
  });

  // Runs while anyone is subscribed; the last one to leave stops it and drops its cache.
  const snapshots = yield* Stream.suspend(() => {
    const threadIdCache = new Map<number, CachedThreadId>();
    return Stream.fromEffectSchedule(takeSnapshot(threadIdCache), Schedule.spaced(SAMPLE_INTERVAL));
  }).pipe(Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }));

  return ThreadMemory.of({
    readMachine,
    watch: (threadIds) =>
      snapshots.pipe(
        Stream.mapEffect((snapshot) => threadIds.pipe(Effect.map((ids) => sample(snapshot, ids)))),
      ),
  });
});

export const layer = Layer.effect(ThreadMemory, make());
