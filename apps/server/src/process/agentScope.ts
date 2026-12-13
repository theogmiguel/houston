// @effect-diagnostics nodeBuiltinImport:off -- unit names and RAM size come from the host.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import {
  AgentScope,
  agentScopeCommand,
  type AgentMemoryKill,
  type AgentMemoryPressureStop,
  type AgentScopePressureCandidate,
  type AgentScopeShape,
  type AgentSystemdScope,
} from "@houston-app/shared/AgentScope";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { resolveCommandPath } from "@houston-app/shared/shell";
import {
  agentMemoryLimitBytes,
  type AgentMemoryLimit,
  type AgentMemoryPressureStopStatus,
  type AgentMemoryStatus,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { parseSomeAvg10 } from "./memoryPressure.ts";

const AGENT_SLICE = "app-houston-agents.slice";
// Owns every agent slice and competes with the server's unit or scope under app.slice.
const AGENTS_PARENT_SLICE = "app-houston.slice";
// Low weights yield CPU and disk to the server under contention, where the user manager
// has those controllers: current systemd delegates cpu, rarely io. TasksMax keeps agents
// below logind's 33% per-user task limit, leaving forks for the server.
const AGENTS_PARENT_PROPERTIES = ["CPUWeight=10", "IOWeight=10", "TasksMax=25%"];

export function ownedAgentSlice(stateDir: string): string {
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 12);
  return `app-houston-agents-${hash}.slice`;
}

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const CGROUP_ROOT = "/sys/fs/cgroup";
const USER_MANAGER_COMPONENT = /^user@\d+\.service$/;
const WHITESPACE_FIELDS = /\s+/;
/**
 * MemoryPeak includes page cache, and it never meaningfully exceeds the cap, so a peak near
 * the launch limit is not proof by itself: the server slice's hierarchical OOM counter must
 * also have risen since launch. A scope that once filled its cap can later die in a global OOM.
 */
const PEAK_LIMIT_TOLERANCE = 64 * MiB;

/**
 * Agents leave about 6 GB free before throttling and 4 GB before an OOM kill (at
 * least half and three quarters of RAM go to agents) so the server and sshd keep
 * working. Without swap, MemoryHigh stalls every agent and never reaches the kill.
 */
function agentSliceMemoryLimits(totalBytes: number, hasSwap: boolean) {
  return {
    high: hasSwap ? Math.max(totalBytes - 6 * GiB, Math.floor(totalBytes / 2)) : "infinity",
    max: Math.max(totalBytes - 4 * GiB, Math.floor(totalBytes * 0.75)),
  };
}

const SWAP_TOTAL = /^SwapTotal:\s+(\d+) kB$/m;

/** Reads /proc/meminfo; a reading without a valid SwapTotal keeps the throttle. */
function meminfoHasSwap(meminfo: string): boolean {
  const match = SWAP_TOTAL.exec(meminfo);
  return match === null || Number(match[1]) > 0;
}

const PAGE_SIZE = 4096;

/**
 * cgroup byte limits are page-granular, so the kernel's read-back may differ from the
 * target by a page. Comparing the strings would re-apply the same value on every launch.
 */
function sameMemoryHigh(target: string, live: string | undefined): boolean {
  if (live === undefined) return false;
  if (target === live) return true;
  const targetBytes = Number(target);
  const liveBytes = Number(live);
  if (!Number.isSafeInteger(targetBytes) || !Number.isSafeInteger(liveBytes)) return false;
  return Math.abs(targetBytes - liveBytes) <= PAGE_SIZE;
}

export interface ScopeState {
  readonly loadState: string;
  readonly activeState: string;
  readonly result: string;
  readonly oomKills: number | undefined;
  readonly populated: boolean | undefined;
  /** The scope's own `memory.events.local` OOM count, captured while its cgroup exists. */
  readonly localOomKills: number | undefined;
  /** systemd 256+ reports the scope's high-water memory here; older versions leave it absent. */
  readonly memoryPeak: number | undefined;
}

/** Pipes can close before systemd records oom-kill; stopping, empty or OOM-counted scopes remain pending. */
export function classifyScope(state: ScopeState): "oom-killed" | "gone" | "running" | "stopping" {
  if (state.result === "oom-kill") return "oom-killed";
  if (
    state.loadState !== "loaded" ||
    state.activeState === "inactive" ||
    state.activeState === "failed"
  ) {
    return "gone";
  }
  if (
    state.activeState === "deactivating" ||
    (state.oomKills ?? 0) > 0 ||
    state.populated === false
  ) {
    return "stopping";
  }
  return "running";
}

function parseKeyValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index > 0) values.set(line.slice(0, index), line.slice(index + 1).trim());
  }
  return values;
}

function parseCgroupCounter(text: string, key: string): number | undefined {
  const match = new RegExp(`^${key} (\\d+)$`, "m").exec(text);
  return match === null ? undefined : Number(match[1]);
}

/** A cgroup byte value: a number, or undefined for `max`, empty or unreadable text. */
export function parseCgroupBytes(text: string): number | undefined {
  const value = text.trim();
  if (value.length === 0 || value === "max") return undefined;
  const bytes = Number(value);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined;
}

/** `anon` + `shmem` from a scope's memory.stat: with swap off, the pages a kill returns. */
function parseAnonAndShmem(text: string): number {
  let total = 0;
  for (const line of text.split("\n")) {
    const [key, value] = line.trim().split(WHITESPACE_FIELDS);
    if (key !== "anon" && key !== "shmem") continue;
    const bytes = Number(value);
    if (Number.isSafeInteger(bytes) && bytes > 0) total += bytes;
  }
  return total;
}

/**
 * Whether a cumulative counter rose past its launch baseline. A value below its baseline
 * was reset and counts from zero; an unreadable value (or baseline) counts as unchanged.
 */
export function counterRose(now: number | undefined, baseline: number | undefined): boolean {
  if (now === undefined || baseline === undefined) return false;
  return now < baseline ? now > 0 : now > baseline;
}

