#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Standalone Node script.
/**
 * Keystroke-to-screen latency for the terminal drawer, on Linux and Windows: launches the
 * built desktop app on a throwaway root, types into a real drawer terminal over the server
 * PTY, and stamps paint as the first frame where the cursor cell and its neighbour both
 * changed. Usage: node scripts/measure-terminal-latency.ts [--help].
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  KEY_PHASE_SEED,
  LOAD_INTERVAL_MS,
  MAX_LOAD_SPLITS,
  MAX_TERMINALS_PER_GROUP,
  createSeededRandom,
  displayRefusal,
  flagValue,
  keyPhaseDelayMs,
  keyringRefusal,
  lineResetFor,
  loadProgramInvocation,
  meanOf,
  measuredSurfaceStampFilter,
  mergeSegmentStamps,
  pairServerStamps,
  parseLoadThreads,
  parseShellFlag,
  pathInside,
  resetProgramForDefaultShell,
  rootRefusal,
  shellCommand,
  summarizeLatency,
  summarizeSegments,
  type KeyStamp,
  type LatencySummary,
  type PaintStamp,
  type ProbeStamp,
  type SegmentMerge,
  type SegmentSummary,
} from "./measure-terminal-latency/helpers.ts";
import {
  probeHookSource,
  recorderSource,
  surfaceSinkSource,
} from "./measure-terminal-latency/recorder.ts";
import { echoProgramSource, loadProgramSource } from "./measure-terminal-latency/programs.ts";

/** The page globals the injected sources create; no DOM lib in this Node project. */
interface PageSurface {
  readonly canvas: {
    readonly parentElement: { querySelector(selector: string): { focus(): void } | null } | null;
  };
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly padding: number;
  readonly originY: number;
  readonly visible: boolean;
  readonly cursor: () => { readonly x: number; readonly y: number; readonly visible: boolean };
  /** Assigned by the renderer's surface registration; renderer stamps carry it. */
  readonly latencySurfaceId?: number;
}

interface RecorderResult {
  readonly seq: number;
  readonly cursor: { readonly x: number; readonly y: number };
  readonly keydownMs: number | null;
  readonly paintMs: number;
  /** When the read task saw the paint: an upper bound for paintMs. */
  readonly paintReadMs: number | null;
  readonly totalMs: number | null;
  readonly frames: number;
  readonly meanFrameMs: number | null;
}

interface RecorderStats {
  readonly frames: number;
  readonly meanFrameIntervalMs: number | null;
  readonly meanReadMs: number | null;
}

interface Recorder {
  arm(index: number, seq: number): void;
  take(seq: number): RecorderResult | null;
  cancel(seq: number): void;
  steady(index: number): Promise<boolean>;
  nullRun(frames: number): Promise<{ frames: number; readMs: number }>;
  stats(): RecorderStats;
}

declare global {
  // eslint-disable-next-line no-var -- page globals are var by the injected-source contract
  var __houstonTerminalLatencySurfaceSink: PageSurface[] | undefined;
  // eslint-disable-next-line no-var -- page globals are var by the injected-source contract
  var __houstonTerminalLatencyStamps: ProbeStamp[] | undefined;
  // eslint-disable-next-line no-var -- page globals are var by the injected-source contract
  var __houstonTerminalLatencyRecorder: Recorder | undefined;
}

interface ElectronHandle {
  close(): Promise<void>;
  process(): NodeChildProcess.ChildProcess | undefined;
}

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const desktopDir = NodePath.join(repoRoot, "apps", "desktop");
const desktopEntry = NodePath.join(desktopDir, "dist-electron", "main.cjs");
const serverEntry = NodePath.join(repoRoot, "apps", "server", "dist", "bin.mjs");

// oxlint-disable-next-line houston/no-global-process-runtime -- Standalone Node script has no Effect runtime.
const platform = process.platform;
const isWindows = platform === "win32";

const args = process.argv.slice(2);
const has = (name: string): boolean => args.includes(`--${name}`);

function refuse(message: string): never {
  console.error(`measure-terminal-latency: ${message}`);
  process.exit(1);
}

function flag(name: string): string | undefined {
  const parsed = flagValue(args, name);
  if (!parsed.ok) refuse(parsed.message);
  return parsed.value;
}

function unwrap<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly message: string },
): T {
  if (!result.ok) refuse(result.message);
  return result.value;
}

if (has("help")) {
  console.log(
    [
      "usage: node scripts/measure-terminal-latency.ts [--load-threads N] [--keys K] [--segments] [--out DIR] [--shell default]",
      "  --load-threads N  visible drawer splits running the Node load program (default 3, maximum 3)",
      "  --keys K          measured keystrokes after 10 warm-up (default 100)",
      "  --segments        split the total into keydown->write, write->echo, echo->core write, core write->paint",
      "  --out DIR         write the JSON report under DIR (default: a temporary file outside the run root)",
      "  --shell default   add a labelled scenario measured at the platform shell prompt",
      "                    (the shell needs a free pane, so at most 2 load splits)",
      "",
      "The desktop app must be built (pnpm build:desktop) and the Electron runtime installed.",
      "On Linux this runs only under scripts/with-test-keyring.sh (private bus and throwaway",
      "keyring): the host gets --password-store=gnome-libsecret and the display back.",
      "HOUSTON_HOME/HOME/XDG dirs (and, on Windows, USERPROFILE/APPDATA/LOCALAPPDATA) are",
      "temporary under the run root; provider homes are cleared; ~/.houston is untouched;",
      "only processes this script spawned (or the server's recorded PID) are ever signalled.",
    ].join("\n"),
  );
  process.exit(0);
}

// Flags: refuse before starting anything.

function numericFlag(name: string, fallback: number): number {
  if (!has(name)) return fallback;
  const raw = flag(name);
  const value = raw === undefined ? Number.NaN : Number(raw);
  if (raw === undefined || !Number.isInteger(value) || value < 1) {
    refuse(`--${name} expects a positive whole number, got "${raw ?? ""}"`);
  }
  return value;
}

