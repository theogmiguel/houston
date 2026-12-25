// @effect-diagnostics nodeBuiltinImport:off -- fake systemd binaries live in a temp dir.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import { AgentScope } from "@houston-app/shared/AgentScope";
import * as HostProcess from "@houston-app/shared/HostProcess";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@houston-app/provider-core/server/ProviderEventLoggers";
import {
  CodexSettings,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { afterEach, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import {
  CodexAppServerClientFactory,
  layerAppServerClientFactory,
  makeCodexAppServerSpawnCommand,
} from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  classifyMemoryKill,
  classifyScope,
  counterRose,
  isSameLiveProcess,
  make,
  ownedAgentSlice,
  parseProcStat,
  selectLeftoverVictims,
  type ProcessStat,
  type ScopeState,
} from "./agentScope.ts";

const GiB = 1024 ** 3;
const decodeCodexSettings = Schema.decodeSync(CodexSettings);
// The slice limits come from total RAM; tests set it instead of reading the host's.
const memory = vi.hoisted(() => ({ total: 16 * 1024 ** 3 }));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  totalmem: () => memory.total,
}));
afterEach(() => {
  memory.total = 16 * GiB;
});

const running: ScopeState = {
  loadState: "loaded",
  activeState: "active",
  result: "success",
  oomKills: 0,
  populated: true,
  localOomKills: 0,
  memoryPeak: 0,
};

describe("classifyScope", () => {
  it("reports an OOM kill only once systemd records it", () => {
    expect(classifyScope({ ...running, activeState: "failed", result: "oom-kill" })).toBe(
      "oom-killed",
    );
    expect(classifyScope({ ...running, oomKills: 1 })).toBe("stopping");
    expect(classifyScope({ ...running, populated: false })).toBe("stopping");
    expect(classifyScope({ ...running, activeState: "deactivating" })).toBe("stopping");
  });
});

describe("classifyMemoryKill", () => {
  const limit = 8 * GiB;

  it("needs the server slice's OOM counter to agree with a full peak", () => {
    const evidence = {
      launch: "limited" as const,
      unitOomKilled: true,
      limitBytes: limit,
      memoryPeak: limit,
      serverSliceOomBaseline: 0,
    };
    // Page cache alone can fill the cap; a global OOM then leaves the counter unchanged.
    expect(classifyMemoryKill({ ...evidence, serverSliceOomNow: 0 })).toEqual({
      kind: "machine",
    });
    expect(classifyMemoryKill({ ...evidence, serverSliceOomNow: 1 })).toEqual({
      kind: "agent-limit",
      limitBytes: limit,
    });
  });

  it("does not claim the agent limit without a peak or a local OOM", () => {
    expect(
      classifyMemoryKill({
        launch: "limited",
        unitOomKilled: true,
        limitBytes: limit,
        memoryPeak: 0,
      }),
    ).toEqual({ kind: "machine" });
  });

  it("names the shared limit when its local counter rose", () => {
    expect(
      classifyMemoryKill({
        launch: "limited",
        unitOomKilled: true,
        limitBytes: limit,
        memoryPeak: 0,
        sharedSliceLocalOomBaseline: 0,
        sharedSliceLocalOomNow: 2,
        sharedSliceMemoryMax: 12 * GiB,
      }),
    ).toEqual({ kind: "shared-limit", limitBytes: 12 * GiB });
  });

  it("keeps the provider's text when the scope was not OOM-killed", () => {
    expect(
      classifyMemoryKill({ launch: "limited", limitBytes: limit, memoryPeak: limit }),
    ).toBeUndefined();
  });

  it("keeps a non-OOM end unclassified when the setting is off", () => {
    // A failed turn that simply ended is not an OOM just because no ceiling applied.
    expect(classifyMemoryKill({ launch: "unbounded" })).toBeUndefined();
    expect(
      classifyMemoryKill({ launch: "unbounded", memoryPeak: limit, localOomKills: 0 }),
    ).toBeUndefined();
    expect(classifyMemoryKill({ launch: "unbounded", unitOomKilled: true })).toEqual({
      kind: "unbounded",
    });
  });

  it("counts a reset counter from zero and an unreadable one as unchanged", () => {
    expect(counterRose(2, 5)).toBe(true);
    expect(counterRose(0, 5)).toBe(false);
    expect(counterRose(undefined, 0)).toBe(false);
  });
});

const stat = (ppid: number, session: number, startTime: number, state = "S"): ProcessStat => ({
  state,
  ppid,
  session,
  startTime,
});

describe("parseProcStat", () => {
  it("reads the fields after a comm containing spaces and parentheses", () => {
    expect(
      parseProcStat("123 (my agent (v2)) S 1 123 456 0 0 0 0 0 0 0 0 0 0 0 0 0 20 0 99"),
    ).toEqual({ state: "S", ppid: 1, session: 456, startTime: 99 });
  });

  it("rejects a line whose comm is unterminated", () => {
    expect(parseProcStat("123 agent S 1 123 456")).toBeUndefined();
  });
});

describe("selectLeftoverVictims", () => {
  const table = new Map<number, ProcessStat>([
    [100, stat(1, 100, 10)],
    [101, stat(100, 100, 11)],
    [102, stat(101, 100, 12)],
    [200, stat(100, 200, 13)],
    [201, stat(200, 200, 14)],
    [300, stat(1, 100, 15)],
    [400, stat(999, 400, 16)],
  ]);

  it("keeps the provider and the descendants still in its session", () => {
    expect(selectLeftoverVictims(100, table)).toEqual([100, 101, 102]);
  });

  it("leaves a setsid subtree alone", () => {
    const victims = selectLeftoverVictims(100, table);
    expect(victims).not.toContain(200);
    expect(victims).not.toContain(201);
  });

  it("leaves a reparented nohup child alone", () => {
    expect(selectLeftoverVictims(100, table)).not.toContain(300);
  });

  it("returns nothing when the provider is already gone", () => {
    expect(selectLeftoverVictims(999, table)).toEqual([]);
  });

  it("does not follow a parent cycle", () => {
    const cyclic = new Map<number, ProcessStat>([
      [100, stat(1, 100, 10)],
      [101, stat(102, 100, 11)],
      [102, stat(101, 100, 12)],
    ]);
    expect(selectLeftoverVictims(100, cyclic)).toEqual([100]);
  });
});

describe("isSameLiveProcess", () => {
  it("accepts the same live process", () => {
    expect(isSameLiveProcess(stat(1, 1, 10), stat(1, 1, 10))).toBe(true);
  });

  it("rejects a pid reused by another process", () => {
    expect(isSameLiveProcess(stat(1, 1, 10), stat(1, 1, 11))).toBe(false);
  });

  it("rejects a process that vanished", () => {
    expect(isSameLiveProcess(stat(1, 1, 10), undefined)).toBe(false);
  });

  it("rejects a zombie that already exited", () => {
    expect(isSameLiveProcess(stat(1, 1, 10), stat(1, 1, 10, "Z"))).toBe(false);
  });
});