export interface MemoryKillEvidence {
  /** `limited` has a per-agent ceiling; `unlimited` is a scope without one (shared server, terminal); `unbounded` is the setting off. */
  readonly launch: "limited" | "unlimited" | "unbounded";
  /** systemd recorded an OOM result for the unit; a peak alone is not evidence (every finished scope has one). */
  readonly unitOomKilled?: boolean | undefined;
  readonly limitBytes?: number | undefined;
  readonly localOomKills?: number | undefined;
  readonly memoryPeak?: number | undefined;
  readonly serverSliceOomBaseline?: number | undefined;
  readonly serverSliceOomNow?: number | undefined;
  readonly sharedSliceLocalOomBaseline?: number | undefined;
  readonly sharedSliceLocalOomNow?: number | undefined;
  readonly sharedSliceMemoryMax?: number | undefined;
}

/**
 * Names the bound an OOM kill reached. A global OOM is charged to the scope too, so the
 * scope's own local counter is the agent's limit; a full peak needs the server slice's
 * hierarchical counter to agree. Undefined keeps the provider's own failure text.
 */
export function classifyMemoryKill(evidence: MemoryKillEvidence): AgentMemoryKill | undefined {
  const oomEvidence = evidence.unitOomKilled === true || (evidence.localOomKills ?? 0) > 0;
  if (!oomEvidence) return undefined;
  if (evidence.launch === "unbounded") return { kind: "unbounded" };
  if (evidence.launch === "limited") {
    const limitBytes = evidence.limitBytes ?? 0;
    if ((evidence.localOomKills ?? 0) > 0) return { kind: "agent-limit", limitBytes };
    if (
      limitBytes > 0 &&
      (evidence.memoryPeak ?? 0) >= limitBytes - PEAK_LIMIT_TOLERANCE &&
      counterRose(evidence.serverSliceOomNow, evidence.serverSliceOomBaseline)
    ) {
      return { kind: "agent-limit", limitBytes };
    }
  }
  if (counterRose(evidence.sharedSliceLocalOomNow, evidence.sharedSliceLocalOomBaseline)) {
    return { kind: "shared-limit", limitBytes: evidence.sharedSliceMemoryMax };
  }
  return { kind: "machine" };
}

export interface ProcessStat {
  readonly state: string;
  readonly ppid: number;
  readonly session: number;
  readonly startTime: number;
}

const WHITESPACE_RUN = /\s+/;

/** Parses /proc/<pid>/stat, whose comm field may contain spaces and parentheses. */
export function parseProcStat(text: string): ProcessStat | undefined {
  const close = text.lastIndexOf(")");
  if (close < 0) return undefined;
  const fields = text
    .slice(close + 2)
    .trim()
    .split(WHITESPACE_RUN);
  const state = fields[0] ?? "";
  const ppid = Number(fields[1]);
  const session = Number(fields[3]);
  const startTime = Number(fields[19]);
  if (
    state.length === 0 ||
    !Number.isInteger(ppid) ||
    !Number.isInteger(session) ||
    !Number.isInteger(startTime)
  ) {
    return undefined;
  }
  return { state, ppid, session, startTime };
}

function descendsFrom(
  pid: number,
  root: number,
  processes: ReadonlyMap<number, ProcessStat>,
): boolean {
  const seen = new Set<number>();
  let current = processes.get(pid)?.ppid;
  while (current !== undefined && current !== root) {
    if (seen.has(current)) return false;
    seen.add(current);
    current = processes.get(current)?.ppid;
  }
  return current === root;
}

/**
 * The pids a leftover agent session may stop: its main process and the
 * descendants still in its session. A setsid child leads its own session, and a
 * process reparented out of the tree is no longer a descendant, so both survive.
 */
export function selectLeftoverVictims(
  mainPid: number,
  processes: ReadonlyMap<number, ProcessStat>,
): ReadonlyArray<number> {
  const main = processes.get(mainPid);
  if (main === undefined) return [];
  const descendants: Array<number> = [];
  for (const [pid, stat] of processes) {
    if (pid === mainPid || stat.session !== main.session) continue;
    if (descendsFrom(pid, mainPid, processes)) descendants.push(pid);
  }
  return [mainPid, ...descendants.sort((left, right) => left - right)];
}

/** A pid keeps its identity only while /proc reports the same start time and a live state. */
export function isSameLiveProcess(
  expected: { readonly startTime: number },
  current: ProcessStat | undefined,
): boolean {
  return current !== undefined && current.state !== "Z" && current.startTime === expected.startTime;
}

// systemd's default 90 s stop timeout would outlast our leftover-agent wait.
// Delegation lets rootless containers (Podman, kind) manage their own cgroups.
const SCOPE_OPTIONS = ["--property=TimeoutStopSec=10s", "--property=Delegate=yes"];
const STOPPING_POLL_INTERVAL = "100 millis";
const STOPPING_POLL_ATTEMPTS = 20;
const CLEAR_FAILED_INTERVAL = "1 second";
const CLEAR_FAILED_ATTEMPTS = 120;
const MAX_TRACKED_THREADS = 500;
// A provider that handles SIGTERM exits well within two seconds; a stuck one is
// force-killed before the restarted server can resume the same session.
const LEFTOVER_STOP_GRACE_INTERVAL = "100 millis";
const LEFTOVER_STOP_GRACE_ATTEMPTS = 20;
// One signal is one syscall per pid; this only bounds a wedged kill(1).
const LEFTOVER_SIGNAL_TIMEOUT = "5 seconds";

