import type { AgentMemoryLimit, AgentMemoryStatus } from "@houston-app/contracts";
import { formatMemoryGiB } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** Which bound a killed agent scope reached; `unbounded` keeps the provider's own OOM text. */
export type AgentMemoryKill =
  | { readonly kind: "agent-limit"; readonly limitBytes: number }
  | { readonly kind: "shared-limit"; readonly limitBytes: number | undefined }
  | { readonly kind: "machine" }
  | { readonly kind: "unbounded" };

const OOM_WHILE_RUNNING = "Killed: out of memory while running this turn.";

/** The failure text names the limit that was hit, never a reached value. */
export function agentMemoryKillMessage(kill: AgentMemoryKill): string {
  switch (kill.kind) {
    case "agent-limit":
      return `${OOM_WHILE_RUNNING} The agent memory limit is ${formatMemoryGiB(kill.limitBytes)}.`;
    case "shared-limit":
      return kill.limitBytes === undefined
        ? `${OOM_WHILE_RUNNING} The shared agents memory limit was reached.`
        : `${OOM_WHILE_RUNNING} The shared agents memory limit is ${formatMemoryGiB(kill.limitBytes)}.`;
    case "machine":
      return `${OOM_WHILE_RUNNING} The machine ran out of memory.`;
    case "unbounded":
      return "Killed: out of memory.";
  }
}

/** The pressure stop's fixed window; the setting exposes no duration. */
export const MEMORY_PRESSURE_STOP_SECONDS = 60;

/** A scope Houston stopped for machine memory pressure, recorded per thread it served. */
export interface AgentMemoryPressureStop {
  readonly unit: string;
  readonly measurePercent: number;
  readonly thresholdPercent: number;
}

/** The failure text names the measure and the threshold, so the user knows why the agent ended. */
export function agentMemoryPressureStopMessage(stop: AgentMemoryPressureStop): string {
  return `Stopped for machine memory pressure: memory pressure was ${stop.measurePercent}% for ${MEMORY_PRESSURE_STOP_SECONDS} s (threshold ${stop.thresholdPercent}%).`;
}

/**
 * One launched unit as the pressure watcher sees it. A unit serving several threads is a
 * shared server, and `memoryLimitNone` marks the launches exempt from the per-agent limit.
 */
export interface AgentScopePressureCandidate {
  readonly unit: string;
  readonly threadIds: ReadonlyArray<string>;
  readonly memoryLimitNone: boolean;
  /** `anon` + `shmem` from the scope's memory.stat: what a kill frees with swap off. */
  readonly reclaimableBytes: number;
}

export interface AgentScopePressureStopInput {
  readonly unit: string;
  readonly measurePercent: number;
  readonly thresholdPercent: number;
  /** Which stop this is in the episode, for the one log line. */
  readonly stopCount: number;
}

export interface AgentScopeShape {
  readonly wrap: (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly name: string;
    readonly threadId?: string | undefined;
    readonly env?: NodeJS.ProcessEnv | undefined;
    /** Terminals may survive restarts; agents must remain eligible for orphan cleanup. */
    readonly survivesRestart?: boolean | undefined;
    /**
     * Keep a shared process running after a tool OOM when supported.
     * Falls back to ordinary scope behavior on older systemd.
     */
    readonly shared?: boolean | undefined;
    /**
     * `none` opts out of the per-agent ceiling (terminals, the preview browser and
     * agent servers shared by several threads). The slice bound still applies.
     */
    readonly memoryLimit?: "none" | undefined;
  }) => Effect.Effect<AgentScopeCommand>;
  /**
   * Classifies the thread's scope OOM, if one happened: the agent's own ceiling,
   * the shared agents limit, the machine, or `unbounded` when no ceiling applied.
   * Undefined means the thread's scope was not OOM-killed.
   */
  readonly oomKilled: (threadId: string) => Effect.Effect<AgentMemoryKill | undefined>;
  /** The ceiling the next launch reads; the session manager seeds it from settings. */
  readonly setMemoryLimit: (limit: AgentMemoryLimit) => Effect.Effect<void>;
  /** Whether the per-agent limit can be enforced on this host, and why not. */
  readonly memoryStatus: Effect.Effect<AgentMemoryStatus>;
  /** `some avg10` of the agents slice's memory.pressure, or undefined when it cannot be read. */
  readonly slicePressure: Effect.Effect<number | undefined>;
  /** Every launched unit with the threads it serves and its reclaimable memory. */
  readonly pressureCandidates: Effect.Effect<ReadonlyArray<AgentScopePressureCandidate>>;
  /**
   * Kills the unit through the existing cgroup.kill path and records the stop for every thread
   * it served. Unlike `kill`, it does not refuse a shared unit by identity: choosing a victim is
   * the watcher's rule, and a recorded stop reaches each thread of a shared unit.
   */
  readonly stopForPressure: (input: AgentScopePressureStopInput) => Effect.Effect<boolean>;
  /** The recorded pressure stop for a thread, read once and dropped so a later failure is clean. */
  readonly pressureStop: (threadId: string) => Effect.Effect<AgentMemoryPressureStop | undefined>;
  /**
   * Reaps processes left after the owning agent exits, including setsid
   * descendants outside its process group. Preserves systemd OOM diagnosis.
   */
  readonly stop: (unit: string) => Effect.Effect<void>;
  /**
   * SIGKILLs every process in the thread's own scope, which works even while
   * the kernel throttles them. Shared scopes serve other threads and are never
   * killed here. Succeeds with whether a scope was killed.
   */
  readonly kill: (threadId: string) => Effect.Effect<boolean>;
  /**
   * Forgets the thread's scope. The session manager calls it before it opens
   * a provider session, so a scope only answers for the session that launched
   * it, even when the next session runs without one (Cursor, OpenCode).
   */
  readonly clear: (threadId: string) => Effect.Effect<void>;
}