interface FakeUnit {
  activeState: string;
  result: string;
  controlGroup?: string;
  mainPid?: number;
  memoryPeak?: number;
}

const withFakeSystemd = <A, E>(
  body: (input: {
    readonly scope: Effect.Success<typeof make>;
    readonly units: Map<string, FakeUnit>;
    readonly calls: ReadonlyArray<ReadonlyArray<string>>;
    readonly stateDir: string;
    readonly cgroupRoot: string;
    readonly procRoot: string;
    readonly failingVerbs: Set<string>;
  }) => Effect.Effect<A, E>,
  // A user manager older than systemd 253 rejects OOMPolicy on scopes.
  {
    oomPolicy = true,
    stopFails = false,
    survivesSignal = [],
    memoryController = true,
    cgroupV1 = false,
    userManager = true,
    showState,
  }: {
    readonly oomPolicy?: boolean;
    readonly stopFails?: boolean;
    readonly survivesSignal?: ReadonlyArray<number>;
    /** Whether the user manager's cgroup.controllers lists memory; false reports no-memory-controller. */
    readonly memoryController?: boolean;
    /** cgroup v1 has no unified line and no memory controller on the user manager. */
    readonly cgroupV1?: boolean;
    /** False answers the systemd-run probes like a host with no systemd user manager. */
    readonly userManager?: boolean;
    /** Rewrites a unit's shown state, so a test can change it between two reads. */
    readonly showState?: (unit: string, state: FakeUnit | undefined) => FakeUnit | undefined;
  } = {},
) =>
  Effect.gen(function* () {
    const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-agent-scope-"));
    for (const name of ["systemd-run", "systemctl", "agent", "kill"]) {
      NodeFS.writeFileSync(NodePath.join(bin, name), "", { mode: 0o755 });
    }
    const cgroupRoot = NodePath.join(bin, "cgroup");
    const procRoot = NodePath.join(bin, "proc");
    NodeFS.mkdirSync(procRoot, { recursive: true });
    // The server reads its own hierarchy once: the user manager's delegated controllers.
    const manager = "user.slice/user-1000.slice/user@1000.service";
    NodeFS.mkdirSync(NodePath.join(procRoot, "self"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(procRoot, "self", "cgroup"),
      cgroupV1
        ? `12:memory:/${manager}\n1:name=systemd:/${manager}\n`
        : `0::/${manager}/app.slice\n`,
    );
    if (!cgroupV1) {
      NodeFS.mkdirSync(NodePath.join(cgroupRoot, manager), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(cgroupRoot, manager, "cgroup.controllers"),
        memoryController ? "cpu io memory pids" : "cpu io pids",
      );
    }
    const units = new Map<string, FakeUnit>();
    const calls: Array<ReadonlyArray<string>> = [];
    const failingVerbs = new Set<string>();
    const remap = (filePath: string) =>
      filePath.startsWith("/proc/")
        ? NodePath.join(procRoot, filePath.slice("/proc/".length))
        : filePath.replace("/sys/fs/cgroup", cgroupRoot);
    const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
    const runner = ProcessRunner.ProcessRunner.of({
      run: ({ args }) =>
        Effect.sync(() => {
          calls.push(args);
          if (!userManager && args.includes("--scope")) return output("", 1);
          if (args[0] === "-TERM" || args[0] === "-KILL") {
            for (const pid of args.slice(1)) {
              if (!survivesSignal.includes(Number(pid))) {
                NodeFS.rmSync(NodePath.join(procRoot, pid, "stat"), { force: true });
              }
            }
            return output("");
          }
          if (!oomPolicy && args.some((arg) => arg.startsWith("--property=OOMPolicy="))) {
            return output("", 1);
          }
          const [, verb, unit = ""] = args;
          if (verb !== undefined && failingVerbs.has(verb)) return output("", 1);
          if (stopFails && verb === "stop") {
            return {
              ...output(""),
              stderr: `Failed to stop ${args.at(-1)}: Unit not loaded.`,
              code: ChildProcessSpawner.ExitCode(5),
            };
          }
          if (verb === "reset-failed") units.delete(unit);
          if (verb !== "show") return output("");
          const shown = units.get(unit);
          const state = showState === undefined ? shown : showState(unit, shown);
          return output(
            state === undefined
              ? "LoadState=not-found\nActiveState=inactive\nResult=success\nMainPID=0\n"
              : `LoadState=loaded\nActiveState=${state.activeState}\nResult=${state.result}\n` +
                  `ControlGroup=${state.controlGroup ?? ""}\nMainPID=${state.mainPid ?? 0}\n` +
                  `MemoryPeak=${state.memoryPeak ?? 0}\n`,
          );
        }),
    });
    const fileSystem = yield* FileSystem.FileSystem;
    const scope = yield* make.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: bin, XDG_RUNTIME_DIR: "/run/user/1" }),
      Effect.provideService(FileSystem.FileSystem, {
        ...fileSystem,
        readFileString: (filePath, encoding) =>
          fileSystem.readFileString(remap(filePath), encoding),
        readDirectory: (filePath) => fileSystem.readDirectory(remap(filePath)),
        writeFileString: (filePath, data, options) =>
          fileSystem.writeFileString(remap(filePath), data, options),
      }),
    );
    const { stateDir } = yield* ServerConfig.ServerConfig;
    return yield* body({ scope, units, calls, stateDir, cgroupRoot, procRoot, failingVerbs }).pipe(
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(bin, { recursive: true, force: true }))),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "houston-agent-scope-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const unitOf = (launch: Pick<ChildProcess.StandardCommand, "args">) =>
  launch.args
    .map(String)
    .find((arg) => arg.startsWith("--unit="))
    ?.slice("--unit=".length) ?? "";

const sliceOf = (launch: { readonly args: ReadonlyArray<string> }) =>
  launch.args.find((arg) => arg.startsWith("--slice="))?.slice("--slice=".length) ?? "";

/** An active scope as systemd and the kernel report it, with the agent itself gone. */
const exitedAgent = (
  units: Map<string, FakeUnit>,
  cgroupRoot: string,
  unit: string,
  { populated, oomKills }: { readonly populated: boolean; readonly oomKills: number | undefined },
) => {
  const controlGroup = `/${unit}`;
  NodeFS.mkdirSync(NodePath.join(cgroupRoot, controlGroup), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(cgroupRoot, controlGroup, "cgroup.events"),
    `populated ${populated ? 1 : 0}\nfrozen 0\n`,
  );
  // An undefined count leaves memory.events unreadable.
  if (oomKills !== undefined) {
    const events = `low 0\nhigh 0\nmax 0\noom ${oomKills}\noom_kill ${oomKills}\noom_group_kill 0\n`;
    NodeFS.writeFileSync(NodePath.join(cgroupRoot, controlGroup, "memory.events"), events);
    NodeFS.writeFileSync(NodePath.join(cgroupRoot, controlGroup, "memory.events.local"), events);
  }
  units.set(unit, { activeState: "active", result: "success", controlGroup });
};