const measuredKeys = numericFlag("keys", 100);
const segmentsRequested = has("segments");
const outFlag = flag("out");

const loadThreads = unwrap(parseLoadThreads(flag("load-threads")));
const shellFlag = unwrap(parseShellFlag(flag("shell")));

// The platform default shell, named the way the reset-key resolver understands it.
const defaultShellName = isWindows ? "pwsh" : (process.env.SHELL ?? "bash");
const shellProgram =
  shellFlag === "default" ? resetProgramForDefaultShell(defaultShellName) : undefined;
if (shellFlag === "default") {
  // Both refusals happen here, before the root exists: a run that would fail them must
  // not first spend the idle and loaded scenarios and then discard their data.
  if (shellProgram === undefined) {
    refuse(
      `--shell default is not supported for the platform default shell "${defaultShellName}": ` +
        `it is neither bash nor PowerShell/PSReadLine, so no line-reset key is defined`,
    );
  }
  if (loadThreads + 2 > MAX_TERMINALS_PER_GROUP) {
    refuse(
      `--shell default needs one free pane for its shell: ${MAX_TERMINALS_PER_GROUP} per group ` +
        `including the measured one, so at most ${MAX_TERMINALS_PER_GROUP - 2} load splits`,
    );
  }
}

// Preflight: named refusals, nothing started.

if (!NodeFS.existsSync(desktopEntry)) {
  refuse(`the desktop app is not built at ${desktopEntry}; run \`pnpm build:desktop\` first`);
}
if (segmentsRequested && !NodeFS.existsSync(serverEntry)) {
  refuse(`--segments needs the built server at ${serverEntry}; run \`pnpm build\` first`);
}

const desktopRequire = NodeModule.createRequire(NodePath.join(desktopDir, "package.json"));

let electronPath: string;
try {
  const resolved = desktopRequire("electron") as unknown;
  if (typeof resolved !== "string" || !NodeFS.existsSync(resolved)) {
    refuse(
      "the Electron runtime is missing; run `pnpm --filter @houston-app/desktop exec node scripts/ensure-electron-runtime.mjs`",
    );
  }
  electronPath = resolved;
} catch (cause) {
  refuse(`cannot resolve the Electron runtime: ${(cause as Error).message}`);
}

const display = process.env.HOUSTON_TEST_KEYRING_DISPLAY || process.env.DISPLAY;
const waylandDisplay =
  process.env.HOUSTON_TEST_KEYRING_WAYLAND_DISPLAY || process.env.WAYLAND_DISPLAY;
const displayProblem = displayRefusal({ platform, display, waylandDisplay });
if (displayProblem !== undefined) refuse(displayProblem);

const keyringProblem = keyringRefusal({
  platform,
  testKeyring: process.env.HOUSTON_TEST_KEYRING === "1",
  busAddress: Boolean(process.env.DBUS_SESSION_BUS_ADDRESS),
});
if (keyringProblem !== undefined) refuse(keyringProblem);

// The harness resolves its own Node binary for the echo and the load program, so the two
// platforms differ only in Houston's path and the PTY (ConPTY on Windows).
const nodePath = process.execPath;

// Isolated root and environment (scripts/profile-startup.mjs's D0 conventions).

const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-terminal-latency-"));

function removeRoot(): void {
  NodeFS.rmSync(root, { force: true, recursive: true });
}

const houstonHome = NodePath.join(NodeOS.homedir(), ".houston");
const rootProblem = rootRefusal(root, houstonHome);
if (rootProblem !== undefined) {
  removeRoot();
  refuse(rootProblem);
}

const baseDir = NodePath.join(root, "houston");

function isolatedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const home = NodePath.join(root, "home");
  const config = NodePath.join(root, "config");
  const cache = NodePath.join(root, "cache");
  const data = NodePath.join(root, "data");
  const state = NodePath.join(root, "state");
  const directories = [home, config, cache, data, state];
  let windowsProfile = {};
  if (isWindows) {
    const appData = NodePath.join(home, "AppData", "Roaming");
    const localAppData = NodePath.join(home, "AppData", "Local");
    directories.push(appData, localAppData);
    windowsProfile = { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData };
  }
  for (const directory of directories) NodeFS.mkdirSync(directory, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    XDG_DATA_HOME: data,
    XDG_STATE_HOME: state,
    ...windowsProfile,
    ...extra,
  };
  // An inherited provider-home override would keep the app reading the real
  // directories despite the isolated HOME (AD-E13-960-6).
  for (const name of [
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_PLUGIN_CACHE_DIR",
    "CODEX_HOME",
    "NODE_COMPILE_CACHE",
    "ZDOTDIR",
  ]) {
    delete env[name];
  }
  return env;
}

function desktopDisplayEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (display) env.DISPLAY = display;
  if (waylandDisplay) {
    const sessionRuntimeDir =
      process.env.HOUSTON_TEST_KEYRING_SESSION_RUNTIME_DIR || process.env.XDG_RUNTIME_DIR;
    env.WAYLAND_DISPLAY = NodePath.isAbsolute(waylandDisplay)
      ? waylandDisplay
      : NodePath.join(sessionRuntimeDir ?? "", waylandDisplay);
  }
  return env;
}

// Process bookkeeping: only children we spawned, or the server's recorded PID.

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  predicate: () => Promise<T | undefined> | T | undefined,
  timeoutMs: number,
  intervalMs = 10,
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value !== undefined && value !== false) return value;
    await wait(intervalMs);
  }
  return undefined;
}

