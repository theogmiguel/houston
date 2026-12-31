// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off globalFetch:off - verifies server startup profile marks in temp dirs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";

import { markServerStartupOnce } from "./startupTrace.ts";

const BIN = NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url));
const SERVER_DIR = NodePath.dirname(NodePath.dirname(BIN));
// oxlint-disable-next-line houston/no-global-process-runtime -- picks the spawn and kill strategy for a real child process.
const IS_WINDOWS = process.platform === "win32";
const COMPILE_CACHE = NodeFS.mkdtempSync(
  NodePath.join(NodeOS.tmpdir(), "houston-startup-trace-cache-"),
);

const tempDirs: Array<string> = [];
const childPids: Array<number> = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function killTree(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) return;
  if (IS_WINDOWS) {
    NodeChildProcess.spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

async function freePort(): Promise<number> {
  const server = NodeNet.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const sleep = (ms: number) =>
  // oxlint-disable-next-line houston/no-real-time-wait-in-tests -- waits for a real server child process.
  new Promise((resolve) => setTimeout(resolve, ms));

function readMarks(
  directory: string,
): Array<{ readonly name: string; readonly [k: string]: unknown }> {
  if (!NodeFS.existsSync(directory)) return [];
  return NodeFS.readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      NodeFS.readFileSync(NodePath.join(directory, name), "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as { readonly name: string }),
    );
}

afterEach(() => {
  for (const pid of childPids.splice(0)) killTree(pid);
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

afterAll(() => {
  NodeFS.rmSync(COMPILE_CACHE, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("server startup trace marks", () => {
  it("writes each mark once per trace directory and does nothing when disabled", () => {
    const previous = process.env.HOUSTON_STARTUP_PROFILE_DIR;
    const dir = makeTempDir("houston-server-trace-");
    try {
      delete process.env.HOUSTON_STARTUP_PROFILE_DIR;
      markServerStartupOnce("server.disabled");
      expect(readMarks(dir)).toEqual([]);

      process.env.HOUSTON_STARTUP_PROFILE_DIR = dir;
      markServerStartupOnce("server.import.binCli", { durationMs: 42 });
      markServerStartupOnce("server.import.binCli", { durationMs: 99 });
      markServerStartupOnce("server.http.firstAnswer");
      markServerStartupOnce("server.http.firstAnswer");

      const marks = readMarks(dir);
      expect(marks.map((mark) => mark.name)).toEqual([
        "server.import.binCli",
        "server.http.firstAnswer",
      ]);
      expect(marks[0]?.durationMs).toBe(42);
    } finally {
      if (previous === undefined) delete process.env.HOUSTON_STARTUP_PROFILE_DIR;
      else process.env.HOUSTON_STARTUP_PROFILE_DIR = previous;
    }
  });

  it("deduplicates server startup marks across server restarts sharing HOUSTON_STARTUP_PROFILE_DIR", () => {
    const dir = makeTempDir("houston-server-restart-trace-");
    const startupTraceUrl = new URL("./startupTrace.ts", import.meta.url).href;
    const runChild = (durationMs: number) =>
      NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { markServerStartupOnce } from ${JSON.stringify(startupTraceUrl)};
           markServerStartupOnce("server.import.binCli", { durationMs: ${durationMs} });
           markServerStartupOnce("server.http.firstAnswer");`,
        ],
        {
          env: {
            ...process.env,
            HOUSTON_STARTUP_PROFILE_DIR: dir,
          },
          encoding: "utf8",
        },
      );

    // A corrupt pre-existing trace file must not crash startup or prevent recording.
    NodeFS.writeFileSync(NodePath.join(dir, "server-corrupt.jsonl"), "{not-valid-json\n", "utf8");

    const first = runChild(111);
    expect(first.status).toBe(0);
    expect(first.stderr).toBe("");

    const second = runChild(222);
    expect(second.status).toBe(0);
    expect(second.stderr).toBe("");

    const files = NodeFS.readdirSync(dir);
    expect(files.every((name) => name.endsWith(".jsonl"))).toBe(true);

    const marks = files
      .filter((name) => name.endsWith(".jsonl") && name !== "server-corrupt.jsonl")
      .flatMap((name) =>
        NodeFS.readFileSync(NodePath.join(dir, name), "utf8")
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map(
            (line) => JSON.parse(line) as { readonly name: string; readonly durationMs?: number },
          ),
      );

    const importMarks = marks.filter((mark) => mark.name === "server.import.binCli");
    const firstAnswerMarks = marks.filter((mark) => mark.name === "server.http.firstAnswer");
    expect(importMarks).toHaveLength(1);
    expect(importMarks[0]?.durationMs).toBe(111);
    expect(firstAnswerMarks).toHaveLength(1);
  });

  it("emits server.import.binCli and server.http.firstAnswer once each during server launch", async () => {
    const root = makeTempDir("houston-server-launch-trace-");
    const home = NodePath.join(root, "home");
    const profileDir = NodePath.join(root, "profile-trace");
    const tmp = NodePath.join(root, "tmp");
    NodeFS.mkdirSync(tmp, { recursive: true });
    const port = await freePort();
    const secret = `secret-${port}`;
    // oxlint-disable-next-line houston/no-wall-clock-in-tests -- bootstrap token matches the child server clock.
    const window = Math.floor(Date.now() / (12 * 60 * 60 * 1000));
    const token = NodeCrypto.createHmac("sha256", secret)
      .update(`houston-desktop-bootstrap:${window}`)
      .digest("hex");

    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const env: NodeJS.ProcessEnv = {
      PATH: IS_WINDOWS
        ? [NodePath.dirname(process.execPath), NodePath.join(systemRoot, "System32")].join(";")
        : [NodePath.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
      HOME: root,
      USERPROFILE: root,
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      XDG_CONFIG_HOME: NodePath.join(root, ".config"),
      XDG_DATA_HOME: NodePath.join(root, ".local", "share"),
      XDG_STATE_HOME: NodePath.join(root, ".local", "state"),
      XDG_CACHE_HOME: NodePath.join(root, ".cache"),
      NODE_COMPILE_CACHE: COMPILE_CACHE,
      HOUSTON_STARTUP_PROFILE_DIR: profileDir,
      HOUSTON_TELEMETRY_ENABLED: "false",
      ...(IS_WINDOWS
        ? {
            SystemRoot: systemRoot,
            APPDATA: NodePath.join(root, "AppData", "Roaming"),
            LOCALAPPDATA: NodePath.join(root, "AppData", "Local"),
          }
        : {}),
    };

    const child = NodeChildProcess.spawn(process.execPath, [BIN, "--bootstrap-fd", "0"], {
      cwd: SERVER_DIR,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: !IS_WINDOWS,
      windowsHide: true,
    });
    if (child.pid !== undefined) childPids.push(child.pid);
    const output: Array<string> = [];
    child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    let exited: number | null | undefined;
    child.on("exit", (code) => {
      exited = code;
    });

    child.stdin?.write(
      `${JSON.stringify({
        mode: "desktop",
        noBrowser: true,
        port,
        houstonHome: home,
        host: "127.0.0.1",
        desktopBootstrapToken: token,
        desktopBootstrapSecret: secret,
        shellEnvironmentPrepared: true,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      })}\n`,
    );
    child.stdin?.end();

    let ready = false;
    for (let waited = 0; waited < 90_000; waited += 200) {
      if (exited !== undefined) {
        throw new Error(`server exited with ${exited} before ready:\n${output.join("")}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/.well-known/houston/environment`, {
          signal: AbortSignal.timeout(3_000),
        });
        await res.arrayBuffer();
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {}
      await sleep(200);
    }
    expect(ready).toBe(true);

    // Send a second HTTP request to verify server.http.firstAnswer is still emitted only once.
    const secondRes = await fetch(`http://127.0.0.1:${port}/.well-known/houston/environment`, {
      signal: AbortSignal.timeout(3_000),
    });
    await secondRes.arrayBuffer();
    expect(secondRes.status).toBe(200);

    await sleep(100);
    killTree(child.pid);

    const marks = readMarks(profileDir);
    const importMarks = marks.filter((mark) => mark.name === "server.import.binCli");
    const firstAnswerMarks = marks.filter((mark) => mark.name === "server.http.firstAnswer");

    expect(importMarks).toHaveLength(1);
    expect(typeof importMarks[0]?.durationMs).toBe("number");
    expect(firstAnswerMarks).toHaveLength(1);
    expect(NodeFS.existsSync(NodePath.join(root, ".houston"))).toBe(false);
  });
});
