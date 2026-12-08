import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { DesktopUpdateState } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type * as Electron from "electron";

import * as DesktopStartupRecovery from "./DesktopStartupRecovery.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";

const updateState: DesktopUpdateState = {
  enabled: false,
  status: "disabled",
  channel: "latest",
  currentVersion: "1.2.3",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

interface FakeWindow {
  readonly loadUrls: string[];
  shown: number;
  destroyed: boolean;
  fireReadyToShow: () => void;
  readonly listeners: Map<string, () => void>;
}

const makeFakeWindow = (): FakeWindow => {
  const window: FakeWindow = {
    loadUrls: [],
    shown: 0,
    destroyed: false,
    listeners: new Map(),
    fireReadyToShow: () => window.listeners.get("ready-to-show")?.(),
  };
  return window;
};

const asBrowserWindow = (window: FakeWindow) => {
  const listeners = window.listeners;
  return {
    webContents: {
      setWindowOpenHandler: () => undefined,
      on: () => undefined,
    },
    isDestroyed: () => window.destroyed,
    once: (event: string, listener: () => void) => {
      listeners.set(event, listener);
    },
    show: () => {
      window.shown += 1;
    },
    close: () => {
      window.destroyed = true;
      listeners.get("closed")?.();
    },
    loadURL: (url: string) => {
      window.loadUrls.push(url);
      return Promise.resolve();
    },
  } as unknown as Electron.BrowserWindow;
};

const makeHarness = (options: { readonly mainWindow: Option.Option<Electron.BrowserWindow> }) => {
  const created: FakeWindow[] = [];
  const revealed: Electron.BrowserWindow[] = [];
  const written: string[] = [];

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () =>
      Effect.sync(() => {
        const window = makeFakeWindow();
        created.push(window);
        return asBrowserWindow(window);
      }),
    main: Effect.succeed(options.mainWindow),
    currentMainOrFirst: Effect.succeed(options.mainWindow),
    focusedMainOrFirst: Effect.succeed(options.mainWindow),
    reveal: (window: Electron.BrowserWindow) =>
      Effect.sync(() => {
        revealed.push(window);
      }),
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    sendAll: () => Effect.void,
    destroyAll: Effect.void,
    syncAllAppearance: () => Effect.void,
  } as unknown as ElectronWindow.ElectronWindow["Service"]);

  const layerApp = Layer.succeed(ElectronApp.ElectronApp, {
    quit: Effect.void,
    on: () => Effect.void,
  } as unknown as ElectronApp.ElectronApp["Service"]);

  const layerShell = Layer.succeed(ElectronShell.ElectronShell, {
    openExternal: () => Effect.succeed(true),
    openSystemSettings: () => Effect.succeed(true),
    copyText: () => Effect.void,
  } as unknown as ElectronShell.ElectronShell["Service"]);

  const layerTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
    shouldUseDarkColors: Effect.succeed(false),
    setSource: () => Effect.void,
    onUpdated: () => Effect.void,
  } as unknown as ElectronTheme.ElectronTheme["Service"]);

  const layerUpdates = Layer.succeed(DesktopUpdates.DesktopUpdates, {
    getState: Effect.succeed(updateState),
    subscribe: Effect.succeed({ latest: updateState, changes: Stream.empty }),
    check: () => Effect.succeed({ checked: false, state: updateState }),
  } as unknown as DesktopUpdates.DesktopUpdates["Service"]);

  const layerFileSystem = FileSystem.layerNoop({
    readFileString: (path) =>
      Effect.fail(
        PlatformError.systemError({
          module: "FileSystem",
          method: "readFileString",
          _tag: "NotFound",
          pathOrDescriptor: path,
        }),
      ),
    writeFileString: (_path, data) =>
      Effect.sync(() => {
        written.push(data);
      }),
  });

  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: `/tmp/houston-desktop-recovery-home-${process.pid}`,
    platform: "linux",
    processArch: "x64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        DesktopConfig.layerTest({
          HOUSTON_HOME: `/tmp/houston-desktop-recovery-${process.pid}`,
        }),
      ),
    ),
  );

  return {
    created,
    revealed,
    written,
    layer: Layer.mergeAll(
      DesktopState.layer,
      layerUpdates,
      layerEnvironment,
      layerApp,
      layerShell,
      layerTheme,
      layerWindow,
      layerFileSystem,
    ),
  };
};

const waitFor = (predicate: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 100 && !predicate(); i += 1) {
      yield* Effect.yieldNow;
    }
  });

describe("startup recovery window", () => {
  it.effect(
    "a start that never became ready still opens recovery when the early main window exists",
    () => {
      const harness = makeHarness({ mainWindow: Option.some(asBrowserWindow(makeFakeWindow())) });
      return Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "The server exited with code 1.",
          output: "boom",
        });
        yield* waitFor(() => harness.created.length > 0);

        // Before the fix the early main window suppressed this and the user lost
        // Update / Reinstall / Copy details.
        assert.lengthOf(harness.created, 1);
        assert.isTrue(harness.created[0]?.loadUrls[0]?.startsWith("data:text/html"));
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    },
  );

  it.effect("a crash after the app opened stays with the app's own error view", () => {
    const harness = makeHarness({ mainWindow: Option.some(asBrowserWindow(makeFakeWindow())) });
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      // Wait for the ready branch, so the later failure is a crash after the app opened.
      yield* waitFor(() => harness.written.length > 0);
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server crashed after start.",
        output: "",
      });
      yield* waitFor(() => false);

      assert.lengthOf(harness.created, 0);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

  it.effect("the recovery window is shown when its page is ready", () => {
    const harness = makeHarness({ mainWindow: Option.some(asBrowserWindow(makeFakeWindow())) });
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server exited with code 1.",
        output: "boom",
      });
      yield* waitFor(() => harness.created.length > 0);

      harness.created[0]?.fireReadyToShow();
      assert.strictEqual(harness.created[0]?.shown, 1);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });
});
