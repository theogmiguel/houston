// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Plain Node script helpers.
/**
 * The isolated root the gates run in: its environment, settings, server or desktop host and
 * cleanup. Only processes started here, or the PID the root's runtime record names, are
 * ever signalled.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { parseProcStat, type PowerSupply, type ProcStat, type TickReading } from "./stats.ts";

export const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
export const serverEntry = NodePath.join(repoRoot, "apps", "server", "dist", "bin.mjs");
export const desktopDir = NodePath.join(repoRoot, "apps", "desktop");
export const desktopEntry = NodePath.join(desktopDir, "dist-electron", "main.cjs");
const agentEntry = NodePath.join(repoRoot, "scripts", "measure-app", "agent.ts");

export const PROVIDER = { instance: "perfScripted", model: "scripted" };
const WINDOW = { width: 1440, height: 900 };

// Every built-in provider with a default instance, off so that no real agent CLI is run.
const BUILT_IN_INSTANCES = [
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "fx",
  "opencode",
  "antigravity",
  "kiro",
  "pi",
  "muse",
];

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function waitFor<T>(
  what: string,
  predicate: () => Promise<T | undefined | false> | T | undefined | false,
  timeoutMs: number,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value !== undefined && value !== false) return value;
    await wait(intervalMs);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
}

export const readJson = <T>(path: string): T | undefined => {
  try {
    return JSON.parse(NodeFS.readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
};

export interface Root {
  readonly dir: string;
  readonly baseDir: string;
  readonly stateDir: string;
  readonly projectDir: string;
  readonly marksDir: string;
  /** The whole environment of every process this run starts. */
  readonly env: Record<string, string>;
}