export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux") {
    return {
      ...AgentScope.defaultValue(),
      memoryStatus: Effect.succeed({
        limit: {
          state: "not-enforced",
          reason: platform === "win32" ? "windows" : "no-user-manager",
        },
        pressureStop: {
          state: "not-available",
          reason: platform === "win32" ? "windows" : "no-pressure-files",
        },
      } satisfies AgentMemoryStatus),
    };
  }

  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const ownedSlice = ownedAgentSlice(stateDir);
  const layerScope = yield* Effect.scope;

  const resolve = (command: string, env: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" }).pipe(Effect.option);

  const readCgroupFile = (controlGroup: string, file: string) =>
    fileSystem
      .readFileString(path.join("/sys/fs/cgroup", controlGroup, file))
      .pipe(Effect.orElseSucceed(() => ""));

  /** The setting the next launch reads; ProviderSessionManager seeds it from settings. */
  const memoryLimitRef = yield* Ref.make<AgentMemoryLimit>("auto");

  /**
   * Whether the memory controller is delegated to the user manager. systemd accepts a
   * scope's MemoryMax and silently ignores it when it is not, so the launch and the reported
   * status read this once. Unreadable files count as available: the property is then merely
   * ignored where it cannot apply, while a false refusal would disable a working limit.
   */
  const memoryController: "available" | "unavailable" = yield* Effect.gen(function* () {
    const self = yield* fileSystem
      .readFileString("/proc/self/cgroup")
      .pipe(Effect.orElseSucceed(() => ""));
    if (self.length === 0) return "available" as const;
    const unified = self.split("\n").find((line) => line.startsWith("0::"));
    // No unified line: cgroup v1, whose user manager carries no memory controller.
    if (unified === undefined) return "unavailable" as const;
    const parts = unified
      .slice("0::".length)
      .split("/")
      .filter((part) => part.length > 0);
    const managerIndex = parts.findIndex((part) => USER_MANAGER_COMPONENT.test(part));
    if (managerIndex < 0) return "available" as const;
    const controllers = yield* fileSystem
      .readFileString(
        path.join(CGROUP_ROOT, ...parts.slice(0, managerIndex + 1), "cgroup.controllers"),
      )
      .pipe(Effect.orElseSucceed(() => ""));
    if (controllers.length === 0) return "available" as const;
    return controllers.split(WHITESPACE_FIELDS).includes("memory")
      ? ("available" as const)
      : ("unavailable" as const);
  });

  const sliceControlGroups = new Map<string, string>();
  /** A slice's cgroup path from systemd, cached once found: a slice is not recreated. */
  const readSliceControlGroup = Effect.fn("agentScope.readSliceControlGroup")(function* (
    systemctl: string,
    slice: string,
  ) {
    const cached = sliceControlGroups.get(slice);
    if (cached !== undefined) return cached;
    const shown = yield* run(systemctl, ["--user", "show", slice, "--property=ControlGroup"]);
    if (shown._tag === "None" || shown.value.code !== 0) return undefined;
    const controlGroup = parseKeyValues(shown.value.stdout).get("ControlGroup") ?? "";
    if (controlGroup.length === 0) return undefined;
    sliceControlGroups.set(slice, controlGroup);
    return controlGroup;
  });

  /** A slice's launch baseline: an absent cgroup reads as zero, an unreadable counter stays unknown. */
  const readSliceCounterBaseline = Effect.fn("agentScope.readSliceCounterBaseline")(function* (
    systemctl: string,
    slice: string,
    file: string,
    key: string,
  ) {
    const controlGroup = yield* readSliceControlGroup(systemctl, slice);
    if (controlGroup === undefined) return undefined;
    const exists = yield* fileSystem
      .exists(path.join(CGROUP_ROOT, controlGroup))
      .pipe(Effect.orElseSucceed(() => false));
    if (!exists) return 0;
    return parseCgroupCounter(yield* readCgroupFile(controlGroup, file), key);
  });

  /** A slice's counter now; undefined when its cgroup or file cannot be read (counts as unchanged). */
  const readSliceCounterNow = Effect.fn("agentScope.readSliceCounterNow")(function* (
    systemctl: string,
    slice: string,
    file: string,
    key: string,
  ) {
    const controlGroup = yield* readSliceControlGroup(systemctl, slice);
    if (controlGroup === undefined) return undefined;
    return parseCgroupCounter(yield* readCgroupFile(controlGroup, file), key);
  });

  /** Whether any scope under the agents slice gives up swap, directly or in a child slice. */
  const hasSwapFreeScope = Effect.fn("agentScope.hasSwapFreeScope")(function* (systemctl: string) {
    const slice = yield* readSliceControlGroup(systemctl, AGENT_SLICE);
    if (slice === undefined) return false;
    const pending: Array<string> = [slice];
    while (pending.length > 0) {
      const group = pending.pop();
      if (group === undefined) continue;
      const entries = yield* fileSystem
        .readDirectory(path.join(CGROUP_ROOT, group))
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const entry of entries) {
        const child = path.join(group, entry);
        if (entry.endsWith(".slice")) {
          pending.push(child);
        } else if (entry.endsWith(".scope")) {
          const swapMax = yield* readCgroupFile(child, "memory.swap.max");
          if (swapMax.trim() === "0") return true;
        }
      }
    }
    return false;
  });

  /** The slice's live soft limit, normalized: the kernel prints `max` for infinity. */
  const readLiveSliceMemoryHigh = Effect.fn("agentScope.readLiveSliceMemoryHigh")(function* (
    systemctl: string,
  ) {
    const slice = yield* readSliceControlGroup(systemctl, AGENT_SLICE);
    if (slice === undefined) return undefined;
    const text = (yield* readCgroupFile(slice, "memory.high")).trim();
    if (text.length === 0) return undefined;
    return text === "max" ? "infinity" : text;
  });

  const readProcessStat = (pid: number) =>
    fileSystem.readFileString(path.join("/proc", String(pid), "stat")).pipe(
      Effect.map(parseProcStat),
      Effect.orElseSucceed(() => undefined),
    );

  const readSessionProcesses = Effect.fn("agentScope.readSessionProcesses")(function* (
    controlGroup: string,
  ) {
    const processes = new Map<number, ProcessStat>();
    for (const line of (yield* readCgroupFile(controlGroup, "cgroup.procs")).split("\n")) {
      const pid = Number(line.trim());
      if (!Number.isInteger(pid) || pid <= 0 || processes.has(pid)) continue;
      const stat = yield* readProcessStat(pid);
      if (stat !== undefined) processes.set(pid, stat);
    }
    return processes;
  });

  const liveVictims = Effect.fn("agentScope.liveVictims")(function* (
    victims: ReadonlyArray<{ readonly pid: number; readonly startTime: number }>,
  ) {
    const live: Array<{ pid: number; startTime: number }> = [];
    for (const victim of victims) {
      const current = yield* readProcessStat(victim.pid);
      if (isSameLiveProcess(victim, current)) live.push(victim);
    }
    return live;
  });

  const signalVictims = (kill: string, signal: "TERM" | "KILL", pids: ReadonlyArray<number>) =>
    runner
      .run({
        command: kill,
        args: [`-${signal}`, ...pids.map(String)],
        timeout: LEFTOVER_SIGNAL_TIMEOUT,
      })
      .pipe(Effect.option);

  // Old agents keep their scopes when the server is killed, and the restarted
  // server resumes their sessions. Stop each leftover provider session so two
  // copies never work in the same worktree, but leave what it detached
  // (setsid, nohup, daemons) running: that work is not the session.
  const stopLeftoverUnit = Effect.fn("agentScope.stopLeftoverUnit")(function* (input: {
    readonly systemctl: string;
    readonly kill: string;
    readonly controlGroup: string;
    readonly unit: string;
  }) {
    const shown = yield* run(input.systemctl, [
      "--user",
      "show",
      input.unit,
      "--property=ActiveState,MainPID",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return;
    const mainPid = Number(values.get("MainPID") ?? "");
    if (!Number.isInteger(mainPid) || mainPid <= 0) return;
    const processes = yield* readSessionProcesses(input.controlGroup);
    const selected = selectLeftoverVictims(mainPid, processes).flatMap((pid) => {
      const stat = processes.get(pid);
      return stat === undefined ? [] : [{ pid, startTime: stat.startTime }];
    });
    if (selected.length === 0) return;
    yield* Effect.logWarning("Stopping agents left by a previous server", {
      unit: input.unit,
      pids: selected.map((victim) => victim.pid),
    });
    const signalled = yield* liveVictims(selected);
    if (signalled.length === 0) return;
    const termed = yield* signalVictims(
      input.kill,
      "TERM",
      signalled.map((victim) => victim.pid),
    );
    if (termed._tag === "None" || termed.value.code !== 0) {
      yield* Effect.logWarning("Could not stop agents left by a previous server", {
        unit: input.unit,
        signal: "TERM",
        exitCode: termed._tag === "Some" ? termed.value.code : undefined,
        stderr: termed._tag === "Some" ? termed.value.stderr.trim() : undefined,
      });
    }
    let remaining = signalled;
    for (let attempt = 0; attempt < LEFTOVER_STOP_GRACE_ATTEMPTS; attempt++) {
      remaining = yield* liveVictims(remaining);
      if (remaining.length === 0) break;
      yield* Effect.sleep(LEFTOVER_STOP_GRACE_INTERVAL);
    }
    if (remaining.length === 0) return;
    const killed = yield* signalVictims(
      input.kill,
      "KILL",
      remaining.map((victim) => victim.pid),
    );
    if (killed._tag === "None" || killed.value.code !== 0) {
      yield* Effect.logWarning("Could not stop agents left by a previous server", {
        unit: input.unit,
        signal: "KILL",
        exitCode: killed._tag === "Some" ? killed.value.code : undefined,
        stderr: killed._tag === "Some" ? killed.value.stderr.trim() : undefined,
      });
    }
  });

  const stopLeftoverAgents = Effect.fn("agentScope.stopLeftoverAgents")(function* (input: {
    readonly systemctl: string;
    readonly kill: string;
  }) {
    const shown = yield* run(input.systemctl, [
      "--user",
      "show",
      ownedSlice,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None") return;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return;
    const controlGroup = values.get("ControlGroup") ?? "";
    if (controlGroup.length === 0) return;
    const events = yield* readCgroupFile(controlGroup, "cgroup.events");
    if (parseCgroupCounter(events, "populated") === 0) return;
    const entries = yield* fileSystem
      .readDirectory(path.join("/sys/fs/cgroup", controlGroup))
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const unit of entries.filter((entry) => entry.endsWith(".scope")).sort()) {
      yield* stopLeftoverUnit({
        systemctl: input.systemctl,
        kill: input.kill,
        controlGroup: path.join(controlGroup, unit),
        unit,
      });
    }
  });

  const systemd = yield* Effect.cached(
    Effect.gen(function* () {
      const runtimeDir = hostEnvironment.XDG_RUNTIME_DIR;
      if (runtimeDir === undefined || runtimeDir.length === 0) return undefined;
      const systemdRun = yield* resolve("systemd-run", hostEnvironment);
      const systemctl = yield* resolve("systemctl", hostEnvironment);
      const kill = yield* resolve("kill", hostEnvironment);
      if (systemdRun === null || systemctl === null) return undefined;
      if (kill === null) {
        yield* Effect.logWarning("Could not stop agents left by a previous server", {
          slice: ownedSlice,
          reason: "kill not found in PATH",
        });
      } else {
        yield* stopLeftoverAgents({ systemctl, kill });
      }
      const probe = (options: ReadonlyArray<string>) =>
        run(systemdRun, [
          "--user",
          "--scope",
          "--quiet",
          "--collect",
          `--slice=${AGENT_SLICE}`,
          ...options,
          "--",
          "true",
        ]).pipe(Effect.map((result) => result._tag === "Some" && result.value.code === 0));
      // Scopes take OOMPolicy from systemd 253; older managers still get scopes.
      const supportsOomPolicy = yield* probe([...SCOPE_OPTIONS, "--property=OOMPolicy=stop"]);
      if (!supportsOomPolicy && !(yield* probe(SCOPE_OPTIONS))) {
        yield* Effect.logInfo("Agent scopes are off: no systemd user manager");
        return undefined;
      }
      const setProperties = Effect.fn("agentScope.setProperties")(function* (
        slice: string,
        properties: ReadonlyArray<string>,
        warn = true,
      ) {
        const result = yield* run(systemctl, [
          "--user",
          "set-property",
          "--runtime",
          slice,
          ...properties,
        ]);
        if (result._tag === "Some" && result.value.code === 0) return true;
        if (warn) {
          yield* Effect.logWarning("Could not set resource limits on an agents slice", {
            slice,
            properties,
            stderr: result._tag === "Some" ? result.value.stderr.trim() : undefined,
          });
        }
        return false;
      });
      // RAM can be resized live in VMs and containers, and swap can be added or
      // removed, so each launch re-reads both. A failed update warns once per
      // target and is retried by the next launch.
      const readHasSwap = fileSystem.readFileString("/proc/meminfo").pipe(
        Effect.map(meminfoHasSwap),
        Effect.orElseSucceed(() => true),
      );
      let appliedLimits: string | undefined;
      let failedLimits: string | undefined;
      const memoryLimitsLock = yield* Semaphore.make(1);
      /**
       * Keeps the slice's outer bound and, while a swap-free scope exists or this launch
       * gives up swap, lifts the soft throttle: a swap-free scope at a finite MemoryHigh
       * stalls everything instead of being killed. The slice is shared with every Houston
       * server on this user manager, so the live tree decides, never this process's cache.
       */
      const applyMemoryLimits = Effect.fn("agentScope.applyMemoryLimits")(function* (
        launchSwapFree: boolean,
      ) {
        return yield* memoryLimitsLock.withPermits(1)(
          Effect.gen(function* () {
            const total = NodeOS.totalmem();
            const hasSwap = yield* readHasSwap;
            const limits = agentSliceMemoryLimits(total, hasSwap);
            const setting = yield* Ref.get(memoryLimitRef);
            const limitOn = setting !== "off" && memoryController === "available";
            const swapFreeScope =
              limitOn || launchSwapFree ? false : yield* hasSwapFreeScope(systemctl);
            const high =
              limitOn || launchSwapFree || swapFreeScope ? "infinity" : String(limits.high);
            const properties = [`MemoryHigh=${high}`, `MemoryMax=${limits.max}`];
            const target = properties.join(" ");
            const liveHigh = yield* readLiveSliceMemoryHigh(systemctl);
            if (target === appliedLimits && liveHigh === undefined) return limits;
            if (target === appliedLimits && sameMemoryHigh(high, liveHigh)) return limits;
            const applied = yield* setProperties(AGENT_SLICE, properties, target !== failedLimits);
            if (!applied) {
              failedLimits = target;
              return limits;
            }
            if (appliedLimits !== undefined) {
              yield* Effect.logInfo("Agent memory limits follow a memory change", {
                slice: AGENT_SLICE,
                previous: appliedLimits,
                total,
                hasSwap,
                ...limits,
              });
            }
            appliedLimits = target;
            failedLimits = undefined;
            return limits;
          }),
        );
      });
      const limits = yield* applyMemoryLimits(false);
      yield* setProperties(AGENTS_PARENT_SLICE, AGENTS_PARENT_PROPERTIES);
      yield* Effect.logInfo("Agent scopes are on", {
        slice: AGENT_SLICE,
        ...limits,
        oomPolicy: supportsOomPolicy,
      });
      return {
        systemdRun,
        systemctl,
        runtimeDir,
        supportsOomPolicy,
        applyMemoryLimits,
      };
    }),
  );

  /** What a launch records for OOM attribution: its bound and the slice counters at launch. */
  interface TrackedLaunch {
    readonly kind: "limited" | "unlimited" | "unbounded";
    readonly limitBytes?: number | undefined;
    readonly serverSliceOomBaseline?: number | undefined;
    readonly sharedSliceLocalOomBaseline?: number | undefined;
  }

  interface TrackedScope {
    readonly unit: string;
    readonly shared: boolean;
    readonly launch: TrackedLaunch;
    memoryKill?: AgentMemoryKill | undefined;
  }

  // `shared` scopes serve other threads too: tracked only for OOM diagnosis on old systemd.
  const scopeByThread = new Map<string, TrackedScope>();

  /**
   * Every launched unit with the threads it serves now, for the pressure watcher. A unit that
   * passed `memoryLimit: "none"` or serves no thread stays listed but is never a victim.
   */
  interface RegisteredUnit {
    readonly threadIds: Set<string>;
    readonly memoryLimitNone: boolean;
    /** The slice the launch was placed in, so its cgroup path needs no per-unit lookup. */
    readonly slice: string;
  }
  const registeredUnits = new Map<string, RegisteredUnit>();
  const unitByThread = new Map<string, string>();
  /** The pressure stop recorded for each served thread, read once by the ingestor. */
  const pressureStops = new Map<string, AgentMemoryPressureStop>();

  /** Drops a thread from the registry: its unit no longer serves it. */
  const unregisterThread = (threadId: string) => {
    const unit = unitByThread.get(threadId);
    unitByThread.delete(threadId);
    if (unit === undefined) return;
    const entry = registeredUnits.get(unit);
    if (entry === undefined) return;
    entry.threadIds.delete(threadId);
    if (entry.threadIds.size === 0) registeredUnits.delete(unit);
  };

  /**
   * Records one launch. A launch without a thread (terminal, preview, pooled server) is kept
   * with an empty set; a shared server adds the thread it launched for.
   */
  const registerUnit = (
    unit: string,
    threadId: string | undefined,
    memoryLimitNone: boolean,
    slice: string,
  ) => {
    if (threadId !== undefined) unregisterThread(threadId);
    const entry = registeredUnits.get(unit) ?? {
      threadIds: new Set<string>(),
      memoryLimitNone,
      slice,
    };
    if (threadId !== undefined) entry.threadIds.add(threadId);
    registeredUnits.set(unit, entry);
    if (threadId !== undefined) unitByThread.set(threadId, unit);
    // Bounded like the OOM tracking: evict threadless entries first, then the oldest.
    while (registeredUnits.size > MAX_TRACKED_THREADS) {
      const oldest = registeredUnits.keys().next();
      if (oldest.done === true) return;
      const oldestUnit = oldest.value;
      const oldestEntry = registeredUnits.get(oldestUnit);
      if (oldestEntry !== undefined && oldestEntry.threadIds.size > 0) {
        const threadless = [...registeredUnits.entries()].find(
          ([, candidate]) => candidate.threadIds.size === 0,
        );
        if (threadless !== undefined) {
          registeredUnits.delete(threadless[0]);
          continue;
        }
      }
      registeredUnits.delete(oldestUnit);
      for (const thread of oldestEntry?.threadIds ?? []) {
        if (unitByThread.get(thread) === oldestUnit) unitByThread.delete(thread);
      }
    }
  };

  const readScope = Effect.fn("agentScope.readScope")(function* (systemctl: string, unit: string) {
    const shown = yield* run(systemctl, [
      "--user",
      "show",
      unit,
      "--property=LoadState,ActiveState,Result,ControlGroup,MemoryPeak",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return undefined;
    const values = parseKeyValues(shown.value.stdout);
    const controlGroup = values.get("ControlGroup") ?? "";
    const memoryEvents = controlGroup ? yield* readCgroupFile(controlGroup, "memory.events") : "";
    const memoryEventsLocal = controlGroup
      ? yield* readCgroupFile(controlGroup, "memory.events.local")
      : "";
    const cgroupEvents = controlGroup ? yield* readCgroupFile(controlGroup, "cgroup.events") : "";
    const populated = parseCgroupCounter(cgroupEvents, "populated");
    return {
      loadState: values.get("LoadState") ?? "",
      activeState: values.get("ActiveState") ?? "",
      result: values.get("Result") ?? "",
      oomKills: parseCgroupCounter(memoryEvents, "oom_kill"),
      populated: populated === undefined ? undefined : populated === 1,
      localOomKills: parseCgroupCounter(memoryEventsLocal, "oom"),
      memoryPeak: parseCgroupBytes(values.get("MemoryPeak") ?? ""),
    } satisfies ScopeState;
  });

  const clearFailed = Effect.fn("agentScope.clearFailed")(function* (
    systemctl: string,
    unit: string,
  ) {
    for (let attempt = 0; attempt < CLEAR_FAILED_ATTEMPTS; attempt++) {
      const state = yield* readScope(systemctl, unit);
      if (state === undefined) return;
      if (state.activeState === "failed") {
        yield* run(systemctl, ["--user", "reset-failed", unit]);
        return;
      }
      if (state.activeState !== "deactivating") return;
      yield* Effect.sleep(CLEAR_FAILED_INTERVAL);
    }
  });

  const forget = (systemctl: string, unit: string) =>
    clearFailed(systemctl, unit).pipe(Effect.forkIn(layerScope), Effect.asVoid);

  const evictOldest = Effect.fn("agentScope.evictOldest")(function* (systemctl: string) {
    const oldest = scopeByThread.entries().next();
    if (oldest.done === true) return;
    const [threadId, tracked] = oldest.value;
    const state = yield* readScope(systemctl, tracked.unit);
    if (scopeByThread.get(threadId) !== tracked) return;
    scopeByThread.delete(threadId);
    const status = state === undefined ? "running" : classifyScope(state);
    if (status === "running" || status === "stopping") {
      scopeByThread.set(threadId, tracked);
      return;
    }
    yield* forget(systemctl, tracked.unit);
  });

  const track = Effect.fn("agentScope.track")(function* (
    systemctl: string,
    threadId: string,
    unit: string | undefined,
    shared: boolean,
    launch: TrackedLaunch,
  ) {
    // A new launch starts a new turn: an old pressure stop must not classify its failure.
    pressureStops.delete(threadId);
    const previous = scopeByThread.get(threadId);
    scopeByThread.delete(threadId);
    if (unit !== undefined) scopeByThread.set(threadId, { unit, shared, launch });
    if (previous !== undefined) yield* forget(systemctl, previous.unit);
    if (scopeByThread.size > MAX_TRACKED_THREADS) yield* evictOldest(systemctl);
  });

  /** Reads the bound evidence left on a scope and names the limit it reached. */
  const classifyTrackedKill = Effect.fn("agentScope.classifyTrackedKill")(function* (
    systemctl: string,
    tracked: TrackedScope,
    observed: {
      readonly unitOomKilled: boolean;
      readonly localOomKills?: number | undefined;
      readonly memoryPeak?: number | undefined;
    },
  ) {
    if (tracked.launch.kind === "unbounded") {
      return classifyMemoryKill({ launch: "unbounded", ...observed });
    }
    const sharedSlice = yield* readSliceControlGroup(systemctl, AGENT_SLICE);
    const sharedSliceLocalOomNow =
      sharedSlice === undefined
        ? undefined
        : parseCgroupCounter(yield* readCgroupFile(sharedSlice, "memory.events.local"), "oom");
    const sharedSliceMemoryMax =
      sharedSlice === undefined
        ? undefined
        : parseCgroupBytes(yield* readCgroupFile(sharedSlice, "memory.max"));
    return classifyMemoryKill({
      launch: tracked.launch.kind,
      ...observed,
      limitBytes: tracked.launch.limitBytes,
      serverSliceOomBaseline: tracked.launch.serverSliceOomBaseline,
      serverSliceOomNow: yield* readSliceCounterNow(systemctl, ownedSlice, "memory.events", "oom"),
      sharedSliceLocalOomBaseline: tracked.launch.sharedSliceLocalOomBaseline,
      sharedSliceLocalOomNow,
      sharedSliceMemoryMax,
    });
  });

  const oomKilled: AgentScopeShape["oomKilled"] = Effect.fn("agentScope.oomKilled")(
    function* (threadId) {
      const tracked = scopeByThread.get(threadId);
      if (tracked === undefined) return undefined;
      if (tracked.memoryKill !== undefined) return tracked.memoryKill;
      const scope = yield* systemd;
      if (scope === undefined) return undefined;
      let localOomKills: number | undefined;
      let memoryPeak: number | undefined;
      const attribute = Effect.fnUntraced(function* (
        unitOomKilled: boolean,
      ): Effect.fn.Return<AgentMemoryKill | undefined> {
        yield* forget(scope.systemctl, tracked.unit);
        const kill = yield* classifyTrackedKill(scope.systemctl, tracked, {
          unitOomKilled,
          localOomKills,
          memoryPeak,
        });
        if (kill === undefined) return undefined;
        if (kill.kind !== "unbounded") {
          yield* Effect.logWarning("Agent scope was killed: out of memory", {
            threadId,
            unit: tracked.unit,
            bound: kill.kind,
          });
        }
        tracked.memoryKill = kill;
        return kill;
      });
      for (let attempt = 0; attempt < STOPPING_POLL_ATTEMPTS; attempt++) {
        const state = yield* readScope(scope.systemctl, tracked.unit);
        if (state === undefined) return undefined;
        // The cgroup can vanish between polls, so the last readable counters are kept.
        if (state.localOomKills !== undefined) localOomKills = state.localOomKills;
        if (state.memoryPeak !== undefined) memoryPeak = state.memoryPeak;
        const status = classifyScope(state);
        if (status === "running") return undefined;
        if (status === "stopping") {
          yield* Effect.sleep(STOPPING_POLL_INTERVAL);
          continue;
        }
        return yield* attribute(status === "oom-killed");
      }
      // Still stopping: a captured local OOM already proves the scope's own limit.
      if ((localOomKills ?? 0) > 0) return yield* attribute(false);
      return undefined;
    },
  );

  const stop = Effect.fn("AgentScope.stop")(function* (unit: string) {
    if (!unit.startsWith("houston-") || !unit.endsWith(".scope")) return;
    const scope = yield* systemd;
    if (scope === undefined) return;
    const state = yield* readScope(scope.systemctl, unit);
    if (
      state === undefined ||
      state.loadState !== "loaded" ||
      state.activeState !== "active" ||
      state.result === "oom-kill" ||
      state.populated === false
    )
      return;
    // The kernel counts OOM kills before signaling the victim. Let OOMPolicy
    // record the result before a manual stop can overwrite it; an unreadable
    // counter cannot rule out that race. Older managers need us to stop it.
    if (scope.supportsOomPolicy && (state.oomKills === undefined || state.oomKills > 0)) return;
    const stopped = yield* run(scope.systemctl, ["--user", "stop", "--no-block", unit]);
    if (stopped._tag === "None" || stopped.value.code !== 0) {
      yield* Effect.logWarning("Could not stop an exited agent's scope", {
        unit,
        exitCode: stopped._tag === "Some" ? stopped.value.code : undefined,
      });
    }
  });

  /** Kills a unit's whole tree: cgroup.kill (Linux 5.14+) first, systemd's kill as fallback. */
  const killUnit = Effect.fn("agentScope.killUnit")(function* (unit: string) {
    const scope = yield* systemd;
    if (scope === undefined) return false;
    const shown = yield* run(scope.systemctl, [
      "--user",
      "show",
      unit,
      "--property=ActiveState,ControlGroup",
    ]);
    if (shown._tag === "None" || shown.value.code !== 0) return false;
    const values = parseKeyValues(shown.value.stdout);
    if (values.get("ActiveState") !== "active") return false;
    const controlGroup = values.get("ControlGroup") ?? "";
    const killedByCgroup =
      controlGroup.length > 0 &&
      (yield* fileSystem
        .writeFileString(path.join(CGROUP_ROOT, controlGroup, "cgroup.kill"), "1")
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
    if (killedByCgroup) return true;
    const killed = yield* run(scope.systemctl, ["--user", "kill", "--signal=SIGKILL", unit]);
    return killed._tag === "Some" && killed.value.code === 0;
  });

  const kill: AgentScopeShape["kill"] = Effect.fn("AgentScope.kill")(function* (threadId) {
    const tracked = scopeByThread.get(threadId);
    if (tracked === undefined || tracked.shared) return false;
    return yield* killUnit(tracked.unit);
  });

  const clear: AgentScopeShape["clear"] = Effect.fn("agentScope.clear")(function* (threadId) {
    unregisterThread(threadId);
    pressureStops.delete(threadId);
    if (!scopeByThread.has(threadId)) return;
    const scope = yield* systemd;
    if (scope !== undefined) {
      yield* track(scope.systemctl, threadId, undefined, false, { kind: "unbounded" });
    }
  });

  /**
   * The pressure path: unlike `kill`, it is not refused by a shared unit's identity. The
   * watcher never chooses one, but a recorded stop must reach every thread a unit served.
   */
  const stopForPressure: AgentScopeShape["stopForPressure"] = Effect.fn(
    "agentScope.stopForPressure",
  )(function* (input) {
    const entry = registeredUnits.get(input.unit);
    if (entry === undefined) return false;
    if (!(yield* killUnit(input.unit))) return false;
    const stop: AgentMemoryPressureStop = {
      unit: input.unit,
      measurePercent: input.measurePercent,
      thresholdPercent: input.thresholdPercent,
    };
    for (const threadId of entry.threadIds) pressureStops.set(threadId, stop);
    registeredUnits.delete(input.unit);
    for (const threadId of entry.threadIds) {
      if (unitByThread.get(threadId) === input.unit) unitByThread.delete(threadId);
    }
    return true;
  });

  const pressureStop: AgentScopeShape["pressureStop"] = Effect.fn("agentScope.pressureStop")(
    function* (threadId) {
      const stop = pressureStops.get(threadId);
      if (stop !== undefined) pressureStops.delete(threadId);
      return stop;
    },
  );

  return {
    wrap: Effect.fn("AgentScope.wrap")(function* ({
      command,
      args,
      name,
      threadId,
      env,
      survivesRestart,
      shared,
      memoryLimit: memoryLimitOption,
    }) {
      const resolved = yield* resolve(command, env ?? hostEnvironment);
      if (resolved === null) return { command, args };
      const scope = yield* systemd;
      if (scope === undefined) return agentScopeCommand({ command: resolved, args });
      const setting = yield* Ref.get(memoryLimitRef);
      const limitBytes = memoryLimitOption === "none" ? undefined : agentMemoryLimitBytes(setting);
      // A scope only gives up swap when it actually carries a limit.
      const swapFreeLaunch = limitBytes !== undefined && memoryController === "available";
      yield* scope.applyMemoryLimits(swapFreeLaunch);
      const unit = `houston-${name}-${NodeCrypto.randomUUID().slice(0, 8)}.scope`;
      const launchSlice = survivesRestart === true ? AGENT_SLICE : ownedSlice;
      registerUnit(unit, threadId, memoryLimitOption === "none", launchSlice);
      // A continuing shared scope cannot attribute a tool's OOM to one thread.
      // Clear the launch thread's previous scope instead.
      const continuing = shared === true && scope.supportsOomPolicy;
      const owned = threadId !== undefined && !continuing;
      if (threadId !== undefined) {
        const launch: TrackedLaunch =
          setting === "off"
            ? { kind: "unbounded" }
            : swapFreeLaunch
              ? {
                  kind: "limited",
                  limitBytes,
                  serverSliceOomBaseline: yield* readSliceCounterBaseline(
                    scope.systemctl,
                    ownedSlice,
                    "memory.events",
                    "oom",
                  ),
                  sharedSliceLocalOomBaseline: yield* readSliceCounterBaseline(
                    scope.systemctl,
                    AGENT_SLICE,
                    "memory.events.local",
                    "oom",
                  ),
                }
              : {
                  kind: "unlimited",
                  sharedSliceLocalOomBaseline: yield* readSliceCounterBaseline(
                    scope.systemctl,
                    AGENT_SLICE,
                    "memory.events.local",
                    "oom",
                  ),
                };
        yield* track(scope.systemctl, threadId, owned ? unit : undefined, shared === true, launch);
      }
      const systemdScope: AgentSystemdScope = {
        systemdRun: scope.systemdRun,
        runtimeDir: scope.runtimeDir,
        slice: launchSlice,
        unit,
        // Without an owning thread nothing reads the result, so let systemd
        // unload the unit even when it fails.
        options: [
          ...SCOPE_OPTIONS,
          ...(scope.supportsOomPolicy
            ? [`--property=OOMPolicy=${continuing ? "continue" : "stop"}`]
            : []),
          ...(swapFreeLaunch
            ? [`--property=MemoryMax=${limitBytes}`, "--property=MemorySwapMax=0"]
            : []),
          ...(owned ? [] : ["--collect"]),
        ],
      };
      return { ...agentScopeCommand({ command: resolved, args, scope: systemdScope }), unit };
    }),
    oomKilled,
    setMemoryLimit: (limit) => Ref.set(memoryLimitRef, limit),
    memoryStatus: Effect.gen(function* () {
      const scope = yield* systemd;
      const readable = (filePath: string) =>
        fileSystem.readFileString(filePath).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      const pressureStop: AgentMemoryPressureStopStatus = yield* Effect.gen(function* () {
        if (!(yield* readable("/proc/pressure/memory")) || scope === undefined) {
          return { state: "not-available", reason: "no-pressure-files" } as const;
        }
        const slice = yield* readSliceControlGroup(scope.systemctl, AGENT_SLICE);
        // A fresh login has no agents slice until the first launch; the host still reports
        // pressure, so the capability is available and only the slice's reading waits.
        if (slice === undefined) return { state: "available" } as const;
        return (yield* readable(path.join(CGROUP_ROOT, slice, "memory.pressure")))
          ? ({ state: "available" } as const)
          : ({ state: "not-available", reason: "no-pressure-files" } as const);
      });
      if (scope === undefined) {
        return {
          limit: { state: "not-enforced", reason: "no-user-manager" },
          pressureStop,
        } satisfies AgentMemoryStatus;
      }
      if (memoryController === "unavailable") {
        return {
          limit: { state: "not-enforced", reason: "no-memory-controller" },
          pressureStop,
        } satisfies AgentMemoryStatus;
      }
      if (!scope.supportsOomPolicy) {
        return {
          limit: { state: "degraded", reason: "no-oom-policy" },
          pressureStop,
        } satisfies AgentMemoryStatus;
      }
      return { limit: { state: "enforced" }, pressureStop } satisfies AgentMemoryStatus;
    }),
    slicePressure: Effect.gen(function* () {
      const scope = yield* systemd;
      if (scope === undefined) return undefined;
      const slice = yield* readSliceControlGroup(scope.systemctl, AGENT_SLICE);
      if (slice === undefined) return undefined;
      return parseSomeAvg10(yield* readCgroupFile(slice, "memory.pressure"));
    }),
    pressureCandidates: Effect.gen(function* () {
      const scope = yield* systemd;
      if (scope === undefined) return [];
      // The cgroup path comes from the slice each launch was placed in, read once per slice
      // and cached: under pressure, forking one `systemctl show` per registered terminal or
      // preview would cost more than the stop itself. A missing slice is remembered for this
      // pass too, so it is not retried for every unit.
      const sliceGroups = new Map<string, string | undefined>();
      for (const entry of registeredUnits.values()) {
        if (sliceGroups.has(entry.slice)) continue;
        sliceGroups.set(entry.slice, yield* readSliceControlGroup(scope.systemctl, entry.slice));
      }
      const candidates: Array<AgentScopePressureCandidate> = [];
      for (const [unit, entry] of registeredUnits) {
        const slice = sliceGroups.get(entry.slice);
        const controlGroup = slice === undefined ? "" : path.join(slice, unit);
        const stat =
          controlGroup.length === 0 ? "" : yield* readCgroupFile(controlGroup, "memory.stat");
        candidates.push({
          unit,
          threadIds: [...entry.threadIds],
          memoryLimitNone: entry.memoryLimitNone,
          reclaimableBytes: parseAnonAndShmem(stat),
        });
      }
      return candidates;
    }),
    stopForPressure,
    pressureStop,
    stop,
    kill,
    clear,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(Layer.provide(ProcessRunner.layer));