const stopsOf = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter(([, verb]) => verb === "stop");
const signalsOf = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter((args) => args[0] === "-TERM" || args[0] === "-KILL");

/** Writes a /proc/<pid>/stat line with the fields the selection reads. */
const writeProcess = (
  procRoot: string,
  pid: number,
  {
    ppid,
    session,
    startTime,
    state = "S",
  }: {
    readonly ppid: number;
    readonly session: number;
    readonly startTime: number;
    readonly state?: string;
  },
) => {
  const directory = NodePath.join(procRoot, String(pid));
  NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(directory, "stat"),
    `${pid} (agent) ${state} ${ppid} ${ppid} ${session} 0 0 0 0 0 0 0 0 0 0 0 0 0 20 0 ${startTime}\n`,
  );
};

/** Writes /proc/meminfo in the kernel's layout; a string replaces it whole. */
const writeMeminfo = (procRoot: string, swap: number | string) =>
  NodeFS.writeFileSync(
    NodePath.join(procRoot, "meminfo"),
    typeof swap === "string"
      ? swap
      : `MemTotal:       16777216 kB\nSwapTotal:      ${swap} kB\nSwapFree:       ${swap} kB\n`,
  );

const memoryLimitsOf = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls
    .filter(([, verb, , slice]) => verb === "set-property" && slice === "app-houston-agents.slice")
    .map((args) => args.slice(4));