export function createRoot(): Root {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-measure-"));
  const at = (name: string) => {
    const path = NodePath.join(dir, name);
    NodeFS.mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  };
  const baseDir = at("houston");
  const stateDir = at(NodePath.join("houston", "userdata"));
  const projectDir = at("project");
  const marksDir = at("marks");
  const home = at("home");
  const runtime = at("runtime");
  // Built from nothing: this script may run inside a Houston pane, whose HOUSTON_*, provider
  // and Electron variables must not reach the measured app.
  const env: Record<string, string> = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    LANG: process.env.LANG ?? "C.UTF-8",
    SHELL: "/bin/bash",
    HOME: home,
    XDG_CONFIG_HOME: at("config"),
    XDG_CACHE_HOME: at("cache"),
    XDG_DATA_HOME: at("data"),
    XDG_STATE_HOME: at("state"),
    XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${NodePath.join(runtime, "no-bus")}`,
    HOUSTON_HOME: baseDir,
    HOUSTON_LOG_LEVEL: "Error",
    HOUSTON_NO_BROWSER: "1",
    HOUSTON_TELEMETRY_ENABLED: "0",
  };
  writeSettings(stateDir, marksDir);
  const git = (...args: string[]) => {
    const result = NodeChildProcess.spawnSync(
      "git",
      ["-c", "user.name=perf", "-c", "user.email=perf@localhost", ...args],
      { cwd: projectDir, env, encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  };
  git("init", "--quiet", "--initial-branch=main");
  NodeFS.writeFileSync(NodePath.join(projectDir, "README.md"), "# perf\n");
  git("add", "README.md");
  git("commit", "--quiet", "--message=perf");
  return { dir, baseDir, stateDir, projectDir, marksDir, env };
}

function writeSettings(stateDir: string, marksDir: string): void {
  const write = (name: string, value: object) =>
    NodeFS.writeFileSync(NodePath.join(stateDir, name), `${JSON.stringify(value, null, 2)}\n`);
  write("settings.json", {
    providerInstances: {
      ...Object.fromEntries(BUILT_IN_INSTANCES.map((id) => [id, { driver: id, enabled: false }])),
      [PROVIDER.instance]: {
        driver: "acpRegistry",
        displayName: "Scripted (perf)",
        config: {
          source: "local",
          commandPath: process.execPath,
          commandArgs: [agentEntry, marksDir],
        },
      },
    },
    enableProviderUpdateChecks: false,
    // Generated histories carry fixed past dates; settling them would hide the measured thread.
    sidebarAutoSettleAfterDays: null,
    sidebarAutoSettleOnMerge: false,
  });
  // A returning user: onboarding is a gate in front of the app, not part of any measure.
  write("client-settings.json", {
    settings: { onboardingCompletedAt: "2026-01-01T00:00:00.000Z" },
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

interface Runtime {
  readonly pid: number;
  readonly origin: string;
}

const runtimeRecord = (root: Root) =>
  readJson<Runtime>(NodePath.join(root.stateDir, "server-runtime.json"));

export function waitForRuntime(root: Root): Promise<Runtime> {
  return waitFor("the server's runtime record", () => runtimeRecord(root), 120_000);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function stopPid(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) return;
  process.kill(pid, "SIGTERM");
  try {
    await waitFor(`process ${pid} to exit`, () => !alive(pid), 10_000);
  } catch {
    process.kill(pid, "SIGKILL");
  }
}

const trackedChildren = new Set<NodeChildProcess.ChildProcess>();

/** Runs the server's own CLI against this root; resolves its stdout. */
export function cli(root: Root, args: ReadonlyArray<string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      process.execPath,
      [serverEntry, ...args, "--base-dir", root.baseDir],
      { cwd: root.projectDir, env: root.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    trackedChildren.add(child);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      trackedChildren.delete(child);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`houston ${args.join(" ")} exited ${code}: ${err || out}`));
    });
  });
}

export const addProject = (root: Root) => cli(root, ["project", "add", root.projectDir]);

export async function startThread(root: Root, message: string, title: string): Promise<string> {
  const out = await cli(root, [
    "thread",
    "start",
    root.projectDir,
    message,
    "--title",
    title,
    "--provider",
    PROVIDER.instance,
    "--model",
    PROVIDER.model,
    "--wait",
    "--json",
  ]);
  return (JSON.parse(out) as { threadId: string }).threadId;
}

export const sendMessage = (root: Root, threadId: string, message: string) =>
  cli(root, ["thread", "send", threadId, message]);

export async function startServer(root: Root): Promise<NodeChildProcess.ChildProcess> {
  const child = NodeChildProcess.spawn(process.execPath, [serverEntry, "serve"], {
    cwd: root.projectDir,
    env: { ...root.env, HOUSTON_PORT: String(await freePort()) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  trackedChildren.add(child);
  let errors = "";
  child.stderr.on("data", (chunk) => (errors = `${errors}${chunk}`.slice(-2000)));
  child.once("close", () => trackedChildren.delete(child));
  await waitForRuntime(root).catch((cause: Error) => {
    throw new Error(`${cause.message}; stderr: ${errors}`);
  });
  return child;
}

/** Playwright is untyped here: the handles cross into page code, which is passed as source. */
type Loose = any;

export interface Desktop {
  readonly app: Loose;
  readonly page: Loose;
  readonly pids: () => Promise<{ renderer: number; main: number; gpu: number | undefined }>;
}

export function desktopRefusal(): string | undefined {
  if (!NodeFS.existsSync(desktopEntry)) return "the desktop app is not built (pnpm build:desktop)";
  if (process.env.HOUSTON_TEST_KEYRING !== "1") {
    return "run this under scripts/with-test-keyring.sh, so the host keyring is never touched";
  }
  if (
    !process.env.HOUSTON_TEST_KEYRING_DISPLAY &&
    !process.env.HOUSTON_TEST_KEYRING_WAYLAND_DISPLAY
  ) {
    return "no DISPLAY or WAYLAND_DISPLAY to open a window on";
  }
  return undefined;
}

let desktop: Desktop | undefined;

export async function launchDesktop(root: Root, extraEnv: Record<string, string> = {}) {
  const require = NodeModule.createRequire(NodePath.join(repoRoot, "scripts", "package.json"));
  const desktopRequire = NodeModule.createRequire(NodePath.join(desktopDir, "package.json"));
  const { _electron } = (await import("playwright-core")) as Loose;
  const loader = NodePath.join(
    NodePath.dirname(require.resolve("playwright-core")),
    "lib",
    "server",
    "electron",
    "loader.js",
  );
  // Playwright's loader swaps the keyring for Chromium's plaintext store; drop those switches.
  const shim = NodePath.join(root.dir, "playwright-loader.cjs");
  NodeFS.writeFileSync(
    shim,
    `const { app } = require("electron");
const append = app.commandLine.appendSwitch.bind(app.commandLine);
app.commandLine.appendSwitch = (name, value) => {
  if (name !== "password-store" && name !== "use-mock-keychain") append(name, value);
};
require(${JSON.stringify(loader)});
`,
  );
  const sessionRuntime = process.env.HOUSTON_TEST_KEYRING_SESSION_RUNTIME_DIR ?? "";
  const wayland = process.env.HOUSTON_TEST_KEYRING_WAYLAND_DISPLAY;
  const display = process.env.HOUSTON_TEST_KEYRING_DISPLAY;
  const artifactsDir = NodePath.join(root.dir, "playwright");
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  const ownListeners = process.listeners("SIGINT");
  const app = await _electron.launch({
    artifactsDir,
    executablePath: desktopRequire("electron") as string,
    args: [
      "-r",
      shim,
      "--password-store=gnome-libsecret",
      // Frozen conditions: one device pixel per CSS pixel, and no throttling when another
      // window covers this one on the live display.
      "--force-device-scale-factor=1",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      desktopEntry,
    ],
    cwd: desktopDir,
    env: {
      ...root.env,
      // The host's keychain and Chromium's OSCrypt use the wrapper's private bus.
      DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? "",
      HOUSTON_CHANNEL: "perf-measure",
      VITE_DEV_SERVER_URL: "",
      // Electron picks Wayland or X11 from the session type; X11 also needs the cookie file.
      ...(process.env.XDG_SESSION_TYPE ? { XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE } : {}),
      ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
      ...(display ? { DISPLAY: display } : {}),
      ...(wayland
        ? {
            WAYLAND_DISPLAY: NodePath.isAbsolute(wayland)
              ? wayland
              : NodePath.join(sessionRuntime, wayland),
          }
        : {}),
      ...extraEnv,
    },
  });
  // Playwright's own handler exits the process once Electron closes, before cleanup() is done.
  for (const listener of process.listeners("SIGINT")) {
    if (!ownListeners.includes(listener)) process.off("SIGINT", listener);
  }
  desktop = { app, page: undefined, pids: async () => ({ renderer: 0, main: 0, gpu: undefined }) };
  const page: Loose = await waitFor(
    "the main window",
    () =>
      app
        .windows()
        .find(
          (candidate: Loose) =>
            !candidate.isClosed() && /^(houston|https?):/u.test(candidate.url()),
        ),
    120_000,
    100,
  );
  await app.evaluate(({ BrowserWindow }: Loose, size: typeof WINDOW) => {
    const window = BrowserWindow.getAllWindows().find((each: Loose) => !each.isDestroyed());
    window.unmaximize();
    window.setContentSize(size.width, size.height);
  }, WINDOW);
  await wait(500);
  desktop = {
    app,
    page,
    pids: () =>
      app.evaluate(({ app: electron, BrowserWindow }: Loose) => {
        const window = BrowserWindow.getAllWindows().find((each: Loose) => !each.isDestroyed());
        return {
          renderer: window.webContents.getOSProcessId(),
          main: process.pid,
          gpu: electron.getAppMetrics().find((each: Loose) => each.type === "GPU")?.pid,
        };
      }),
  };
  return desktop;
}

export async function windowState(page: Loose) {
  const state = (await page.evaluate(
    `({ width: innerWidth, height: innerHeight, devicePixelRatio, visibility: document.visibilityState })`,
  )) as { width: number; height: number; devicePixelRatio: number; visibility: string };
  if (state.width !== WINDOW.width || state.height !== WINDOW.height) {
    throw new Error(
      `the window is ${state.width}x${state.height}, not ${WINDOW.width}x${WINDOW.height}`,
    );
  }
  if (state.visibility !== "visible") throw new Error("the window is hidden; nothing paints");
  return state;
}

export async function dismissLayoutTour(page: Loose): Promise<void> {
  const button = page.getByRole("button", { name: "Got it", exact: true }).first();
  if (await button.isVisible().catch(() => false)) {
    await button.click();
    await button.waitFor({ state: "hidden", timeout: 5_000 });
  }
}

export function readProcStat(pid: number): ProcStat | undefined {
  try {
    return parseProcStat(NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return undefined;
  }
}

/** The power supplies the kernel lists; undefined where it lists none, such as outside Linux. */
export function readPowerSupplies(): PowerSupply[] | undefined {
  const directory = "/sys/class/power_supply";
  let names: string[];
  try {
    names = NodeFS.readdirSync(directory);
  } catch {
    return undefined;
  }
  return names.map((name) => {
    const read = (attribute: string) => {
      try {
        return NodeFS.readFileSync(NodePath.join(directory, name, attribute), "utf8").trim();
      } catch {
        return undefined;
      }
    };
    return {
      type: read("type"),
      online: read("online"),
      status: read("status"),
      scope: read("scope"),
    };
  });
}

export function childPids(parent: number): number[] {
  return NodeFS.readdirSync("/proc")
    .filter((name) => /^\d+$/u.test(name))
    .map(Number)
    .filter((pid) => readProcStat(pid)?.ppid === parent);
}

/** Reads each process once a second until `done`; a process that exits stops contributing. */
export async function sampleCpu<K extends string>(
  processes: Record<K, number | undefined>,
  done: () => boolean,
  timeoutMs: number,
): Promise<Record<K, TickReading[]>> {
  const entries = Object.entries(processes) as Array<[K, number | undefined]>;
  const readings = Object.fromEntries(entries.map(([key]) => [key, []])) as unknown as Record<
    K,
    TickReading[]
  >;
  const read = () => {
    for (const [key, pid] of entries) {
      const stat = pid === undefined ? undefined : readProcStat(pid);
      if (stat !== undefined) readings[key].push({ atMs: Date.now(), ticks: stat.ticks });
    }
  };
  const start = Date.now();
  read();
  for (let index = 1; !done(); index += 1) {
    if (Date.now() - start > timeoutMs) throw new Error(`sampling exceeded ${timeoutMs} ms`);
    await wait(Math.max(0, start + index * 1000 - Date.now()));
    if (done()) break;
    read();
  }
  return readings;
}

export async function cleanup(root: Root): Promise<void> {
  const serverPid = runtimeRecord(root)?.pid;
  if (desktop !== undefined) {
    const { app } = desktop;
    desktop = undefined;
    const child = app.process() as NodeChildProcess.ChildProcess;
    await Promise.race([app.close().catch(() => undefined), wait(15_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const child of trackedChildren) if (child.pid !== undefined) await stopPid(child.pid);
  if (serverPid !== undefined) await stopPid(serverPid);
  NodeFS.rmSync(root.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