function killTree(child: NodeChildProcess.ChildProcess, signal: NodeJS.Signals): void {
  // Only ever the process this script spawned, never a PID picked by name.
  if (child.pid === undefined) return;
  if (isWindows) {
    NodeChildProcess.spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

function positivePid(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Stops the server only through the PID its runtime record names, inside the root. */
async function stopServerFromRuntime(): Promise<string | undefined> {
  const runtimePath = NodePath.join(baseDir, "userdata", "server-runtime.json");
  if (!NodeFS.existsSync(runtimePath)) return undefined;
  if (!pathInside(root, runtimePath)) return `refused ${runtimePath}: outside the run root`;
  let runtime: { pid?: unknown };
  try {
    runtime = JSON.parse(NodeFS.readFileSync(runtimePath, "utf8")) as { pid?: unknown };
  } catch (cause) {
    return `could not read ${runtimePath}: ${(cause as Error).message}`;
  }
  if (!positivePid(runtime.pid)) {
    return `refused ${runtimePath}: pid is not a positive integer (${String(runtime.pid)})`;
  }
  const pid = runtime.pid;
  if (isWindows) {
    NodeChildProcess.spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
      windowsHide: true,
    });
    return undefined;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return undefined;
  }
  const exited = await waitFor(
    () => {
      try {
        process.kill(pid, 0);
        return undefined;
      } catch {
        return true;
      }
    },
    10_000,
    50,
  );
  if (!exited) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  return undefined;
}

let electronApp: ElectronHandle | undefined;
let stoppingForSignal = false;

async function cleanup(): Promise<void> {
  if (electronApp !== undefined) {
    const app = electronApp;
    electronApp = undefined;
    try {
      await Promise.race([
        app.close(),
        wait(10_000).then(() => Promise.reject(new Error("timeout"))),
      ]);
    } catch {
      const child = app.process();
      if (child !== undefined) killTree(child, "SIGKILL");
    }
  }
  const serverProblem = await stopServerFromRuntime();
  if (serverProblem !== undefined) console.error(`measure-terminal-latency: ${serverProblem}`);
  removeRoot();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stoppingForSignal) return;
    stoppingForSignal = true;
    void cleanup().finally(() => process.exit(130));
  });
}

// Machine and build identity.

interface BundleIdentity {
  readonly name: string;
  readonly path: string;
  readonly modifiedAt: string | undefined;
  /** The bundle predates HEAD's commit: it may not contain HEAD's code at all. */
  readonly olderThanHead: boolean;
}

interface BuildIdentity {
  readonly commit: string;
  /** `git describe --always --dirty`: the commit plus `-dirty` for an uncommitted tree. */
  readonly describe: string;
  readonly dirty: boolean;
  readonly bundles: ReadonlyArray<BundleIdentity>;
}

