// @effect-diagnostics nodeBuiltinImport:off - verifies startup profile marks in temp directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { afterEach } from "vite-plus/test";

import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopBootstrapSecret from "../backend/DesktopBootstrapSecret.ts";
import * as DesktopServerAttachment from "../backend/DesktopServerAttachment.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopServerStatus from "../backend/DesktopServerStatus.ts";
import * as DesktopBrowserHost from "../preview/DesktopBrowserHost.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopState from "./DesktopState.ts";
import { markStartupOnce } from "./DesktopStartupTrace.ts";

const tempDirs: Array<string> = [];
let savedProfileDir: string | undefined;
let profileDirSaved = false;

function withProfileDir(): string {
  if (!profileDirSaved) {
    savedProfileDir = process.env.HOUSTON_STARTUP_PROFILE_DIR;
    profileDirSaved = true;
  }
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-desktop-trace-"));
  tempDirs.push(dir);
  process.env.HOUSTON_STARTUP_PROFILE_DIR = dir;
  return dir;
}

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
  if (profileDirSaved) {
    if (savedProfileDir === undefined) delete process.env.HOUSTON_STARTUP_PROFILE_DIR;
    else process.env.HOUSTON_STARTUP_PROFILE_DIR = savedProfileDir;
    profileDirSaved = false;
  }
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function makeTempEnvironment(root: string) {
  const baseDir = NodePath.join(root, "houston-home");
  NodeFS.mkdirSync(baseDir, { recursive: true });
  return DesktopEnvironment.layer({
    dirname: root,
    homeDirectory: root,
    platform: "linux",
    processArch: "x64",
    appVersion: "1.2.3",
    appPath: root,
    isPackaged: true,
    resourcesPath: root,
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        DesktopConfig.layerTest({ HOUSTON_HOME: baseDir }),
      ),
    ),
  );
}

function makeFakeRunningSpawner(spawns: Ref.Ref<number>) {
  return ChildProcessSpawner.make(() =>
    Effect.gen(function* () {
      const count = yield* Ref.updateAndGet(spawns, (n) => n + 1);
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      yield* Effect.addFinalizer(() =>
        Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0)).pipe(Effect.asVoid),
      );
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(8000 + count),
        exitCode: Deferred.await(exited),
        exitStatus: Deferred.await(exited).pipe(
          Effect.map((code) => ({ _tag: "Exited" as const, code })),
        ),
        isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
        kill: () => Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0)).pipe(Effect.asVoid),
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
}