const writeCgroup = (cgroupRoot: string, controlGroup: string, pids: ReadonlyArray<number>) => {
  const directory = NodePath.join(cgroupRoot, controlGroup.replace(/^\//, ""));
  NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(directory, "cgroup.procs"), pids.map(String).join("\n"));
};
/** Writes one cgroup control file; a missing directory is created. */
const writeCgroupText = (
  cgroupRoot: string,
  controlGroup: string,
  file: string,
  contents: string,
) => {
  const directory = NodePath.join(cgroupRoot, controlGroup.replace(/^\//, ""));
  NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(directory, file), contents);
};
const launchCodex = (
  scope: Effect.Success<typeof make>,
  threadId: string,
  servesMultipleThreads = true,
) =>
  makeCodexAppServerSpawnCommand({
    command: "agent",
    args: ["app-server"],
    threadId,
    servesMultipleThreads,
  }).pipe(
    Effect.provideService(AgentScope, scope),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.map((command) => {
      assert(ChildProcess.isStandardCommand(command));
      return command;
    }),
  );

/** A process handle for factory tests that only read the spawned command. */
const inertChildProcessHandle = () =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.succeed({ _tag: "Exited" as const, code: ChildProcessSpawner.ExitCode(0) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

describe("AgentScope service", () => {
  // The agent scope layer is Linux-only. withFakeSystemd fakes systemd, but it still
  // resolves systemctl through a POSIX PATH split under a forced linux platform, and a
  // Windows temp path splits at its drive colon; on win32 no fake call is ever recorded.
  const linuxTest = it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32");
  const linuxLiveTest = it.live.skipIf(HostProcess.Platform.defaultValue() === "win32");
  linuxTest("labels a thread from its newest scope until its next session clears it", () =>
    withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        const first = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(first), { activeState: "failed", result: "oom-kill" });
        const second = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(second), { activeState: "active", result: "success" });
        expect(yield* scope.oomKilled("a")).toBeUndefined();

        units.set(unitOf(second), { activeState: "failed", result: "oom-kill" });
        expect(yield* scope.oomKilled("a")).toEqual({ kind: "machine" });
        units.delete(unitOf(second));
        expect(yield* scope.oomKilled("a")).toEqual({ kind: "machine" });

        yield* scope.clear("a");
        expect(yield* scope.oomKilled("a")).toBeUndefined();
      }),
    ),
  );

  linuxTest(
    "keeps shared Codex scopes running without attributing their OOM to the launch thread",
    () =>
      withFakeSystemd(({ scope, units, calls }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(agent.args).toContain("--property=OOMPolicy=stop");
          units.set(unitOf(agent), { activeState: "failed", result: "oom-kill" });
          expect(yield* scope.oomKilled("a")).toEqual({ kind: "machine" });

          const codex = yield* launchCodex(scope, "a");
          expect(codex.args).toContain("--property=OOMPolicy=continue");
          expect(codex.args).not.toContain("--property=OOMPolicy=stop");
          expect(codex.args).toContain("--property=TimeoutStopSec=10s");
          expect(codex.args).toContain("--collect");
          units.set(unitOf(codex), { activeState: "active", result: "success" });
          expect(yield* scope.oomKilled("a")).toBeUndefined();
          units.set(unitOf(codex), { activeState: "failed", result: "oom-kill" });
          expect(yield* scope.oomKilled("a")).toBeUndefined();
          expect(
            calls.filter(([, verb, unit]) => verb === "show" && unit === unitOf(codex)),
          ).toEqual([]);
        }),
      ),
  );

  for (const oomPolicy of [true, false]) {
    linuxTest(
      `Force stop kills a thread's own scope but never a shared Codex scope (OOM policy ${oomPolicy})`,
      () =>
        withFakeSystemd(
          ({ scope, units, calls, cgroupRoot }) =>
            Effect.gen(function* () {
              const agent = yield* scope.wrap({
                command: "agent",
                args: [],
                name: "t",
                threadId: "a",
              });
              exitedAgent(units, cgroupRoot, unitOf(agent), { populated: true, oomKills: 0 });
              const codex = yield* launchCodex(scope, "b");
              exitedAgent(units, cgroupRoot, unitOf(codex), { populated: true, oomKills: 0 });

              expect(yield* scope.kill("a")).toBe(true);
              expect(
                NodeFS.readFileSync(
                  NodePath.join(cgroupRoot, unitOf(agent), "cgroup.kill"),
                  "utf8",
                ),
              ).toBe("1");
              expect(yield* scope.kill("b")).toBe(false);
              expect(
                NodeFS.existsSync(NodePath.join(cgroupRoot, unitOf(codex), "cgroup.kill")),
              ).toBe(false);
              expect(calls.filter(([, verb]) => verb === "kill")).toEqual([]);
            }),
          { oomPolicy },
        ),
    );
  }

  linuxTest("keeps a running scope while hundreds of other threads launch", () =>
    withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        const live = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "live" });
        units.set(unitOf(live), { activeState: "active", result: "success" });
        for (let index = 0; index < 600; index++) {
          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: `other-${index}` });
        }
        units.set(unitOf(live), { activeState: "failed", result: "oom-kill" });
        expect(yield* scope.oomKilled("live")).toEqual({ kind: "machine" });
      }),
    ),
  );

  linuxTest("delegates every agent scope so rootless containers can manage their cgroups", () =>
    withFakeSystemd(({ scope }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const codex = yield* launchCodex(scope, "a");
        const terminal = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "terminal",
          survivesRestart: true,
        });
        for (const launch of [agent, codex, terminal]) {
          expect(launch.args).toContain("--property=Delegate=yes");
        }
      }),
    ),
  );

  linuxTest("caps agent memory and yields CPU, disk, and tasks to the server", () =>
    withFakeSystemd(({ scope, calls }) =>
      Effect.gen(function* () {
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const setProperties = calls.filter(([, verb]) => verb === "set-property");
        expect(setProperties).toEqual([
          [
            "--user",
            "set-property",
            "--runtime",
            "app-houston-agents.slice",
            "MemoryHigh=infinity",
            expect.stringMatching(/^MemoryMax=\d+$/),
          ],
          [
            "--user",
            "set-property",
            "--runtime",
            "app-houston.slice",
            "CPUWeight=10",
            "IOWeight=10",
            "TasksMax=25%",
          ],
        ]);
      }),
    ),
  );

  linuxTest("lifts MemoryHigh and keeps MemoryMax on a host without swap", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls, procRoot }) =>
      Effect.gen(function* () {
        writeMeminfo(procRoot, 0);
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(memoryLimitsOf(calls)).toEqual([["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`]]);
      }),
    );
  });

  linuxTest("keeps both memory limits on a host with swap when the agent limit is off", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls, procRoot }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit("off");
        writeMeminfo(procRoot, 2 * 1024 ** 2);
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(memoryLimitsOf(calls)).toEqual([
          [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`],
        ]);
      }),
    );
  });

  linuxTest("keeps the slice MemoryMax and gives an agent its own swap-free ceiling", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(agent.args).toContain(`--property=MemoryMax=${8 * GiB}`);
        expect(agent.args).toContain("--property=MemorySwapMax=0");
        expect(agent.args.some((arg) => arg.startsWith("--property=MemoryHigh="))).toBe(false);
        expect(memoryLimitsOf(calls)).toEqual([["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`]]);
      }),
    );
  });

  linuxTest("a chosen GiB value becomes the scope's MemoryMax", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit(12);
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(agent.args).toContain(`--property=MemoryMax=${12 * GiB}`);
        expect(agent.args).toContain("--property=MemorySwapMax=0");
      }),
    );
  });

  linuxTest("off gives the launch no memory property", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit("off");
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(agent.args.some((arg) => arg.startsWith("--property=MemoryMax="))).toBe(false);
        expect(agent.args).not.toContain("--property=MemorySwapMax=0");
      }),
    );
  });

  linuxTest("a launch without a limit leaves the slice lifted while the setting is on", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls }) =>
      Effect.gen(function* () {
        yield* scope.wrap({
          command: "agent",
          args: [],
          name: "terminal",
          survivesRestart: true,
          memoryLimit: "none",
        });
        expect(memoryLimitsOf(calls)).toEqual([["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`]]);
      }),
    );
  });

  linuxTest(
    "keeps MemoryHigh lifted while a swap-free scope runs after the setting turns off",
    () => {
      memory.total = 16 * GiB;
      return withFakeSystemd(({ scope, calls, procRoot, cgroupRoot, units }) =>
        Effect.gen(function* () {
          writeMeminfo(procRoot, 2 * 1024 ** 2);
          units.set("app-houston-agents.slice", {
            activeState: "active",
            result: "success",
            controlGroup: "/app-houston-agents.slice",
          });
          const running = NodePath.join(
            cgroupRoot,
            "app-houston-agents.slice",
            "app-houston-agents-test.slice",
            "houston-claude-1.scope",
          );
          NodeFS.mkdirSync(running, { recursive: true });
          NodeFS.writeFileSync(NodePath.join(running, "memory.swap.max"), "0\n");
          yield* scope.setMemoryLimit("off");
          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(memoryLimitsOf(calls)[0]?.[0]).toBe("MemoryHigh=infinity");
        }),
      );
    },
  );

  linuxTest("restores the slice throttle when the setting is off and nothing is swap-free", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls, procRoot }) =>
      Effect.gen(function* () {
        writeMeminfo(procRoot, 2 * 1024 ** 2);
        yield* scope.setMemoryLimit("off");
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(memoryLimitsOf(calls)).toEqual([
          [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`],
        ]);
      }),
    );
  });

  linuxTest("sets MemoryHigh again when the live slice value drifted", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls, cgroupRoot, units }) =>
      Effect.gen(function* () {
        units.set("app-houston-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/app-houston-agents.slice",
        });
        const slice = NodePath.join(cgroupRoot, "app-houston-agents.slice");
        NodeFS.mkdirSync(slice, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(slice, "memory.high"), String(10 * GiB));
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        // Another server on this user manager restored the throttle: set it again.
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "b" });
        NodeFS.writeFileSync(NodePath.join(slice, "memory.high"), "infinity");
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "c" });
        expect(memoryLimitsOf(calls)).toEqual([
          ["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`],
          ["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`],
          ["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`],
        ]);
      }),
    );
  });

  linuxTest("does not re-apply a throttle the kernel rounded to a page", () => {
    memory.total = 16 * GiB + 1234;
    return withFakeSystemd(({ scope, calls, procRoot, cgroupRoot, units }) =>
      Effect.gen(function* () {
        writeMeminfo(procRoot, 2 * 1024 ** 2);
        yield* scope.setMemoryLimit("off");
        units.set("app-houston-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/app-houston-agents.slice",
        });
        const slice = NodePath.join(cgroupRoot, "app-houston-agents.slice");
        NodeFS.mkdirSync(slice, { recursive: true });
        // The kernel stores byte limits page-granular, so the live value is the target rounded.
        NodeFS.writeFileSync(
          NodePath.join(slice, "memory.high"),
          String(Math.floor((10 * GiB + 1234) / 4096) * 4096),
        );
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "b" });
        expect(memoryLimitsOf(calls)).toEqual([
          [`MemoryHigh=${10 * GiB + 1234}`, `MemoryMax=${12 * GiB + 1234}`],
        ]);
      }),
    );
  });

  linuxTest("a shared Codex app-server gets no per-agent limit, a per-thread one does", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope }) =>
      Effect.gen(function* () {
        const shared = yield* launchCodex(scope, "a", true);
        const perThread = yield* launchCodex(scope, "b", false);
        expect(shared.args.some((arg) => String(arg).startsWith("--property=MemoryMax="))).toBe(
          false,
        );
        expect(shared.args).not.toContain("--property=MemorySwapMax=0");
        expect(perThread.args).toContain(`--property=MemoryMax=${8 * GiB}`);
        expect(perThread.args).toContain("--property=MemorySwapMax=0");
      }),
    );
  });

  linuxTest(
    "the real Codex factory exempts a shared app-server and limits a per-thread one",
    () => {
      memory.total = 16 * GiB;
      const settings = decodeCodexSettings({ binaryPath: "agent" });
      return withFakeSystemd(({ scope, cgroupRoot }) =>
        Effect.gen(function* () {
          const spawned: Array<ChildProcess.StandardCommand> = [];
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.sync(() => {
              assert(ChildProcess.isStandardCommand(command));
              spawned.push(command);
              return inertChildProcessHandle();
            }),
          );
          const factoryLayer = layerAppServerClientFactory.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Layer.succeed(
                  ProviderEventLoggers.ProviderEventLoggers,
                  ProviderEventLoggers.NoOpProviderEventLoggers,
                ),
                Layer.succeed(AgentScope, scope),
              ),
            ),
          );
          const open = (servesMultipleThreads: boolean) =>
            Effect.gen(function* () {
              const factory = yield* CodexAppServerClientFactory;
              return yield* factory.open({
                instanceId: ProviderInstanceId.make("instance-codex-factory"),
                threadId: ThreadId.make("thread-codex-factory"),
                providerSessionId: ProviderSessionId.make("session-codex-factory"),
                runtimePolicy: {
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  cwd: process.cwd(),
                } satisfies ProviderAdapter.ProviderAdapterV2RuntimePolicy,
                settings,
                environment: { PATH: NodePath.dirname(cgroupRoot) },
                servesMultipleThreads,
              });
            }).pipe(Effect.provide(factoryLayer), Effect.scoped);

          yield* open(true);
          const shared = spawned[0];
          assert(shared !== undefined);
          // Scoped, so the absence below is the exemption and not a failed lookup.
          expect(shared.args).toContain("--property=OOMPolicy=continue");
          expect(shared.args.some((arg) => String(arg).startsWith("--property=MemoryMax="))).toBe(
            false,
          );
          expect(shared.args).not.toContain("--property=MemorySwapMax=0");

          yield* open(false);
          const perThread = spawned[1];
          assert(perThread !== undefined);
          expect(perThread.args.some((arg) => String(arg).startsWith("--unit="))).toBe(true);
          expect(perThread.args).toContain(`--property=MemoryMax=${8 * GiB}`);
          expect(perThread.args).toContain("--property=MemorySwapMax=0");
        }),
      );
    },
  );

  it.effect("returns the command unchanged on Windows", () =>
    Effect.gen(function* () {
      const scope = yield* make;
      const launch = yield* scope.wrap({
        command: "agent",
        args: ["x"],
        name: "t",
        threadId: "a",
      });
      expect(launch).toEqual({ command: "agent", args: ["x"] });
      expect(yield* scope.memoryStatus).toEqual({
        limit: { state: "not-enforced", reason: "windows" },
        pressureStop: { state: "not-available", reason: "windows" },
      });
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(
        ProcessRunner.ProcessRunner,
        ProcessRunner.ProcessRunner.of({
          run: () => Effect.die("no process runs on Windows in this test"),
        }),
      ),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "houston-agent-scope-win-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  linuxTest("launches without a scope when there is no systemd user manager", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(
      ({ scope }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({
            command: "agent",
            args: ["x"],
            name: "t",
            threadId: "a",
          });
          expect(agent.unit).toBeUndefined();
          expect(agent.args[0]).toBe("-c");
          expect(agent.args[1]).toContain('exec "$@"');
          expect(agent.args[2]).toBe("houston-agent");
          expect(agent.args.at(-1)).toBe("x");
          expect(yield* scope.memoryStatus).toEqual({
            limit: { state: "not-enforced", reason: "no-user-manager" },
            pressureStop: { state: "not-available", reason: "no-pressure-files" },
          });
        }),
      { userManager: false },
    );
  });

  linuxTest("reports a user manager without the memory controller and adds no limit", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(
      ({ scope }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(agent.args.some((arg) => arg.startsWith("--property=MemoryMax="))).toBe(false);
          expect(agent.args).not.toContain("--property=MemorySwapMax=0");
          expect(yield* scope.memoryStatus).toEqual({
            limit: { state: "not-enforced", reason: "no-memory-controller" },
            pressureStop: { state: "not-available", reason: "no-pressure-files" },
          });
        }),
      { memoryController: false },
    );
  });

  linuxTest("reports a degraded limit on a systemd without scope OOMPolicy", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(
      ({ scope }) =>
        Effect.gen(function* () {
          expect(yield* scope.memoryStatus).toEqual({
            limit: { state: "degraded", reason: "no-oom-policy" },
            pressureStop: { state: "not-available", reason: "no-pressure-files" },
          });
        }),
      { oomPolicy: false },
    );
  });

  linuxTest("reports the pressure stop available and reads the slice's some avg10", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot, procRoot }) =>
      Effect.gen(function* () {
        units.set("app-houston-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/app-houston-agents.slice",
        });
        writeCgroupText(
          cgroupRoot,
          "/app-houston-agents.slice",
          "memory.pressure",
          "some avg10=12.34 avg60=8.00 avg300=4.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
        );
        NodeFS.mkdirSync(NodePath.join(procRoot, "pressure"), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(procRoot, "pressure", "memory"),
          "some avg10=30.00 avg60=20.00 avg300=10.00 total=2\n",
        );
        expect(yield* scope.memoryStatus).toEqual({
          limit: { state: "enforced" },
          pressureStop: { state: "available" },
        });
        expect(yield* scope.slicePressure).toBe(12.34);
      }),
    );
  });

  linuxTest("reports the pressure stop available before the first launch creates the slice", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, procRoot }) =>
      Effect.gen(function* () {
        NodeFS.mkdirSync(NodePath.join(procRoot, "pressure"), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(procRoot, "pressure", "memory"),
          "some avg10=30.00 avg60=20.00 avg300=10.00 total=2\n",
        );
        // A fresh login: the host reports pressure and the agents slice does not exist yet.
        expect(yield* scope.memoryStatus).toEqual({
          limit: { state: "enforced" },
          pressureStop: { state: "available" },
        });
      }),
    );
  });

  linuxTest("does not report the pressure stop without either pressure file", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot, procRoot }) =>
      Effect.gen(function* () {
        units.set("app-houston-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/app-houston-agents.slice",
        });
        NodeFS.mkdirSync(NodePath.join(procRoot, "pressure"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(procRoot, "pressure", "memory"), "some avg10=30.00\n");
        // The host reports pressure but the slice's file is missing.
        expect(yield* scope.memoryStatus).toEqual({
          limit: { state: "enforced" },
          pressureStop: { state: "not-available", reason: "no-pressure-files" },
        });
        NodeFS.rmSync(NodePath.join(procRoot, "pressure", "memory"));
        writeCgroupText(
          cgroupRoot,
          "/app-houston-agents.slice",
          "memory.pressure",
          "some avg10=12.00\n",
        );
        // The slice reports pressure but the host's file is missing.
        expect(yield* scope.memoryStatus).toEqual({
          limit: { state: "enforced" },
          pressureStop: { state: "not-available", reason: "no-pressure-files" },
        });
        expect(yield* scope.slicePressure).toBe(12);
      }),
    );
  });

  linuxTest("lists every launched unit with its threads and anon+shmem", () => {
    memory.total = 16 * GiB;
    const MiB = 1024 ** 2;
    return withFakeSystemd(({ scope, units, cgroupRoot, stateDir }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const perThreadCodex = yield* launchCodex(scope, "b", false);
        const sharedCodex = yield* launchCodex(scope, "c", true);
        const terminal = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "terminal",
          survivesRestart: true,
          memoryLimit: "none",
        });
        // The launched-unit cgroup is the slice's path plus the unit name.
        const agentSlice = ownedAgentSlice(stateDir);
        for (const slice of ["app-houston-agents.slice", agentSlice]) {
          units.set(slice, { activeState: "active", result: "success", controlGroup: `/${slice}` });
        }
        const launches = [
          [agentSlice, unitOf(agent), 100, 20],
          [agentSlice, unitOf(perThreadCodex), 900, 10],
          [agentSlice, unitOf(sharedCodex), 5_000, 10],
          ["app-houston-agents.slice", unitOf(terminal), 50, 10],
        ] as const;
        for (const [slice, unit, anon, shmem] of launches) {
          // Page cache (file) is large everywhere and must not be counted.
          writeCgroupText(
            cgroupRoot,
            `/${slice}/${unit}`,
            "memory.stat",
            `anon ${anon * MiB}\nfile ${9_000 * MiB}\nshmem ${shmem * MiB}\n`,
          );
        }
        const candidates = yield* scope.pressureCandidates;
        const byUnit = new Map(candidates.map((candidate) => [candidate.unit, candidate]));
        expect(byUnit.get(unitOf(agent))).toEqual({
          unit: unitOf(agent),
          threadIds: ["a"],
          memoryLimitNone: false,
          reclaimableBytes: 120 * MiB,
        });
        // A per-thread Codex scope keeps the limit; the shared one is exempt.
        expect(byUnit.get(unitOf(perThreadCodex))?.memoryLimitNone).toBe(false);
        expect(byUnit.get(unitOf(sharedCodex))?.memoryLimitNone).toBe(true);
        expect(byUnit.get(unitOf(terminal))?.threadIds).toEqual([]);
        expect(byUnit.get(unitOf(terminal))?.memoryLimitNone).toBe(true);
      }),
    );
  });

  linuxTest("lists candidates without a systemctl call per registered unit", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, calls, stateDir }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const terminal = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "terminal",
          survivesRestart: true,
          memoryLimit: "none",
        });
        const sharedCodex = yield* launchCodex(scope, "c", true);
        for (const unit of [unitOf(agent), unitOf(terminal), unitOf(sharedCodex)]) {
          units.set(unit, { activeState: "active", result: "success", controlGroup: `/${unit}` });
        }
        // Both slices exist, so a per-unit lookup would have something to show.
        for (const slice of ["app-houston-agents.slice", ownedAgentSlice(stateDir)]) {
          units.set(slice, {
            activeState: "active",
            result: "success",
            controlGroup: `/${slice}`,
          });
        }
        yield* scope.pressureCandidates;
        const unitShows = calls.filter(
          ([, verb, target]) =>
            verb === "show" && target !== undefined && target.startsWith("houston-"),
        );
        expect(unitShows).toEqual([]);
      }),
    );
  });

  linuxTest("a pressure stop kills the unit and records the stop for its thread once", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 0 });
        expect(
          yield* scope.stopForPressure({
            unit,
            measurePercent: 42,
            thresholdPercent: 10,
            stopCount: 1,
          }),
        ).toBe(true);
        expect(NodeFS.readFileSync(NodePath.join(cgroupRoot, unit, "cgroup.kill"), "utf8")).toBe(
          "1",
        );
        expect(yield* scope.pressureStop("a")).toEqual({
          unit,
          measurePercent: 42,
          thresholdPercent: 10,
        });
        expect(yield* scope.pressureStop("a")).toBeUndefined();
      }),
    );
  });

  linuxTest("the pressure entry stops a shared unit that the user stop refuses", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot }) =>
      Effect.gen(function* () {
        const codex = yield* launchCodex(scope, "b", false);
        const unit = unitOf(codex);
        exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 0 });
        expect(yield* scope.kill("b")).toBe(false);
        expect(
          yield* scope.stopForPressure({
            unit,
            measurePercent: 42,
            thresholdPercent: 10,
            stopCount: 1,
          }),
        ).toBe(true);
        expect(yield* scope.pressureStop("b")).toEqual({
          unit,
          measurePercent: 42,
          thresholdPercent: 10,
        });
      }),
    );
  });

  linuxTest("drops a recorded pressure stop at the thread's next launch or clear", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot }) =>
      Effect.gen(function* () {
        const stop = (unit: string) =>
          scope.stopForPressure({ unit, measurePercent: 42, thresholdPercent: 10, stopCount: 1 });
        const first = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        exitedAgent(units, cgroupRoot, unitOf(first), { populated: true, oomKills: 0 });
        yield* stop(unitOf(first));
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(yield* scope.pressureStop("a")).toBeUndefined();

        const third = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        exitedAgent(units, cgroupRoot, unitOf(third), { populated: true, oomKills: 0 });
        yield* stop(unitOf(third));
        yield* scope.clear("a");
        expect(yield* scope.pressureStop("a")).toBeUndefined();
      }),
    );
  });

  const writeScopeEvents = (
    cgroupRoot: string,
    controlGroup: string,
    { localOom }: { readonly localOom: number },
  ) => {
    const directory = NodePath.join(cgroupRoot, controlGroup.replace(/^\//, ""));
    NodeFS.mkdirSync(directory, { recursive: true });
    const events = `low 0\nhigh 0\nmax 0\noom ${localOom}\noom_kill ${localOom}\noom_group_kill 0\n`;
    NodeFS.writeFileSync(NodePath.join(directory, "memory.events"), events);
    NodeFS.writeFileSync(NodePath.join(directory, "memory.events.local"), events);
  };

  linuxTest("names the agent's own limit from its scope's local OOM counter", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        writeScopeEvents(cgroupRoot, `/${unit}`, { localOom: 1 });
        units.set(unit, {
          activeState: "failed",
          result: "oom-kill",
          controlGroup: `/${unit}`,
        });
        expect(yield* scope.oomKilled("a")).toEqual({
          kind: "agent-limit",
          limitBytes: 8 * GiB,
        });
      }),
    );
  });

  linuxTest("names the agent's limit from a full peak only when the server slice rose", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot, stateDir }) =>
      Effect.gen(function* () {
        units.set(ownedAgentSlice(stateDir), {
          activeState: "active",
          result: "success",
          controlGroup: "/owned",
        });
        writeScopeEvents(cgroupRoot, "/owned", { localOom: 0 });
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        units.set(unit, {
          activeState: "failed",
          result: "oom-kill",
          controlGroup: `/${unit}`,
          memoryPeak: 8 * GiB,
        });
        // Page cache alone can fill the cap: without a rise in the server slice, it is the machine.
        expect(yield* scope.oomKilled("a")).toEqual({ kind: "machine" });

        const second = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "b" });
        const secondUnit = unitOf(second);
        writeScopeEvents(cgroupRoot, "/owned", { localOom: 1 });
        units.set(secondUnit, {
          activeState: "failed",
          result: "oom-kill",
          controlGroup: `/${secondUnit}`,
          memoryPeak: 8 * GiB,
        });
        expect(yield* scope.oomKilled("b")).toEqual({
          kind: "agent-limit",
          limitBytes: 8 * GiB,
        });
      }),
    );
  });

  linuxTest("names the shared agents limit when its local counter rose", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units, cgroupRoot }) =>
      Effect.gen(function* () {
        units.set("app-houston-agents.slice", {
          activeState: "active",
          result: "success",
          controlGroup: "/shared",
        });
        writeScopeEvents(cgroupRoot, "/shared", { localOom: 0 });
        NodeFS.writeFileSync(NodePath.join(cgroupRoot, "shared", "memory.max"), String(26.5 * GiB));
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        writeScopeEvents(cgroupRoot, "/shared", { localOom: 1 });
        units.set(unit, {
          activeState: "failed",
          result: "oom-kill",
          controlGroup: `/${unit}`,
          memoryPeak: 2 * GiB,
        });
        expect(yield* scope.oomKilled("a")).toEqual({
          kind: "shared-limit",
          limitBytes: 26.5 * GiB,
        });
      }),
    );
  });

  linuxTest("keeps the provider's OOM text when the agent limit is off", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit("off");
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        units.set(unit, { activeState: "failed", result: "oom-kill" });
        expect(yield* scope.oomKilled("a")).toEqual({ kind: "unbounded" });
      }),
    );
  });

  linuxTest("does not label a plain failed turn as an OOM when the agent limit is off", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, units }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit("off");
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        units.set(unitOf(agent), { activeState: "failed", result: "exit-code" });
        expect(yield* scope.oomKilled("a")).toBeUndefined();
      }),
    );
  });

  linuxLiveTest("keeps a local OOM captured while stopping after its cgroup is gone", () => {
    memory.total = 16 * GiB;
    let unit = "";
    let cgroupRoot = "";
    let units: Map<string, FakeUnit> = new Map();
    let shows = 0;
    return withFakeSystemd(
      ({ scope, units: fakeUnits, cgroupRoot: root }) =>
        Effect.gen(function* () {
          cgroupRoot = root;
          units = fakeUnits;
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          unit = unitOf(agent);
          writeScopeEvents(cgroupRoot, `/${unit}`, { localOom: 1 });
          units.set(unit, {
            activeState: "deactivating",
            result: "success",
            controlGroup: `/${unit}`,
          });
          // The first poll captures the counter while the cgroup exists, then the second
          // read finds the cgroup gone and the unit failed without an OOM result.
          expect(yield* scope.oomKilled("a")).toEqual({
            kind: "agent-limit",
            limitBytes: 8 * GiB,
          });
        }),
      {
        showState: (shown, state) => {
          if (shown !== unit || state === undefined) return state;
          shows += 1;
          if (shows === 1) return state;
          NodeFS.rmSync(NodePath.join(cgroupRoot, unit), { recursive: true, force: true });
          const failed = { activeState: "failed", result: "exit-code" };
          units.set(unit, failed);
          return failed;
        },
      },
    );
  });

  linuxTest("applies the memory limits again when swap is removed or added", () => {
    memory.total = 16 * GiB;
    return withFakeSystemd(({ scope, calls, procRoot }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit("off");
        const launch = scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const throttled = [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`];
        const lifted = ["MemoryHigh=infinity", `MemoryMax=${12 * GiB}`];
        writeMeminfo(procRoot, 2 * 1024 ** 2);
        yield* launch;
        yield* launch;
        writeMeminfo(procRoot, 0);
        yield* launch;
        yield* launch;
        writeMeminfo(procRoot, 1024);
        yield* launch;
        expect(memoryLimitsOf(calls)).toEqual([throttled, lifted, throttled]);
      }),
    );
  });

  const unreadableMeminfo: ReadonlyArray<{
    readonly label: string;
    readonly meminfo: string | undefined;
  }> = [
    { label: "an unreadable memory reading", meminfo: undefined },
    { label: "a memory reading without SwapTotal", meminfo: "MemTotal:       16777216 kB\n" },
    { label: "a malformed memory reading", meminfo: "SwapTotal:      none kB\n" },
  ];
  // Tests made by skipIf have no each().
  for (const { label, meminfo } of unreadableMeminfo) {
    linuxTest(`keeps the throttle on ${label}`, () => {
      memory.total = 16 * GiB;
      return withFakeSystemd(({ scope, calls, procRoot }) =>
        Effect.gen(function* () {
          yield* scope.setMemoryLimit("off");
          if (meminfo !== undefined) writeMeminfo(procRoot, meminfo);
          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          expect(memoryLimitsOf(calls)).toEqual([
            [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`],
          ]);
        }),
      );
    });
  }

  linuxTest("follows a live memory change and warns once while the update fails", () => {
    memory.total = 16 * GiB;
    const warnings: Array<unknown> = [];
    const logger = Logger.make(({ message, logLevel }) => {
      if (logLevel === "Warn") warnings.push(message);
    });
    return withFakeSystemd(({ scope, calls, procRoot, failingVerbs }) =>
      Effect.gen(function* () {
        yield* scope.setMemoryLimit("off");
        writeMeminfo(procRoot, 2 * 1024 ** 2);
        const launch = scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        yield* launch;
        // A VM balloon or a container resize grows RAM while the server keeps running.
        memory.total = 22 * GiB;
        failingVerbs.add("set-property");
        const failedLaunch = yield* launch;
        yield* launch;
        failingVerbs.delete("set-property");
        yield* launch;
        yield* launch;
        const grown = [`MemoryHigh=${16 * GiB}`, `MemoryMax=${18 * GiB}`];
        expect(memoryLimitsOf(calls)).toEqual([
          [`MemoryHigh=${10 * GiB}`, `MemoryMax=${12 * GiB}`],
          grown,
          grown,
          grown,
        ]);
        expect(unitOf(failedLaunch)).toMatch(/^houston-t-/);
        expect(
          warnings.flat().filter((m) => m === "Could not set resource limits on an agents slice"),
        ).toHaveLength(1);
      }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false }))),
    );
  });

  linuxTest("stops a previous server's agent session and leaves detached work running", () =>
    withFakeSystemd(({ scope, units, calls, stateDir, cgroupRoot, procRoot }) =>
      Effect.gen(function* () {
        const slice = "/app-houston-agents-test.slice";
        const unit = "houston-claude-abcd1234.scope";
        units.set(ownedAgentSlice(stateDir), {
          activeState: "active",
          result: "success",
          controlGroup: slice,
        });
        units.set(unit, {
          activeState: "active",
          result: "success",
          controlGroup: `${slice}/${unit}`,
          mainPid: 100,
        });
        writeCgroup(cgroupRoot, slice, []);
        NodeFS.writeFileSync(NodePath.join(cgroupRoot, slice, "cgroup.events"), "populated 1\n");
        writeCgroup(cgroupRoot, `${slice}/${unit}`, [100, 101, 102, 200, 201, 300]);
        writeProcess(procRoot, 100, { ppid: 1, session: 100, startTime: 10 });
        writeProcess(procRoot, 101, { ppid: 100, session: 100, startTime: 11 });
        writeProcess(procRoot, 102, { ppid: 101, session: 100, startTime: 12 });
        // A setsid app, its own child, and a nohup job reparented out of the tree.
        writeProcess(procRoot, 200, { ppid: 100, session: 200, startTime: 13 });
        writeProcess(procRoot, 201, { ppid: 200, session: 200, startTime: 14 });
        writeProcess(procRoot, 300, { ppid: 1, session: 100, startTime: 15 });

        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });

        expect(signalsOf(calls)).toEqual([["-TERM", "100", "101", "102"]]);
        expect(stopsOf(calls)).toEqual([]);
        expect(sliceOf(agent)).toBe(ownedAgentSlice(stateDir));
        for (const pid of [200, 201, 300]) {
          expect(NodeFS.existsSync(NodePath.join(procRoot, String(pid), "stat"))).toBe(true);
        }
        for (const pid of [100, 101, 102]) {
          expect(NodeFS.existsSync(NodePath.join(procRoot, String(pid), "stat"))).toBe(false);
        }

        const terminal = yield* scope.wrap({
          command: "agent",
          args: [],
          name: "terminal",
          survivesRestart: true,
        });
        expect(sliceOf(terminal)).toBe("app-houston-agents.slice");
        expect(signalsOf(calls)).toHaveLength(1);
      }),
    ),
  );

  it.effect("leaves a leftover scope alone when its provider already exited", () =>
    withFakeSystemd(({ scope, units, calls, stateDir, cgroupRoot, procRoot }) =>
      Effect.gen(function* () {
        const slice = "/app-houston-agents-test.slice";
        const unit = "houston-claude-abcd1234.scope";
        units.set(ownedAgentSlice(stateDir), {
          activeState: "active",
          result: "success",
          controlGroup: slice,
        });
        units.set(unit, {
          activeState: "active",
          result: "success",
          controlGroup: `${slice}/${unit}`,
          mainPid: 0,
        });
        writeCgroup(cgroupRoot, slice, []);
        NodeFS.writeFileSync(NodePath.join(cgroupRoot, slice, "cgroup.events"), "populated 1\n");
        writeCgroup(cgroupRoot, `${slice}/${unit}`, [200]);
        writeProcess(procRoot, 200, { ppid: 1, session: 200, startTime: 13 });

        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });

        expect(signalsOf(calls)).toEqual([]);
        expect(NodeFS.existsSync(NodePath.join(procRoot, "200", "stat"))).toBe(true);
      }),
    ),
  );

  linuxLiveTest("force-kills a provider that ignores SIGTERM", () =>
    withFakeSystemd(
      ({ scope, units, calls, stateDir, cgroupRoot, procRoot }) =>
        Effect.gen(function* () {
          const slice = "/app-houston-agents-test.slice";
          const unit = "houston-claude-abcd1234.scope";
          units.set(ownedAgentSlice(stateDir), {
            activeState: "active",
            result: "success",
            controlGroup: slice,
          });
          units.set(unit, {
            activeState: "active",
            result: "success",
            controlGroup: `${slice}/${unit}`,
            mainPid: 100,
          });
          writeCgroup(cgroupRoot, slice, []);
          NodeFS.writeFileSync(NodePath.join(cgroupRoot, slice, "cgroup.events"), "populated 1\n");
          writeCgroup(cgroupRoot, `${slice}/${unit}`, [100]);
          writeProcess(procRoot, 100, { ppid: 1, session: 100, startTime: 10 });

          yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });

          expect(signalsOf(calls)).toEqual([
            ["-TERM", "100"],
            ["-KILL", "100"],
          ]);
        }),
      { survivesSignal: [100] },
    ),
  );

  linuxTest("stops leftover processes only in an active agent scope", () =>
    withFakeSystemd(({ scope, units, calls, cgroupRoot }) =>
      Effect.gen(function* () {
        const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        const unit = unitOf(agent);
        expect(agent.unit).toBe(unit);

        yield* scope.stop("session-2.scope");
        expect(calls.some((args) => args.includes("session-2.scope"))).toBe(false);
        yield* scope.stop(unit);
        exitedAgent(units, cgroupRoot, unit, { populated: false, oomKills: 0 });
        yield* scope.stop(unit);
        exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 0 });
        units.get(unit)!.activeState = "deactivating";
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([]);

        units.get(unit)!.activeState = "active";
        yield* scope.stop(unit);
        expect(stopsOf(calls)).toEqual([["--user", "stop", "--no-block", unit]]);
        expect(yield* scope.oomKilled("a")).toBeUndefined();
      }),
    ),
  );

  for (const oomPolicy of [true, false]) {
    linuxTest(`cleans up an OOM exit without losing its diagnosis (OOMPolicy=${oomPolicy})`, () =>
      withFakeSystemd(
        ({ scope, units, calls, cgroupRoot }) =>
          Effect.gen(function* () {
            const agent = yield* scope.wrap({
              command: "agent",
              args: [],
              name: "t",
              threadId: "a",
            });
            const unit = unitOf(agent);
            exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: undefined });
            yield* scope.stop(unit);
            expect(stopsOf(calls)).toEqual(
              oomPolicy ? [] : [["--user", "stop", "--no-block", unit]],
            );

            // The kernel records the kill before systemd records the OOM result.
            exitedAgent(units, cgroupRoot, unit, { populated: true, oomKills: 1 });
            yield* scope.stop(unit);
            expect(stopsOf(calls)).toHaveLength(oomPolicy ? 0 : 2);

            if (oomPolicy) {
              units.set(unit, { activeState: "failed", result: "oom-kill" });
              expect(yield* scope.oomKilled("a")).toEqual({ kind: "machine" });
              units.delete(unit);
              expect(yield* scope.oomKilled("a")).toEqual({ kind: "machine" });
            }
          }),
        { oomPolicy },
      ),
    );
  }

  linuxTest("reports failed daemon cleanup without failing session teardown", () => {
    const warnings: Array<unknown> = [];
    const logger = Logger.make(({ message }) => {
      warnings.push(message);
    });
    return withFakeSystemd(
      ({ scope, units, cgroupRoot }) =>
        Effect.gen(function* () {
          const agent = yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
          exitedAgent(units, cgroupRoot, unitOf(agent), { populated: true, oomKills: 0 });
          yield* scope.stop(unitOf(agent));
          expect(warnings.flat()).toContain("Could not stop an exited agent's scope");
        }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false }))),
      { stopFails: true },
    );
  });

  it.effect("leaves a quiet slice alone", () =>
    withFakeSystemd(({ scope, calls }) =>
      Effect.gen(function* () {
        yield* scope.wrap({ command: "agent", args: [], name: "t", threadId: "a" });
        expect(signalsOf(calls)).toEqual([]);
        expect(stopsOf(calls)).toEqual([]);
      }),
    ),
  );
});