function gitOutput(arguments_: ReadonlyArray<string>): string | undefined {
  const result = NodeChildProcess.spawnSync("git", arguments_, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/**
 * What was launched, not just what is checked out: the commit, whether the tree had
 * uncommitted changes, and each bundle's mtime against HEAD's commit time. A report that
 * names only HEAD would misidentify a run of an uncommitted harness or a stale build.
 */
function buildIdentity(): BuildIdentity {
  const commit = gitOutput(["rev-parse", "HEAD"]) ?? "unknown";
  const describe = gitOutput(["describe", "--always", "--dirty"]) ?? commit;
  const dirty = (gitOutput(["status", "--porcelain"]) ?? "").length > 0;
  const committedAt = Number(gitOutput(["log", "-1", "--format=%ct"]) ?? "0") * 1000;
  const bundles = [
    { name: "desktop", path: desktopEntry },
    { name: "server", path: serverEntry },
  ].map((bundle): BundleIdentity => {
    let modifiedAt: string | undefined;
    let modifiedMs = 0;
    try {
      modifiedMs = NodeFS.statSync(bundle.path).mtimeMs;
      modifiedAt = new Date(modifiedMs).toISOString();
    } catch {
      modifiedAt = undefined;
    }
    return {
      name: bundle.name,
      path: bundle.path,
      modifiedAt,
      olderThanHead: committedAt > 0 && modifiedMs > 0 && modifiedMs < committedAt,
    };
  });
  return { commit, describe, dirty, bundles };
}

function readVersion(): string {
  try {
    const desktopPackage = JSON.parse(
      NodeFS.readFileSync(NodePath.join(desktopDir, "package.json"), "utf8"),
    ) as { version?: string };
    return desktopPackage.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

function cpuTimes(): { busy: number; total: number } {
  const cpu = NodeOS.cpus();
  const total = cpu.reduce(
    (sum, core) =>
      sum + core.times.user + core.times.nice + core.times.sys + core.times.irq + core.times.idle,
    0,
  );
  const busy = cpu.reduce(
    (sum, core) => sum + core.times.user + core.times.nice + core.times.sys + core.times.irq,
    0,
  );
  return { busy, total };
}

/**
 * The load at the sample. `/proc/loadavg` is a real one-minute average on Linux; elsewhere
 * (Windows) the CPU times are cumulative since boot, so one read says nothing about the
 * current load: two reads a second apart give the busy share of that window instead.
 */
async function sampleLoad(): Promise<{ oneMinute?: number; cpuBusyPercent?: number }> {
  try {
    return { oneMinute: Number(NodeFS.readFileSync("/proc/loadavg", "utf8").split(" ")[0]) };
  } catch {
    const before = cpuTimes();
    await wait(1_000);
    const after = cpuTimes();
    const total = after.total - before.total;
    const busy = after.busy - before.busy;
    return { cpuBusyPercent: total <= 0 ? 0 : Math.round((busy / total) * 10000) / 100 };
  }
}

function machineIdentity(): Record<string, unknown> {
  const cpu = NodeOS.cpus();
  return {
    platform,
    osRelease: NodeOS.release(),
    osVersion: NodeOS.version(),
    cpuModel: cpu[0]?.model ?? "unknown",
    logicalCores: cpu.length,
    ramBytes: NodeOS.totalmem(),
    nodeVersion: process.version,
  };
}

// Page driving.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Playwright page handle is untyped here
type Page = any;

let page: Page;

async function press(command: string): Promise<void> {
  await page.keyboard.press(command);
}

async function surfaceCount(): Promise<number> {
  return (await page.evaluate(
    () => globalThis.__houstonTerminalLatencySurfaceSink?.length ?? 0,
  )) as number;
}

async function waitForSurfaces(count: number, timeoutMs = 20_000): Promise<void> {
  const ready = await waitFor(async () => (await surfaceCount()) >= count, timeoutMs, 100);
  if (!ready) {
    const sink = (await page.evaluate(
      "typeof globalThis.__houstonTerminalLatencySurfaceSink",
    )) as string;
    const text = (await page.evaluate("document.body.innerText.slice(0, 800)")) as string;
    throw new Error(
      `the drawer did not reach ${count} terminal surface(s) within ${timeoutMs} ms ` +
        `(surface sink: ${sink}; page: ${text})`,
    );
  }
}

async function focusSurface(index: number): Promise<void> {
  await page.evaluate((target: number) => {
    const surface = globalThis.__houstonTerminalLatencySurfaceSink?.[target];
    const input = surface?.canvas.parentElement?.querySelector("textarea");
    input?.focus();
  }, index);
}

async function dismissLayoutTour(): Promise<void> {
  // A fresh device with a thread shows the layout tour over the composer; the harness is
  // a returning user, so dismiss it the way the dialog's own button does.
  const gotIt = page.getByRole("button", { name: "Got it", exact: true });
  if ((await gotIt.count()) === 0) return;
  const first = gotIt.first();
  if (!(await first.isVisible())) return;
  await first.click();
  await first.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => undefined);
}

async function openDrawer(): Promise<void> {
  await dismissLayoutTour();
  await page.locator('[data-testid="composer-editor"]').first().click();
  await press("Control+j");
  const opened = await waitFor(async () => (await surfaceCount()) > 0, 5_000, 100);
  if (!opened) {
    // The drawer can open empty: ask for a terminal, then wait again.
    await press("Control+n");
  }
  await waitForSurfaces(1);
}

async function createSplits(count: number): Promise<void> {
  for (let created = 0; created < count; created += 1) {
    const before = await surfaceCount();
    await focusSurface(0);
    await press("Control+d");
    let after = await waitFor(
      async () => {
        const current = await surfaceCount();
        return current > before ? current : undefined;
      },
      5_000,
      100,
    );
    if (after === undefined) {
      // Fall back to the drawer's own split button when the chord did not reach it.
      const button = page.locator('button[aria-label^="Split Terminal Horizontally"]').first();
      if ((await button.count()) > 0) {
        await button.click();
        after = await waitFor(
          async () => {
            const current = await surfaceCount();
            return current > before ? current : undefined;
          },
          5_000,
          100,
        );
      }
    }
    if (after === undefined) throw new Error("could not create a split terminal in the drawer");
  }
}

async function runInSurface(index: number, command: string): Promise<void> {
  await focusSurface(index);
  await page.keyboard.type(command, { delay: 0 });
  await page.keyboard.press("Enter");
}

async function readCursor(index: number): Promise<{ x: number; y: number; visible: boolean }> {
  return (await page.evaluate((target: number) => {
    const surface = globalThis.__houstonTerminalLatencySurfaceSink?.[target];
    return surface ? surface.cursor() : { x: 0, y: 0, visible: false };
  }, index)) as { x: number; y: number; visible: boolean };
}

async function waitForCursorColumn(
  index: number,
  column: number,
  timeoutMs = 1_000,
): Promise<boolean> {
  try {
    await page.waitForFunction(
      ({ target, expected }: { target: number; expected: number }) => {
        const surface = globalThis.__houstonTerminalLatencySurfaceSink?.[target];
        return surface ? surface.cursor().x === expected : false;
      },
      { target: index, expected: column },
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}

async function readSurfaceGeometry(index: number): Promise<{ cols: number; rows: number }> {
  return (await page.evaluate((target: number) => {
    const surface = globalThis.__houstonTerminalLatencySurfaceSink?.[target];
    return surface ? { cols: surface.cols, rows: surface.rows } : { cols: 0, rows: 0 };
  }, index)) as { cols: number; rows: number };
}

async function arm(seq: number, index: number): Promise<void> {
  await page.evaluate(
    ({ seq: targetSeq, target }: { seq: number; target: number }) => {
      globalThis.__houstonTerminalLatencyRecorder?.arm(target, targetSeq);
    },
    { seq, target: index },
  );
}

async function take(seq: number): Promise<RecorderResult | null> {
  return (await page.evaluate(
    (target: number) => globalThis.__houstonTerminalLatencyRecorder?.take(target) ?? null,
    seq,
  )) as RecorderResult | null;
}

async function cancel(seq: number): Promise<void> {
  await page.evaluate(
    (target: number) => globalThis.__houstonTerminalLatencyRecorder?.cancel(target),
    seq,
  );
}

async function nowEpoch(): Promise<number> {
  return (await page.evaluate(() => performance.timeOrigin + performance.now())) as number;
}

const MEASURED_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const WARMUP_KEYS = 10;
const MISS_BOUND_MS = 1_000;
const LINE_RESET_EVERY = 20;

interface SentKey extends KeyStamp {
  readonly measured: boolean;
}

interface ScenarioOptions {
  readonly name: string;
  readonly programLabel: string;
  readonly measuredIndex: number;
  readonly resetProgram: "echo" | "bash" | "powershell";
  readonly promptColumn: number;
  readonly keys: number;
}

interface ScenarioResult {
  readonly name: string;
  readonly program: string;
  readonly summary: LatencySummary;
  /** Keydown to the read task that saw the paint: the upper bound of the total. */
  readonly summaryUpper: LatencySummary;
  readonly segments?: SegmentMerge;
  readonly segmentSummary?: SegmentSummary;
  readonly segmentIncomplete?: number;
  readonly unpairedServerStamps?: number;
  readonly unalignedKeys?: number;
  readonly geometry: { cols: number; rows: number };
}

let sequence = 0;
const sentKeys: SentKey[] = [];
// One seeded stream for the whole run: the seed is in the report, so the delays replay.
const keyPhaseRandom = createSeededRandom(KEY_PHASE_SEED);

function readServerStamps(): ProbeStamp[] {
  const probeDir = NodePath.join(root, "probe");
  if (!NodeFS.existsSync(probeDir)) return [];
  return NodeFS.readdirSync(probeDir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      NodeFS.readFileSync(NodePath.join(probeDir, name), "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as ProbeStamp),
    )
    .toSorted((left, right) => left.epochMs - right.epochMs);
}

async function measureScenario(options: ScenarioOptions): Promise<ScenarioResult> {
  const reset = lineResetFor(options.resetProgram);
  const samples: number[] = [];
  const samplesUpper: number[] = [];
  let misses = 0;
  const paints: PaintStamp[] = [];
  const firstKey = sentKeys.length;
  const firstStamp = (await page.evaluate(
    () => globalThis.__houstonTerminalLatencyStamps?.length ?? 0,
  )) as number;
  const firstServerStamp = readServerStamps().length;
  const timeOrigin = (await page.evaluate("performance.timeOrigin")) as number;
  // The phase is drawn inside the observed frame period, so a slow display widens it too.
  const frameMs =
    ((await page.evaluate(
      () => globalThis.__houstonTerminalLatencyRecorder?.stats().meanFrameIntervalMs ?? null,
    )) as number | null) ?? 1000 / 60;

  const send = async (command: string, measured: boolean): Promise<void> => {
    const seq = ++sequence;
    await arm(seq, options.measuredIndex);
    sentKeys.push({ seq, epochMs: await nowEpoch(), measured });
    await press(command);
    const result = await waitFor(
      async () => {
        const taken = await take(seq);
        return taken === null ? undefined : taken;
      },
      MISS_BOUND_MS,
      10,
    );
    if (measured) {
      if (result === undefined || result === null || result.totalMs === null) {
        misses += 1;
        await cancel(seq);
        return;
      }
      samples.push(result.totalMs);
      // The frame stamp is the frame's begin time; the read time is the upper bound.
      const paintReadMs = result.paintReadMs ?? result.paintMs;
      if (result.keydownMs !== null) samplesUpper.push(paintReadMs - result.keydownMs);
      paints.push({
        seq,
        epochMs: timeOrigin + result.paintMs,
        readEpochMs: timeOrigin + paintReadMs,
      });
      return;
    }
    await cancel(seq);
  };

  for (let index = 0; index < WARMUP_KEYS; index += 1) {
    await send(MEASURED_ALPHABET[index % MEASURED_ALPHABET.length]!, false);
  }
  const resetCommand = reset.control ? `Control+${reset.key}` : reset.key;
  await send(resetCommand, false);
  await waitForCursorColumn(
    options.measuredIndex,
    reset.waitColumn === "prompt" ? options.promptColumn : reset.waitColumn,
  );
  // A measured line must never wrap: on a narrow drawer a fixed 20 would push the
  // cursor to the next row, where returning to the prompt column is no longer observable.
  const resetEvery = Math.max(
    1,
    Math.min(
      LINE_RESET_EVERY,
      (await readSurfaceGeometry(options.measuredIndex)).cols - options.promptColumn - 1,
    ),
  );

  // Null run: the recorder active with no keystrokes, so its own per-frame cost is known.
  const nullRun = (await page.evaluate(() =>
    globalThis.__houstonTerminalLatencyRecorder?.nullRun(200),
  )) as { frames: number; readMs: number };

  for (let index = 0; index < options.keys; index += 1) {
    if (index > 0 && index % resetEvery === 0) {
      await send(resetCommand, false);
      const target = reset.waitColumn === "prompt" ? options.promptColumn : reset.waitColumn;
      const returned = await waitForCursorColumn(options.measuredIndex, target);
      if (!returned) {
        // A reset that did not return the cursor would move every later baseline.
        const actual = await readCursor(options.measuredIndex);
        throw new Error(
          `the line reset (${reset.description}) did not return the cursor to column ${target} ` +
            `(cursor ${actual.x},${actual.y} visible ${String(actual.visible)})`,
        );
      }
    }
    // A seeded random phase inside the frame period: without it the key lands right
    // after a poll and samples one point of the vsync phase instead of real typing.
    await wait(keyPhaseDelayMs(keyPhaseRandom, frameMs));
    await send(MEASURED_ALPHABET[index % MEASURED_ALPHABET.length]!, true);
  }

  const summary = summarizeLatency(samples, misses);
  const summaryUpper = summarizeLatency(samplesUpper, misses);
  let segments: SegmentMerge | undefined;
  let segmentSummary: SegmentSummary | undefined;
  let segmentIncomplete: number | undefined;
  let unpairedServerStamps: number | undefined;
  let unalignedKeys: number | undefined;
  if (segmentsRequested) {
    const rendererStamps = (
      (await page.evaluate(() => globalThis.__houstonTerminalLatencyStamps ?? [])) as ProbeStamp[]
    ).slice(firstStamp);
    // Renderer stamps name their surface: the load splits write and render too, with
    // their own sequence numbers, so only the measured surface's stamps may be mapped.
    const measuredSurfaceId = (await page.evaluate((target: number) => {
      return globalThis.__houstonTerminalLatencySurfaceSink?.[target]?.latencySurfaceId;
    }, options.measuredIndex)) as number | undefined;
    // Refuses when the id is missing: accepting every stamp would mix in load splits.
    const fromMeasuredSurface = measuredSurfaceStampFilter(measuredSurfaceId);
    const scenarioKeys = sentKeys.slice(firstKey);
    const measuredSeqs = new Set(scenarioKeys.filter((key) => key.measured).map((key) => key.seq));
    // The surface numbers its own keydowns in order; align them with the keys sent.
    const keydownStamps = rendererStamps.filter(
      (stamp) => stamp.stage === "keydown-encode" && fromMeasuredSurface(stamp),
    );
    unalignedKeys = scenarioKeys.length - keydownStamps.length;
    const surfaceToHarness = new Map<number, number>();
    scenarioKeys.forEach((key, index) => {
      const stamp = keydownStamps[index];
      if (stamp !== undefined) surfaceToHarness.set(stamp.seq, key.seq);
    });
    const mapped = rendererStamps
      .filter(fromMeasuredSurface)
      .map((stamp) => ({ ...stamp, seq: surfaceToHarness.get(stamp.seq) ?? -1 }))
      .filter((stamp) => measuredSeqs.has(stamp.seq));
    const serverStamps = readServerStamps().slice(firstServerStamp);
    const paired = pairServerStamps(serverStamps, scenarioKeys);
    unpairedServerStamps = paired.unpaired.length;
    segments = mergeSegmentStamps(
      [...mapped, ...paired.paired.filter((stamp) => measuredSeqs.has(stamp.seq))],
      paints,
    );
    segmentIncomplete = segments.incomplete;
    segmentSummary = summarizeSegments(segments);
  }

  return {
    name: options.name,
    program: options.programLabel,
    summary,
    summaryUpper,
    ...(segments ? { segments } : {}),
    ...(segmentSummary ? { segmentSummary } : {}),
    ...(segmentIncomplete === undefined ? {} : { segmentIncomplete }),
    ...(unpairedServerStamps === undefined ? {} : { unpairedServerStamps }),
    ...(unalignedKeys === undefined || unalignedKeys === 0 ? {} : { unalignedKeys }),
    ...(nullRun ? { nullRunMs: nullRun.readMs } : {}),
    geometry: await readSurfaceGeometry(options.measuredIndex),
  };
}

// Main.

const { _electron } = desktopRequire("playwright-core") as typeof import("playwright-core");

function reportPath(): string {
  // Without --out the report must survive cleanup(): the run root is deleted, so it goes
  // to a temporary directory outside it, and the path is printed.
  return outFlag === undefined
    ? NodePath.join(NodeOS.tmpdir(), `houston-terminal-latency-${process.pid}.json`)
    : NodePath.join(NodePath.resolve(outFlag), "terminal-latency.json");
}

function printTable(scenarios: ScenarioResult[], buildLabel: string): void {
  console.log(`\nterminal latency (${platform}, ${buildLabel}, ${measuredKeys} keys)\n`);
  console.log(
    "scenario".padEnd(16) +
      "program".padEnd(12) +
      "n".padStart(5) +
      "miss".padStart(6) +
      "p50 ms".padStart(10) +
      "p95 ms".padStart(10) +
      "up p50".padStart(10) +
      "up p95".padStart(10),
  );
  for (const scenario of scenarios) {
    console.log(
      scenario.name.padEnd(16) +
        scenario.program.padEnd(12) +
        String(scenario.summary.n).padStart(5) +
        String(scenario.summary.misses).padStart(6) +
        String(scenario.summary.p50).padStart(10) +
        String(scenario.summary.p95).padStart(10) +
        String(scenario.summaryUpper.p50).padStart(10) +
        String(scenario.summaryUpper.p95).padStart(10),
    );
    if (scenario.segmentSummary !== undefined) {
      const summary = scenario.segmentSummary;
      const line = (label: string, value: LatencySummary) =>
        `  ${label.padEnd(22)} n ${String(value.n).padStart(3)}  p50 ${String(value.p50).padStart(6)} ms  p95 ${String(value.p95).padStart(6)} ms`;
      console.log(line("keydown->write", summary.keydownToWriteAccepted));
      console.log(line("write->echo", summary.writeAcceptedToOutput));
      console.log(line("echo->core", summary.outputToCoreWrite));
      console.log(line("core->paint", summary.coreWriteToPaint));
      console.log(line("core->paint read", summary.coreWriteToPaintUpperBound));
      console.log(
        `  complete segment rows: ${summary.completeRows}; ` +
          `incomplete: ${scenario.segmentIncomplete ?? 0}; ` +
          `unpaired server stamps: ${scenario.unpairedServerStamps ?? 0}; ` +
          `unaligned keys: ${scenario.unalignedKeys ?? 0}; ` +
          `out of order: ${scenario.segments?.outOfOrder.length ?? 0}`,
      );
    }
  }
}

async function run(): Promise<void> {
  const echoPath = NodePath.join(root, "echo-program.cjs");
  const loadPath = NodePath.join(root, "load-program.cjs");
  NodeFS.writeFileSync(echoPath, echoProgramSource());
  NodeFS.writeFileSync(loadPath, loadProgramSource());
  const probeDir = NodePath.join(root, "probe");
  if (segmentsRequested) NodeFS.mkdirSync(probeDir, { recursive: true });

  // Seed a returning user: onboarding is a UI gate, not part of the measurement.
  const stateDir = NodePath.join(baseDir, "userdata");
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(stateDir, "client-settings.json"),
    `${JSON.stringify({ settings: { onboardingCompletedAt: "2026-01-01T00:00:00.000Z" } }, null, 2)}\n`,
  );

  const runtimeDir = NodePath.join(root, "runtime");
  NodeFS.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });

  const childEnv = isolatedEnv({
    XDG_RUNTIME_DIR: runtimeDir,
    ...desktopDisplayEnv(),
    HOUSTON_HOME: baseDir,
    HOUSTON_CHANNEL: "perf-latency",
    HOUSTON_LOG_LEVEL: "Error",
    HOUSTON_NO_BROWSER: "1",
    HOUSTON_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "1",
    VITE_DEV_SERVER_URL: "",
    ...(segmentsRequested ? { HOUSTON_TERMINAL_LATENCY_PROBE_DIR: probeDir } : {}),
  });
  // This script may itself run inside Electron (the installed app's pane).
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.HOUSTON_SESSION;
  for (const name of [
    "HOUSTON_TEST_KEYRING",
    "HOUSTON_TEST_KEYRING_DISPLAY",
    "HOUSTON_TEST_KEYRING_WAYLAND_DISPLAY",
    "HOUSTON_TEST_KEYRING_SESSION_RUNTIME_DIR",
  ]) {
    delete childEnv[name];
  }

  // Playwright's Electron loader (loaded with -r, since an explicit executable skips its
  // own prepend) appends --password-store=basic and --use-mock-keychain, replacing the
  // private keyring with Chromium's plaintext backend; filter those two switches first.
  const playwrightRoot = NodePath.dirname(desktopRequire.resolve("playwright-core"));
  const loaderPath = NodePath.join(playwrightRoot, "lib", "server", "electron", "loader.js");
  const loaderShimPath = NodePath.join(root, "playwright-electron-loader.cjs");
  NodeFS.writeFileSync(
    loaderShimPath,
    `const { app } = require("electron");
const appendSwitch = app.commandLine.appendSwitch.bind(app.commandLine);
app.commandLine.appendSwitch = (name, value) => {
  if (name === "password-store" || name === "use-mock-keychain") return;
  appendSwitch(name, value);
};
require(process.env.HOUSTON_PLAYWRIGHT_ELECTRON_LOADER);
`,
  );

  // Recorded before the run starts: the harness's own Electron and load programs raise the
  // load while it runs, so a sample taken at the end would describe the harness, not the host.
  const loadAtStart = await sampleLoad();
  const build = buildIdentity();
  if (build.dirty) {
    console.warn(
      `measure-terminal-latency: the checkout is dirty (${build.describe}); ` +
        `the report records HEAD plus a dirty flag, not the exact harness that ran`,
    );
  }
  for (const bundle of build.bundles) {
    if (bundle.olderThanHead) {
      console.warn(
        `measure-terminal-latency: ${bundle.name} bundle ${bundle.path} is older than HEAD's ` +
          `commit; rebuild before trusting the numbers`,
      );
    }
  }

  const launched = await _electron.launch({
    executablePath: electronPath,
    args: ["-r", loaderShimPath, "--password-store=gnome-libsecret", desktopEntry],
    cwd: desktopDir,
    env: Object.fromEntries(
      Object.entries({ ...childEnv, HOUSTON_PLAYWRIGHT_ELECTRON_LOADER: loaderPath }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
  });
  electronApp = launched as unknown as ElectronHandle;

  page = await waitFor(
    () =>
      launched
        .windows()
        .find(
          (candidate) =>
            !candidate.isClosed() &&
            (candidate.url().startsWith("houston:") || candidate.url().startsWith("http")),
        ),
    90_000,
    100,
  );
  if (page === undefined) {
    throw new Error(
      "the desktop app did not open its main window (only the connecting splash appeared)",
    );
  }
  if (platform === "linux") {
    // If a Playwright upgrade stops using appendSwitch, the loader shim stops filtering,
    // Chromium falls back to its plaintext backend, and the run times out at the composer.
    // Name the cause here instead.
    const backend = (await (
      launched as unknown as {
        evaluate(
          fn: (electron: { safeStorage: { getSelectedStorageBackend(): string } }) => string,
        ): Promise<string>;
      }
    ).evaluate(({ safeStorage }) => safeStorage.getSelectedStorageBackend())) as string;
    if (backend !== "gnome_libsecret") {
      throw new Error(
        `the Linux run expects Chromium's gnome_libsecret storage backend, got "${backend}": ` +
          `the Playwright Electron loader must not replace --password-store=gnome-libsecret`,
      );
    }
  }
  const cdp = await page.context().newCDPSession(page);
  // The drawer terminal inherits the window size; a maximized window keeps the measured
  // geometry off its minimum and comparable between runs on the same display.
  await (
    launched as unknown as {
      evaluate(
        fn: (electron: {
          BrowserWindow: {
            getAllWindows(): Array<{ isDestroyed(): boolean; maximize(): void }>;
          };
        }) => void,
      ): Promise<void>;
    }
  ).evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((candidate) => !candidate.isDestroyed())
      ?.maximize();
  });
  await wait(750);

  // The sink and probe hook must exist before the drawer creates a surface, and the window
  // is already loaded here, so addScriptToEvaluateOnNewDocument would never run: evaluate
  // them directly (a reload would close the app's only renderer).
  await page.evaluate(surfaceSinkSource());
  if (segmentsRequested) {
    await page.evaluate(probeHookSource());
  }
  await page.waitForSelector('[data-testid="composer-editor"]', { timeout: 90_000 });

  // Reduced motion before the warm-up, so the focused cursor is steady.
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  const reducedMotion = (await page.evaluate(
    "window.matchMedia('(prefers-reduced-motion: reduce)').matches",
  )) as boolean;
  if (!reducedMotion) {
    throw new Error(
      "prefers-reduced-motion could not be emulated (matchMedia reports false): " +
        "a blinking cursor would corrupt the two-cell paint diff",
    );
  }

  await page.evaluate(recorderSource());
  await openDrawer();
  await createSplits(loadThreads);
  await waitForSurfaces(loadThreads + 1);

  const measuredIndex = 0;
  const devicePixelRatio = (await page.evaluate("window.devicePixelRatio")) as number;
  const windowSize = (await page.evaluate(
    "({ width: window.innerWidth, height: window.innerHeight })",
  )) as { width: number; height: number };

  // The measured terminal runs the fixed echo program.
  await runInSurface(
    measuredIndex,
    shellCommand({ platform, executable: nodePath, args: [echoPath] }),
  );
  await wait(500);
  const steady = (await page.evaluate(
    (target: number) => globalThis.__houstonTerminalLatencyRecorder?.steady(target),
    measuredIndex,
  )) as boolean;
  if (!steady) throw new Error("cursor not steady: the cursor cell changed with no keystroke");

  const idleGeometry = await readSurfaceGeometry(measuredIndex);
  const idle = await measureScenario({
    name: "idle",
    programLabel: "echo",
    measuredIndex,
    resetProgram: "echo",
    promptColumn: 0,
    keys: measuredKeys,
  });
  if (idle.geometry.cols !== idleGeometry.cols || idle.geometry.rows !== idleGeometry.rows) {
    throw new Error(
      `drawer geometry changed during the idle run (${idleGeometry.cols}x${idleGeometry.rows} ` +
        `to ${idle.geometry.cols}x${idle.geometry.rows})`,
    );
  }

  // Load: the same splits, now running the fixed Node load program.
  const summaryPaths: string[] = [];
  for (let split = 1; split <= loadThreads; split += 1) {
    const summaryPath = NodePath.join(root, `load-summary-${split}.json`);
    summaryPaths.push(summaryPath);
    const invocation = loadProgramInvocation({
      nodePath,
      scriptPath: loadPath,
      intervalMs: LOAD_INTERVAL_MS,
      summaryPath,
    });
    const command = shellCommand({
      platform,
      executable: invocation.executable,
      args: invocation.args,
    });
    await runInSurface(split, command);
  }
  await wait(1_000);
  const loadedGeometry = await readSurfaceGeometry(measuredIndex);
  if (loadedGeometry.cols !== idle.geometry.cols || loadedGeometry.rows !== idle.geometry.rows) {
    throw new Error(
      `drawer geometry differs between scenarios (idle ${idle.geometry.cols}x${idle.geometry.rows}, ` +
        `loaded ${loadedGeometry.cols}x${loadedGeometry.rows})`,
    );
  }
  await focusSurface(measuredIndex);
  const loaded = await measureScenario({
    name: "loaded",
    programLabel: "echo",
    measuredIndex,
    resetProgram: "echo",
    promptColumn: 0,
    keys: measuredKeys,
  });

  // End the load by Ctrl+C in each split so the program writes its measured summary.
  for (let split = 1; split <= loadThreads; split += 1) {
    await focusSurface(split);
    await press("Control+c");
  }
  await wait(500);
  const loadSummaries = summaryPaths
    .map((file) => {
      try {
        return JSON.parse(NodeFS.readFileSync(file, "utf8")) as {
          lines: number;
          elapsedMs: number;
          linesPerSecond: number | null;
        };
      } catch {
        return undefined;
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);

  let shellScenario: ScenarioResult | undefined;
  if (shellFlag === "default" && shellProgram !== undefined) {
    // A fresh shell surface: reusing the measured one leaves the echo program's state
    // (interrupted command, partial line) between the prompt read and the first reset.
    const before = await surfaceCount();
    const splitButton = page.locator('button[aria-label^="Split Terminal Horizontally"]').first();
    if ((await splitButton.count()) === 0) {
      throw new Error("the drawer has no split button for the shell scenario");
    }
    await splitButton.click();
    const created = await waitFor(async () => (await surfaceCount()) > before, 5_000, 100);
    if (created === undefined) throw new Error("could not create the shell scenario split");
    const shellIndex = loadThreads + 1;
    await focusSurface(shellIndex);
    await wait(1_000);
    const prompt = await readCursor(shellIndex);
    shellScenario = await measureScenario({
      name: "shell-default",
      programLabel: defaultShellName,
      measuredIndex: shellIndex,
      resetProgram: shellProgram,
      promptColumn: prompt.x,
      keys: measuredKeys,
    });
  }

  const scenarios = [idle, loaded, ...(shellScenario ? [shellScenario] : [])];
  const recorderStats = (await page.evaluate(() =>
    globalThis.__houstonTerminalLatencyRecorder?.stats(),
  )) as RecorderStats | undefined;
  const settings = {
    build,
    version: readVersion(),
    machine: { ...machineIdentity(), load: loadAtStart, loadAfterRun: await sampleLoad() },
    keys: measuredKeys,
    warmupKeys: WARMUP_KEYS,
    keyPhaseSeed: KEY_PHASE_SEED,
    loadThreads: loadThreads,
    loadIntervalMs: LOAD_INTERVAL_MS,
    maxTerminalsPerGroup: MAX_TERMINALS_PER_GROUP,
    maxLoadSplits: MAX_LOAD_SPLITS,
    segments: segmentsRequested,
    reducedMotionEmulated: reducedMotion,
    devicePixelRatio,
    window: windowSize,
    drawer: idle.geometry,
    meanFrameIntervalMs: recorderStats?.meanFrameIntervalMs ?? undefined,
    meanFrameReadMs: recorderStats?.meanReadMs ?? undefined,
    load: {
      kind: "terminal",
      label: "visible drawer splits, terminal load",
      splits: loadThreads,
      program: "fixed Node load program (one line every interval)",
      node: nodePath,
      measuredLineRatePerSecond: meanOf(
        loadSummaries
          .map((entry) => entry.linesPerSecond ?? Number.NaN)
          .filter((value): value is number => Number.isFinite(value)),
      ),
      summaries: loadSummaries,
    },
  };

  const report = {
    kind: "terminal-latency",
    command: `node scripts/measure-terminal-latency.ts ${args.join(" ")}`.trim(),
    settings,
    scenarios: Object.fromEntries(scenarios.map((scenario) => [scenario.name, scenario])),
  };
  const file = reportPath();
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  printTable(scenarios, build.describe);
  console.log(`\nwrote ${file}`);
}

try {
  await run();
} catch (cause) {
  console.error(`measure-terminal-latency: ${(cause as Error).message}`);
  process.exitCode = 1;
} finally {
  await cleanup();
}