export interface AgentScopeCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The systemd scope the command runs in, for `stop`. */
  readonly unit?: string | undefined;
}

/** No OOM kill to attribute. */
const NO_MEMORY_KILL: AgentMemoryKill | undefined = undefined;

export const AgentScope = Context.Reference<AgentScopeShape>("@houston-app/shared/AgentScope", {
  defaultValue: () => ({
    wrap: ({ command, args }) => Effect.succeed({ command, args }),
    oomKilled: () => Effect.succeed(NO_MEMORY_KILL),
    setMemoryLimit: () => Effect.void,
    memoryStatus: Effect.succeed({
      limit: { state: "not-enforced", reason: "no-user-manager" },
      pressureStop: { state: "not-available", reason: "no-pressure-files" },
    }),
    slicePressure: Effect.as(Effect.void, undefined),
    pressureCandidates: Effect.succeed([]),
    stopForPressure: () => Effect.succeed(false),
    pressureStop: () => Effect.as(Effect.void, undefined),
    stop: () => Effect.void,
    kill: () => Effect.succeed(false),
    clear: () => Effect.void,
  }),
});

export const AgentScopeThreadId = Context.Reference<string | undefined>(
  "@houston-app/shared/AgentScope/ThreadId",
  { defaultValue: () => undefined },
);

export const AGENT_OOM_SCORE_ADJ = 800;

export const RAISE_OOM_SCORE_LINE = `{ echo ${AGENT_OOM_SCORE_ADJ} >/proc/self/oom_score_adj; } 2>/dev/null`;

const LAUNCH_SCRIPT = [RAISE_OOM_SCORE_LINE, 'exec "$@"'].join("\n");

// systemd-run needs XDG_RUNTIME_DIR to reach this user's manager.
const SCOPED_LAUNCH_SCRIPT = [
  RAISE_OOM_SCORE_LINE,
  ': "${XDG_RUNTIME_DIR:=$1}"',
  "export XDG_RUNTIME_DIR",
  "shift",
  'exec "$@"',
].join("\n");

export interface AgentSystemdScope {
  readonly systemdRun: string;
  readonly slice: string;
  readonly unit: string;
  readonly runtimeDir: string;
  readonly options: ReadonlyArray<string>;
}

const quoteShell = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** An executable file for launchers that take a path, not a command line, such as Playwright. */
export function agentScopeLauncherScript(launch: AgentScopeCommand): string {
  const command = [launch.command, ...launch.args].map(quoteShell).join(" ");
  return `#!/bin/sh\nexec ${command} "$@"\n`;
}

/** Exec at every step preserves the agent PID, stdio, and signals; systemd-run places it and descendants in the scope. */
export function agentScopeCommand(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly scope?: AgentSystemdScope | undefined;
}): AgentScopeCommand {
  const { command, args, scope } = input;
  if (scope === undefined) {
    return { command: "/bin/sh", args: ["-c", LAUNCH_SCRIPT, "houston-agent", command, ...args] };
  }
  return {
    command: "/bin/sh",
    args: [
      "-c",
      SCOPED_LAUNCH_SCRIPT,
      "houston-agent",
      scope.runtimeDir,
      scope.systemdRun,
      "--user",
      "--scope",
      "--quiet",
      `--slice=${scope.slice}`,
      `--unit=${scope.unit}`,
      ...scope.options,
      "--",
      command,
      ...args,
    ],
  };
}
