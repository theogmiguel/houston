#!/usr/bin/env node
/**
 * Launch profiler: server startup phases and the desktop cold-start split when a host is
 * built. Modes and flags: `node scripts/profile-startup.mjs --help`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const desktopDir = NodePath.join(repoRoot, "apps", "desktop");
const serverEntry = NodePath.join(repoRoot, "apps", "server", "dist", "bin.mjs");
const desktopEntry = NodePath.join(desktopDir, "dist-electron", "main.cjs");

// oxlint-disable-next-line houston/no-global-process-runtime -- Standalone Node script has no Effect runtime.
const platform = process.platform;

// scripts/with-test-keyring.sh runs the command on a private session bus with a throwaway
// Secret Service, and hides DISPLAY/WAYLAND_DISPLAY from the keyring daemon while keeping
// the session values in HOUSTON_TEST_KEYRING_*. The desktop host may only run under it:
// both Chromium's OSCrypt and the host's keychain reach the session bus.
const testKeyring = {
  active: process.env.HOUSTON_TEST_KEYRING === "1",
  display: process.env.HOUSTON_TEST_KEYRING_DISPLAY || process.env.DISPLAY,
  waylandDisplay: process.env.HOUSTON_TEST_KEYRING_WAYLAND_DISPLAY || process.env.WAYLAND_DISPLAY,
  sessionRuntimeDir:
    process.env.HOUSTON_TEST_KEYRING_SESSION_RUNTIME_DIR || process.env.XDG_RUNTIME_DIR,
};

// The display the desktop host may use: the wrapper's saved copies, with a relative
// Wayland socket resolved against the session runtime dir (the wrapper's own
// XDG_RUNTIME_DIR is the private one and has no Wayland socket).
function desktopDisplayEnv() {
  const env = {};
  if (testKeyring.display) env.DISPLAY = testKeyring.display;
  if (testKeyring.waylandDisplay) {
    env.WAYLAND_DISPLAY = NodePath.isAbsolute(testKeyring.waylandDisplay)
      ? testKeyring.waylandDisplay
      : NodePath.join(testKeyring.sessionRuntimeDir ?? "", testKeyring.waylandDisplay);
  }
  return env;
}

const args = process.argv.slice(2);
const flagValue = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const has = (name) => args.includes(`--${name}`);
// A non-numeric value must fail naming the input; Number(...) alone would yield NaN
// and silently run zero iterations.
function numericFlag(name, fallback) {
  if (!has(name)) return fallback;
  const raw = flagValue(name);
  const value = raw === undefined ? Number.NaN : Number(raw);
  if (raw === undefined || !Number.isInteger(value) || value < 1) {
    console.error(`profile-startup: --${name} expects a positive whole number, got "${raw ?? ""}"`);
    process.exit(1);
  }
  return value;
}
const jsonOut = flagValue("json");
const serverOnly = has("server-only");
const electronOnly = has("electron-only");
if (has("help")) {
  console.log(
    [
      "usage: node scripts/profile-startup.mjs [--server-only|--electron-only|--idle] [--runs N] [--json FILE]",
      "  --server-only      only spawn the built server and time spawn -> ready",
      "  --electron-only    only launch the built desktop host",
      "  --idle             sample idle CPU and RSS of a spawned server (--idle-seconds, default 600)",
      "  --runs N           measured runs per scenario (default 5)",
      "  --json FILE        write the machine-readable report",
      "",
      "server needs `pnpm build`; the desktop needs the Electron runtime and a display, and",
      "opens a window on it. The desktop and --idle modes are Linux-only and refuse by name",
      "elsewhere; --server-only runs on Windows too. Run the desktop mode under",
      "scripts/with-test-keyring.sh (private bus and throwaway keyring; it refuses otherwise):",
      "the host gets --password-store=gnome-libsecret and the display back, so the user's",
      "keyring and Secret Service are never reached. HOUSTON_HOME/HOME/XDG dirs (and, on",
      "Windows, USERPROFILE/APPDATA/LOCALAPPDATA) are temporary under each run's temp root,",
      "provider homes (CLAUDE_CONFIG_DIR, CODEX_HOME) are cleared, ~/.houston is untouched,",
      "and only processes this script spawned are ever signalled.",
    ].join("\n"),
  );
  process.exit(0);
}
const idleMode = has("idle");
const runs = numericFlag("runs", 5);
const idleSeconds = numericFlag("idle-seconds", 600);

const electronAvailable = () => {
  if (platform !== "linux") {
    return {
      ok: false,
      reason: `desktop cold-start profiling is Linux-only (it reads /proc for process-tree RSS); on ${platform} use --server-only`,
    };
  }
  if (!NodeFS.existsSync(desktopEntry))
    return { ok: false, reason: `${desktopEntry} is not built` };
  try {
    const require = NodeModule.createRequire(NodePath.join(desktopDir, "package.json"));
    const electronPath = require("electron");
    if (typeof electronPath !== "string" || !NodeFS.existsSync(electronPath)) {
      return {
        ok: false,
        reason:
          "the Electron runtime is missing; run `pnpm --filter @houston-app/desktop exec node scripts/ensure-electron-runtime.mjs`",
      };
    }
    // oxlint-disable-next-line houston/no-global-process-runtime -- Standalone Node script has no Effect runtime.
    if (!testKeyring.display && !testKeyring.waylandDisplay) {
      return {
        ok: false,
        reason: "no DISPLAY or WAYLAND_DISPLAY (no display to open a window on)",
      };
    }
    return { ok: true, electronPath };
  } catch (cause) {
    return { ok: false, reason: `cannot resolve the Electron runtime: ${cause.message}` };
  }
};

// Children and temp roots this script created, so a SIGINT/SIGTERM can stop exactly
// those (by their own PIDs) and remove the roots before exiting 130.
const trackedChildren = new Set();
const trackedRoots = new Set();

function trackChild(child) {
  trackedChildren.add(child);
  child.once("close", () => trackedChildren.delete(child));
  return child;
}

function removeTempRoot(root) {
  trackedRoots.delete(root);
  NodeFS.rmSync(root, { force: true, recursive: true });
}

function tempRoot(label) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `houston-startup-${label}-`));
  trackedRoots.add(root);
  return root;
}

// One isolated home for every spawn mode: HOME and the XDG dirs under the run's temp
// root, plus USERPROFILE/APPDATA/LOCALAPPDATA on Windows, so nothing lands in the real
// home and a fresh first-launch directory is also compile-cache-cold (the server's
// compile cache lives under XDG_CACHE_HOME).
function isolatedEnv(baseDir, extra = {}) {
  const home = NodePath.join(baseDir, "home");
  const config = NodePath.join(baseDir, "config");
  const cache = NodePath.join(baseDir, "cache");
  const data = NodePath.join(baseDir, "data");
  const state = NodePath.join(baseDir, "state");
  const directories = [home, config, cache, data, state];
  let windowsProfile = {};
  if (platform === "win32") {
    const appData = NodePath.join(home, "AppData", "Roaming");
    const localAppData = NodePath.join(home, "AppData", "Local");
    directories.push(appData, localAppData);
    windowsProfile = { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData };
  }
  for (const directory of directories) NodeFS.mkdirSync(directory, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    XDG_DATA_HOME: data,
    XDG_STATE_HOME: state,
    ...windowsProfile,
    ...extra,
  };
  // Provider homes and caches have their own env overrides; an inherited one would keep
  // the server reading and writing the real provider directories despite the isolated HOME.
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

// A private runtime dir and a bus address that cannot reach the session bus. The address
// is set, not removed: the host falls back to /run/user/<uid>/bus when it is unset.
function serverIsolation(baseDir) {
  const runtimeDir = NodePath.join(baseDir, "runtime");
  NodeFS.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  return {
    XDG_RUNTIME_DIR: runtimeDir,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${NodePath.join(runtimeDir, "no-bus")}`,
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const summarize = (values) => ({
  median: Number(median(values).toFixed(1)),
  min: Number(Math.min(...values).toFixed(1)),
  max: Number(Math.max(...values).toFixed(1)),
  runs: values.length,
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const readLoad = () => {
  try {
    return Number(NodeFS.readFileSync("/proc/loadavg", "utf8").split(" ")[0]);
  } catch {
    return undefined;
  }
};
const readLoadText = () => readLoad()?.toFixed(2) ?? "unavailable (no /proc on this platform)";

const summarizeLoads = (loads) => {
  const finite = loads.filter((load) => load !== undefined && Number.isFinite(load));
  return finite.length === 0
    ? undefined
    : { median: median(finite), max: Math.max(...finite), runs: finite.length };
};

async function waitFor(predicate, timeoutMs, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value !== undefined && value !== false) return value;
    await wait(intervalMs);
  }
  return undefined;
}

function killTree(child, signal) {
  // Only ever signals the process this script spawned itself, never a PID picked
  // by name or pattern. On Windows there is no process-group kill, so end the whole
  // tree by the spawned child's own PID; taskkill /F ends it outright, for either
  // signal level stopChild asks for.
  if (child.pid === undefined) return;
  if (platform === "win32") {
    try {
      NodeChildProcess.spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
        windowsHide: true,
      });
    } catch {
      // Already gone.
    }
    void signal;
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

function collectOutput(child, lines) {
  const append = (chunk) => {
    for (const line of chunk.toString().split("\n")) {
      if (line.trim().length > 0) lines.push(line);
    }
    if (lines.length > 200) lines.splice(0, lines.length - 200);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return lines;
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  killTree(child, "SIGTERM");
  const exited = await waitFor(
    () => child.exitCode !== null || child.signalCode !== null,
    10_000,
    50,
  );
  if (!exited) {
    killTree(child, "SIGKILL");
    await waitFor(() => child.exitCode !== null || child.signalCode !== null, 5_000, 50);
  }
}

let stoppingForSignal = false;
// Ctrl+C must not strand the detached children or the temp roots: stop every tracked
// child by its PID, remove every tracked root, then exit 130 (128 + SIGINT).
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (stoppingForSignal) return;
    stoppingForSignal = true;
    void (async () => {
      for (const child of Array.from(trackedChildren)) {
        try {
          killTree(child, "SIGTERM");
        } catch {
          // Already gone.
        }
      }
      await Promise.allSettled(Array.from(trackedChildren, (child) => stopChild(child)));
      for (const root of Array.from(trackedRoots)) removeTempRoot(root);
      process.exit(130);
    })();
  });
}

async function measureServerRun({ baseDir }) {
  const port = await freePort();
  const runtimePath = NodePath.join(baseDir, "userdata", "server-runtime.json");
  const lines = [];
  const load = readLoad();
  const startedAt = Date.now();
  const child = trackChild(
    NodeChildProcess.spawn(process.execPath, [serverEntry, "serve"], {
      cwd: repoRoot,
      env: isolatedEnv(baseDir, {
        ...serverIsolation(baseDir),
        HOUSTON_HOME: baseDir,
        HOUSTON_PORT: String(port),
        HOUSTON_NO_BROWSER: "1",
        HOUSTON_LOG_LEVEL: "Error",
        HOUSTON_TRACE_TIMING_ENABLED: "0",
      }),
      detached: platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  collectOutput(child, lines);

  try {
    const runtimeObservedAt = await waitFor(() => {
      if (!NodeFS.existsSync(runtimePath)) return undefined;
      try {
        return JSON.parse(NodeFS.readFileSync(runtimePath, "utf8"));
      } catch {
        return undefined;
      }
    }, 90_000);
    if (runtimeObservedAt === undefined) {
      throw new Error(
        `no server-runtime.json within 90 s; output: ${lines.join(" | ").slice(-500)}`,
      );
    }
    const runtimeObserved = Date.now();
    const origin = runtimeObservedAt.origin;
    await waitFor(
      async () => {
        try {
          await fetch(origin, { redirect: "manual" });
          return true;
        } catch {
          return undefined;
        }
      },
      30_000,
      25,
    );
    const httpReady = Date.now();
    return {
      phases: {
        "server.runtime-state": runtimeObserved - startedAt,
        "server.http-ready": httpReady - startedAt,
      },
      pid: child.pid,
      load,
    };
  } finally {
    await stopChild(child);
  }
}

function readDesktopMarks(directory) {
  if (!NodeFS.existsSync(directory)) return [];
  return NodeFS.readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      NodeFS.readFileSync(NodePath.join(directory, name), "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line)),
    );
}

function seedReturningUser(baseDir) {
  // Onboarding is a UI gate, not part of a launch phase. A relaunch is a returning user,
  // so mark onboarding complete before the measured relaunch runs; first launch stays fresh.
  const stateDir = NodePath.join(baseDir, "houston", "userdata");
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(stateDir, "client-settings.json"),
    `${JSON.stringify({ settings: { onboardingCompletedAt: "2026-01-01T00:00:00.000Z" } }, null, 2)}\n`,
  );
}

async function measureDesktopRun({ baseDir, index, waitForComposer }) {
  const electron = electronAvailable();
  if (!electron.ok) throw new Error(electron.reason);
  if (!testKeyring.active || !process.env.DBUS_SESSION_BUS_ADDRESS) {
    throw new Error(
      "the desktop host needs a throwaway keyring and bus: run this under scripts/with-test-keyring.sh (the host keyring is never touched)",
    );
  }
  const marks = NodePath.join(baseDir, `marks-${index}`);
  NodeFS.mkdirSync(marks, { recursive: true });
  // The wrapper owns the private bus and keyring; the child keeps its bus address and
  // gets a runtime dir inside the temp root, so nothing reaches the host's Secret Service.
  const runtimeDir = NodePath.join(baseDir, "runtime");
  NodeFS.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  const startedAt = Date.now();
  const load = readLoad();
  const lines = [];
  const childEnv = isolatedEnv(baseDir, {
    XDG_RUNTIME_DIR: runtimeDir,
    ...desktopDisplayEnv(),
    HOUSTON_HOME: NodePath.join(baseDir, "houston"),
    HOUSTON_CHANNEL: "perf-profile",
    HOUSTON_STARTUP_PROFILE_DIR: marks,
    HOUSTON_LOG_LEVEL: "Error",
    HOUSTON_NO_BROWSER: "1",
    VITE_DEV_SERVER_URL: "",
    // A relaunch is a returning user with a thread, so its composer exists. First launch
    // stays a default launch (no workspace bootstrap) and is measured through first paint.
    ...(waitForComposer || index === "warmup"
      ? { HOUSTON_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "1" }
      : {}),
  });
  // This profiler may itself run inside Electron (the installed app's pane).
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.HOUSTON_SESSION;
  // The wrapper's markers are for this script, not for the measured host.
  delete childEnv.HOUSTON_TEST_KEYRING;
  delete childEnv.HOUSTON_TEST_KEYRING_DISPLAY;
  delete childEnv.HOUSTON_TEST_KEYRING_WAYLAND_DISPLAY;
  delete childEnv.HOUSTON_TEST_KEYRING_SESSION_RUNTIME_DIR;
  const child = trackChild(
    NodeChildProcess.spawn(
      electron.electronPath,
      [desktopEntry, "--password-store=gnome-libsecret"],
      {
        cwd: desktopDir,
        env: childEnv,
        detached: platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ),
  );
  collectOutput(child, lines);

  try {
    // First launch stops at the first contentful paint (a fresh profile shows onboarding,
    // which has no composer); a relaunch waits for the composer because it is a returning user.
    const ready = await waitFor(
      () => {
        const found = readDesktopMarks(marks);
        const has = (name) => found.some((mark) => mark.name === name);
        return waitForComposer
          ? has("renderer.composer")
            ? found
            : undefined
          : has("renderer.firstContentfulPaint")
            ? found
            : undefined;
      },
      90_000,
      25,
    );
    if (ready === undefined) {
      const seen = readDesktopMarks(marks).map((mark) => mark.name);
      throw new Error(
        `the desktop host did not reach ${waitForComposer ? "the composer" : "first contentful paint"} within 90 s (marks: ${seen.join(", ") || "none"}); output: ${lines.join(" | ").slice(-800)}`,
      );
    }
    if (!waitForComposer) await wait(750);
    // A settled sample after the window is up: main-process and whole-tree RSS at rest.
    await wait(1500);
    const tree = processTree(child.pid);
    const mainStat = tree.find((stat) => stat.pid === child.pid);
    const mainRssMb = (mainStat?.rssBytes ?? 0) / (1024 * 1024);
    const treeRssMb = tree.reduce((sum, stat) => sum + stat.rssBytes, 0) / (1024 * 1024);
    const finishedAt = Date.now();
    const processStart = Math.min(...ready.map((mark) => mark.timeOrigin));
    const relative = (mark) =>
      mark.epoch !== undefined ? mark.epoch - processStart : mark.at - processStart;
    const phases = {};
    for (const mark of ready) {
      const value = Math.round((relative(mark) + Number.EPSILON) * 10) / 10;
      if (!(mark.name in phases) || value < phases[mark.name]) phases[mark.name] = value;
    }
    return { phases, pid: child.pid, wallMs: finishedAt - startedAt, load, mainRssMb, treeRssMb };
  } finally {
    await stopChild(child);
  }
}

function table(title, scenarios) {
  console.log(`\n${title}`);
  // A whole mode can be blocked (no built server or host, no display): the scenario map is
  // then `{ blocked }`, not a per-scenario result.
  if (scenarios.blocked !== undefined) {
    console.log(`  REPORT / blocked — ${scenarios.blocked}`);
    return;
  }
  for (const [scenario, result] of Object.entries(scenarios)) {
    if (result.blocked !== undefined) {
      console.log(`  ${scenario}: REPORT / blocked — ${result.blocked}`);
      continue;
    }
    console.log(
      `  ${scenario} (${result.runs} run(s)` +
        (result.load === undefined
          ? ")"
          : `, load median ${result.load.median.toFixed(2)} max ${result.load.max.toFixed(2)})`),
    );
    for (const [phase, stats] of Object.entries(result.phases)) {
      console.log(
        `    ${phase.padEnd(28)} median ${String(stats.median).padStart(8)} ms   ` +
          `min ${String(stats.min).padStart(8)}   max ${String(stats.max).padStart(8)}`,
      );
    }
    if (result.rss?.mainMb !== undefined) {
      console.log(
        `    main-process RSS             median ${result.rss.mainMb.median.toFixed(1)} MB   ` +
          `min ${result.rss.mainMb.min.toFixed(1)}   max ${result.rss.mainMb.max.toFixed(1)}`,
      );
      console.log(
        `    whole-tree RSS               median ${result.rss.treeMb.median.toFixed(1)} MB   ` +
          `min ${result.rss.treeMb.min.toFixed(1)}   max ${result.rss.treeMb.max.toFixed(1)}`,
      );
    }
    if (result.failures?.length > 0) {
      console.log(`    failures: ${result.failures.length} run(s) did not complete`);
      for (const failure of result.failures) console.log(`      - ${failure}`);
    }
  }
}

function addRun(aggregate, phases) {
  for (const [phase, value] of Object.entries(phases)) {
    (aggregate[phase] ??= []).push(value);
  }
}

function finishAggregate(values, failures) {
  const phases = {};
  for (const [phase, samples] of Object.entries(values)) {
    if (samples.length > 0) phases[phase] = summarize(samples);
  }
  return {
    phases,
    runs: Math.max(0, ...Object.values(values).map((samples) => samples.length)),
    failures,
  };
}

async function runServerScenario() {
  const scenarios = {};
  for (const scenario of ["first-launch", "relaunch"]) {
    const values = {};
    const failures = [];
    const loads = [];
    const root = tempRoot("server");
    const baseDir = NodePath.join(root, "houston");
    try {
      for (let index = 0; index < runs + (scenario === "relaunch" ? 1 : 0); index += 1) {
        // First launch gets a fresh state dir per run; relaunch reuses one warm dir.
        const runBase =
          scenario === "first-launch" ? NodePath.join(baseDir, `run-${index}`) : baseDir;
        if (scenario === "relaunch" && index === 0) {
          // Warm-up launch is not measured: relaunch means the app was already opened once.
          await measureServerRun({ baseDir: runBase });
          continue;
        }
        try {
          const result = await measureServerRun({ baseDir: runBase });
          loads.push(result.load);
          addRun(values, result.phases);
        } catch (cause) {
          failures.push(cause.message);
        }
      }
    } finally {
      removeTempRoot(root);
    }
    scenarios[scenario] = { ...finishAggregate(values, failures), load: summarizeLoads(loads) };
  }
  return scenarios;
}

async function runDesktopScenario() {
  const electron = electronAvailable();
  if (!electron.ok) {
    return { blocked: electron.reason };
  }
  if (!testKeyring.active) {
    console.error(
      "profile-startup: the desktop host needs a throwaway keyring and bus: run this under scripts/with-test-keyring.sh (the host keyring is never touched)",
    );
    process.exit(1);
  }
  const scenarios = {};
  for (const scenario of ["first-launch", "relaunch"]) {
    const values = {};
    const failures = [];
    const loads = [];
    const mainRss = [];
    const treeRss = [];
    const root = tempRoot("desktop");
    const baseDir = NodePath.join(root, "base");
    try {
      for (let index = 0; index < runs + (scenario === "relaunch" ? 1 : 0); index += 1) {
        const runBase =
          scenario === "first-launch" ? NodePath.join(baseDir, `run-${index}`) : baseDir;
        if (scenario === "relaunch" && index === 0) {
          await measureDesktopRun({ baseDir: runBase, index: "warmup", waitForComposer: false });
          seedReturningUser(runBase);
          continue;
        }
        if (scenario === "relaunch") seedReturningUser(runBase);
        try {
          const result = await measureDesktopRun({
            baseDir: runBase,
            index,
            waitForComposer: scenario === "relaunch",
          });
          loads.push(result.load);
          mainRss.push(result.mainRssMb);
          treeRss.push(result.treeRssMb);
          addRun(values, result.phases);
        } catch (cause) {
          failures.push(cause.message);
        }
      }
    } finally {
      removeTempRoot(root);
    }
    scenarios[scenario] = {
      ...finishAggregate(values, failures),
      load: summarizeLoads(loads),
      rss: {
        mainMb: mainRss.length === 0 ? undefined : summarize(mainRss),
        treeMb: treeRss.length === 0 ? undefined : summarize(treeRss),
      },
    };
  }
  return scenarios;
}

const CLOCK_TICKS_PER_SECOND = 100; // Linux USER_HZ

function processStat(pid) {
  try {
    const raw = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = raw.lastIndexOf(")");
    const fields = raw
      .slice(close + 2)
      .trim()
      .split(/\s+/u);
    const name = raw.slice(raw.indexOf("(") + 1, close);
    return {
      pid,
      ppid: Number(fields[1]),
      ticks: Number(fields[11]) + Number(fields[12]),
      rssBytes: Number(fields[21]) * 4096,
      name,
    };
  } catch {
    return undefined;
  }
}

function processTree(rootPid) {
  const stats = [];
  let pids;
  try {
    pids = NodeFS.readdirSync("/proc")
      .filter((name) => /^\d+$/u.test(name))
      .map(Number);
  } catch {
    return [];
  }
  const byPid = new Map();
  for (const pid of pids) {
    const stat = processStat(pid);
    if (stat !== undefined) byPid.set(pid, stat);
  }
  const included = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const stat of byPid.values()) {
      if (included.has(stat.ppid) && !included.has(stat.pid)) {
        included.add(stat.pid);
        grew = true;
      }
    }
  }
  for (const pid of included) {
    const stat = byPid.get(pid);
    if (stat !== undefined) stats.push(stat);
  }
  return stats;
}

const p95 = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
};

async function runIdleScenario(seconds) {
  const root = tempRoot("idle");
  const baseDir = NodePath.join(root, "houston");
  const lines = [];
  const load = readLoad();
  const child = trackChild(
    NodeChildProcess.spawn(process.execPath, [serverEntry, "serve"], {
      cwd: repoRoot,
      env: isolatedEnv(baseDir, {
        ...serverIsolation(baseDir),
        HOUSTON_HOME: baseDir,
        HOUSTON_PORT: String(await freePort()),
        HOUSTON_NO_BROWSER: "1",
        HOUSTON_LOG_LEVEL: "Error",
        HOUSTON_TRACE_TIMING_ENABLED: "0",
      }),
      detached: platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  collectOutput(child, lines);
  const runtimePath = NodePath.join(baseDir, "userdata", "server-runtime.json");
  try {
    const runtime = await waitFor(() => {
      if (!NodeFS.existsSync(runtimePath)) return undefined;
      try {
        return JSON.parse(NodeFS.readFileSync(runtimePath, "utf8"));
      } catch {
        return undefined;
      }
    }, 90_000);
    if (runtime === undefined)
      throw new Error(`no server-runtime.json: ${lines.slice(-5).join(" | ")}`);
    await waitFor(
      async () => {
        try {
          await fetch(runtime.origin, { redirect: "manual" });
          return true;
        } catch {
          return undefined;
        }
      },
      30_000,
      25,
    );

    // One settle sample, then one sample per second: CPU is the delta between samples.
    await wait(1000);
    let previous = processTree(child.pid);
    const previousAt = Date.now();
    const cpuPercent = [];
    const rssMb = [];
    const names = new Set();
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      await wait(1000);
      const current = processTree(child.pid);
      const now = Date.now();
      const intervalSeconds = (now - previousAt) / 1000;
      const previousTicks = previous.reduce((sum, stat) => sum + stat.ticks, 0);
      const currentTicks = current.reduce((sum, stat) => sum + stat.ticks, 0);
      cpuPercent.push(
        ((currentTicks - previousTicks) / (CLOCK_TICKS_PER_SECOND * intervalSeconds)) * 100,
      );
      rssMb.push(current.reduce((sum, stat) => sum + stat.rssBytes, 0) / (1024 * 1024));
      for (const stat of current) names.add(stat.name);
      previous = current;
    }
    const summary = {
      seconds,
      samples: cpuPercent.length,
      cpuPercent: {
        median: median(cpuPercent),
        p95: p95(cpuPercent),
        max: Math.max(...cpuPercent),
      },
      rssMb: { median: median(rssMb), p95: p95(rssMb), max: Math.max(...rssMb) },
      processes: [...names].sort(),
      load,
    };
    console.log(
      `PERF idle seconds=${seconds} cpu_median_pct=${summary.cpuPercent.median.toFixed(2)} ` +
        `cpu_p95_pct=${summary.cpuPercent.p95.toFixed(2)} rss_median_mb=${summary.rssMb.median.toFixed(1)} ` +
        `rss_p95_mb=${summary.rssMb.p95.toFixed(1)} load=${load === undefined ? "unavailable" : load.toFixed(2)} ` +
        `processes=${summary.processes.join(",")}`,
    );
    return summary;
  } finally {
    await stopChild(child);
    removeTempRoot(root);
  }
}

const report = { runs, server: undefined, desktop: undefined };
if (idleMode && platform !== "linux") {
  console.error(
    `profile-startup: --idle CPU/RSS sampling reads /proc and is Linux-only; on ${platform} it refuses by name — use --server-only for startup phases`,
  );
  process.exit(1);
}
if (idleMode) {
  report.idle = await runIdleScenario(idleSeconds);
} else if (!electronOnly) {
  if (NodeFS.existsSync(serverEntry)) {
    report.server = await runServerScenario();
  } else {
    report.server = { blocked: `${serverEntry} is not built; run \`pnpm build\` first` };
  }
  table("server startup (spawn -> ready)", report.server);
}
if (!idleMode && !serverOnly) {
  report.desktop = await runDesktopScenario();
  table("desktop cold start (process start -> mark)", report.desktop);
}
if (jsonOut !== undefined) {
  const file = NodePath.resolve(jsonOut);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const payload = { ...report, load: readLoadText() };
  NodeFS.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`\nwrote ${file}`);
}
console.log(`\nload at report: ${readLoadText()}`);