describe("DesktopStartupTrace marks", () => {
  it("does nothing when HOUSTON_STARTUP_PROFILE_DIR is unset and deduplicates marks per launch", () => {
    const dir = withProfileDir();
    delete process.env.HOUSTON_STARTUP_PROFILE_DIR;
    markStartupOnce("bootstrap-secret.read");
    assert.deepStrictEqual(readMarks(dir), []);

    process.env.HOUSTON_STARTUP_PROFILE_DIR = dir;
    markStartupOnce("bootstrap-secret.read");
    markStartupOnce("bootstrap-secret.read");
    assert.deepStrictEqual(
      readMarks(dir).map((mark) => mark.name),
      ["bootstrap-secret.read"],
    );
  });

  it.effect(
    "emits bootstrap-secret.read once when DesktopBackendConfiguration resolves secrets",
    () =>
      Effect.gen(function* () {
        const profileDir = withProfileDir();
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-trace-cfg-"));
        tempDirs.push(root);

        const envLayer = makeTempEnvironment(root);
        const deps = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          envLayer,
          Layer.succeed(
            DesktopBootstrapSecret.DesktopBootstrapSecret,
            DesktopBootstrapSecret.DesktopBootstrapSecret.of({
              resolve: Effect.succeed({
                secret: "0123456789abcdef0123456789abcdef",
                warning: Option.none(),
              }),
            }),
          ),
          Layer.succeed(
            DesktopShellEnvironment.DesktopShellEnvironment,
            DesktopShellEnvironment.DesktopShellEnvironment.of({
              installIntoProcess: Effect.succeed(true),
              awaitDiscovery: Effect.succeed(true),
              updates: Stream.empty,
            }),
          ),
          Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
            backendConfig: Effect.succeed({
              port: 3773,
              bindHost: "127.0.0.1",
              httpBaseUrl: new URL("http://127.0.0.1:3773"),
              tailscaleServeEnabled: false,
              tailscaleServePort: 443,
            }),
          } as unknown as DesktopServerExposure.DesktopServerExposure["Service"]),
          DesktopWslEnvironment.layerTest(),
          Layer.succeed(
            DesktopWslServerTree.DesktopWslServerTree,
            DesktopWslServerTree.DesktopWslServerTree.of({
              ensure: Effect.succeed({ ok: true, root }),
            }),
          ),
          DesktopAppSettings.layerTest(),
        );

        const configuration = yield* DesktopBackendConfiguration.make.pipe(Effect.provide(deps));
        yield* configuration.currentBootstrapToken;
        yield* configuration.currentBootstrapToken;

        const secretMarks = readMarks(profileDir).filter(
          (mark) => mark.name === "bootstrap-secret.read",
        );
        assert.lengthOf(secretMarks, 1);
      }),
  );

  it.effect(
    "emits shell-environment.install once when DesktopShellEnvironment installs into process",
    () =>
      Effect.gen(function* () {
        const profileDir = withProfileDir();
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-trace-shell-"));
        tempDirs.push(root);

        const noopSpawner = ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(7001),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              exitStatus: Effect.succeed({
                _tag: "Exited" as const,
                code: ChildProcessSpawner.ExitCode(0),
              }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          ),
        );

        const layer = DesktopShellEnvironment.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              makeTempEnvironment(root),
              NodeServices.layer,
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, noopSpawner),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const shellEnv = yield* DesktopShellEnvironment.DesktopShellEnvironment;
          yield* shellEnv.installIntoProcess;
          yield* shellEnv.installIntoProcess;
        }).pipe(Effect.provide(layer), Effect.scoped);

        const shellMarks = readMarks(profileDir).filter(
          (mark) => mark.name === "shell-environment.install",
        );
        assert.lengthOf(shellMarks, 1);
      }),
  );

  it.live("emits server.spawn and server.ready once each across primary start and restart", () =>
    Effect.gen(function* () {
      const profileDir = withProfileDir();
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-trace-pool-"));
      tempDirs.push(root);

      const spawns = yield* Ref.make(0);
      const readyCount = yield* Ref.make(0);
      const startConfig: DesktopBackendManager.DesktopBackendStartConfig = {
        executablePath: "/usr/bin/node",
        entryPath: NodePath.join(root, "bin.mjs"),
        cwd: root,
        args: [],
        env: {},
        extendEnv: true,
        bootstrap: {
          mode: "desktop",
          noBrowser: true,
          port: 14183,
          houstonHome: NodePath.join(root, "houston-home"),
          host: "127.0.0.1",
          desktopBootstrapToken: "token",
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        },
        bootstrapDelivery: "fd3",
        httpBaseUrl: new URL("http://127.0.0.1:14183"),
        captureOutput: false,
        preflightFailure: Option.none(),
      };

      const envLayer = makeTempEnvironment(root);
      const hostLayer = Layer.mergeAll(
        envLayer,
        DesktopState.layer,
        FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, makeFakeRunningSpawner(spawns)),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 })),
            ),
          ),
        ),
        Layer.succeed(
          DesktopBackendConfiguration.DesktopBackendConfiguration,
          DesktopBackendConfiguration.DesktopBackendConfiguration.of({
            currentBootstrapToken: Effect.succeed("token"),
            resolvePrimary: Effect.succeed(startConfig),
            resolvePrimaryLabel: Effect.succeed("Local environment"),
            resolveWsl: () => Effect.die("unused"),
          }),
        ),
        Layer.succeed(DesktopWindow.DesktopWindow, {
          handleBackendReady: () => Ref.update(readyCount, (n) => n + 1).pipe(Effect.asVoid),
          handleBackendStartFailure: Effect.void,
          handleBackendNotReady: Effect.void,
        } as unknown as DesktopWindow.DesktopWindow["Service"]),
        Layer.succeed(ElectronDialog.ElectronDialog, {
          showErrorBox: () => Effect.void,
        } as unknown as ElectronDialog.ElectronDialog["Service"]),
        Layer.succeed(ElectronApp.ElectronApp, {
          quit: Effect.void,
        } as unknown as ElectronApp.ElectronApp["Service"]),
        DesktopAppSettings.layerTest(),
        Layer.succeed(
          DesktopServerAttachment.DesktopServerAttachment,
          DesktopServerAttachment.DesktopServerAttachment.of({
            resolve: Effect.succeed({ _tag: "NoRecord", recordPath: "", stateDir: root }),
          }),
        ),
        Layer.succeed(
          DesktopServerStatus.DesktopServerStatus,
          DesktopServerStatus.DesktopServerStatus.of({
            get: Effect.succeedNone,
            publish: () => Effect.void,
            starting: () => Effect.void,
            fail: () => Effect.void,
          }),
        ),
        Layer.succeed(ElectronWindow.ElectronWindow, {
          sendAll: () => Effect.void,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Layer.succeed(
          DesktopObservability.DesktopBackendOutputLogFactory,
          DesktopObservability.DesktopBackendOutputLogFactory.of({
            forInstance: () =>
              Effect.succeed({
                beginSession: () => Effect.void,
                writeOutputChunk: () => Effect.void,
                persistFailureSnapshot: () => Effect.void,
                persistFailure: () => Effect.void,
                discardSession: Effect.void,
              }),
          }),
        ),
        Layer.succeed(
          DesktopTelemetryPublisher.DesktopTelemetryPublisher,
          DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
            latest: Effect.succeedNone,
            changes: Stream.empty,
            encoded: Stream.empty,
            handleControlForSource: () => Effect.void,
            removeControlSource: () => Effect.void,
            publishUpdateReport: () => Effect.void,
            updateRequests: Stream.empty,
            updateCommits: Stream.empty,
            updateCancellations: Stream.empty,
          }),
        ),
        Layer.succeed(
          DesktopBrowserHost.DesktopBrowserHost,
          DesktopBrowserHost.DesktopBrowserHost.of({
            events: Stream.empty,
            handleCommandLine: () => Effect.void,
            attach: () => undefined,
            detach: () => undefined,
            setShown: () => undefined,
            humanStartedDownload: () => false,
            placeDownload: () => false,
            pointers: Stream.empty,
            painting: Stream.empty,
          }),
        ),
        DesktopWslEnvironment.layerTest(),
      );

      const poolLayer = DesktopBackendPool.layer.pipe(Layer.provide(hostLayer));

      yield* Effect.gen(function* () {
        const pool = yield* DesktopBackendPool.DesktopBackendPool;
        const primary = yield* pool.primary;
        yield* primary.start;
        assert.isTrue(yield* primary.waitForReady(Duration.seconds(5)));
        yield* primary.restart;
        assert.isTrue(yield* primary.waitForReady(Duration.seconds(5)));
      }).pipe(Effect.provide(poolLayer), Effect.scoped);

      assert.strictEqual(yield* Ref.get(spawns), 2);
      assert.strictEqual(yield* Ref.get(readyCount), 2);

      const marks = readMarks(profileDir);
      const spawnMarks = marks.filter((mark) => mark.name === "server.spawn");
      const readyMarks = marks.filter((mark) => mark.name === "server.ready");

      assert.lengthOf(spawnMarks, 1);
      assert.strictEqual(spawnMarks[0]?.pid, 8001);
      assert.lengthOf(readyMarks, 1);
      assert.strictEqual(readyMarks[0]?.origin, "http://127.0.0.1:14183");
    }),
  );
});
