import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { DesktopUpdateState } from "@houston-app/contracts";
import * as Deferred from "effect/Deferred";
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
import * as DesktopWindow from "../window/DesktopWindow.ts";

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
  readonly onLoadUrl: (url: string) => void;
}

const makeFakeWindow = (onLoadUrl: (url: string) => void): FakeWindow => {
  const window: FakeWindow = {
    loadUrls: [],
    shown: 0,
    destroyed: false,
    listeners: new Map(),
    onLoadUrl,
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
      window.onLoadUrl(url);
      return Promise.resolve();
    },
  } as unknown as Electron.BrowserWindow;
};

const makeHarness = (options: { readonly mainWindow: Option.Option<Electron.BrowserWindow> }) => {
  const windows: FakeWindow[] = [];
  const revealed: Electron.BrowserWindow[] = [];
  const written: string[] = [];
  const recoveryEvents: string[] = [];
  const created = Deferred.makeUnsafe<FakeWindow>();
  const loaded = Deferred.makeUnsafe<string>();
  const writtenSignal = Deferred.makeUnsafe<void>();
  const mainRead = Deferred.makeUnsafe<void>();
  const recoveryOpened = Deferred.makeUnsafe<void>();
  const recoveryClosed = Deferred.makeUnsafe<void>();

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () =>
      Effect.sync(() => {
        const window = makeFakeWindow((url) => Deferred.doneUnsafe(loaded, Effect.succeed(url)));
        windows.push(window);
        Deferred.doneUnsafe(created, Effect.succeed(window));
        return asBrowserWindow(window);
      }),
    main: Effect.sync(() => {
      Deferred.doneUnsafe(mainRead, Effect.void);
      return options.mainWindow;
    }),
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

  const layerDesktopWindow = Layer.succeed(DesktopWindow.DesktopWindow, {
    startupRecoveryOpened: Effect.sync(() => {
      recoveryEvents.push("opened");
      Deferred.doneUnsafe(recoveryOpened, Effect.void);
    }),
    startupRecoveryClosed: Effect.sync(() => {
      recoveryEvents.push("closed");
      Deferred.doneUnsafe(recoveryClosed, Effect.void);
    }),
  } as unknown as DesktopWindow.DesktopWindow["Service"]);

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
        Deferred.doneUnsafe(writtenSignal, Effect.void);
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
    windows,
    revealed,
    written,
    recoveryEvents,
    created,
    loaded,
    writtenSignal,
    mainRead,
    recoveryOpened,
    recoveryClosed,
    layer: Layer.mergeAll(
      DesktopState.layer,
      layerUpdates,
      layerEnvironment,
      layerApp,
      layerShell,
      layerTheme,
      layerWindow,
      layerDesktopWindow,
      layerFileSystem,
    ),
  };
};

describe("startup recovery window", () => {
  it.effect(
    "a start that never became ready still opens recovery when the early main window exists",
    () => {
      const harness = makeHarness({
        mainWindow: Option.some(asBrowserWindow(makeFakeWindow(() => undefined))),
      });
      return Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "The server exited with code 1.",
          output: "boom",
        });
        const url = yield* Deferred.await(harness.loaded);

        // Before the fix the early main window suppressed this and the user lost
        // Update / Reinstall / Copy details.
        assert.lengthOf(harness.windows, 1);
        assert.isTrue(url.startsWith("data:text/html"));
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    },
  );

  it.effect("a crash after the app opened stays with the app's own error view", () => {
    const harness = makeHarness({
      mainWindow: Option.some(asBrowserWindow(makeFakeWindow(() => undefined))),
    });
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      // Wait for the ready branch, so the later failure is a crash after the app opened.
      yield* Deferred.await(harness.writtenSignal);
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server crashed after start.",
        output: "",
      });
      // The failure is handled once show() decides to stay with the app window.
      yield* Deferred.await(harness.mainRead);

      assert.lengthOf(harness.windows, 0);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

  it.effect("the recovery window is shown when its page is ready", () => {
    const harness = makeHarness({
      mainWindow: Option.some(asBrowserWindow(makeFakeWindow(() => undefined))),
    });
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server exited with code 1.",
        output: "boom",
      });
      yield* Deferred.await(harness.loaded);
      const window = harness.windows[0]!;

      window.fireReadyToShow();
      yield* Deferred.await(harness.recoveryOpened);
      assert.strictEqual(window.shown, 1);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

  it.effect("a crash with no main window still opens recovery, as after a macOS close", () => {
    const harness = makeHarness({ mainWindow: Option.none() });
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      yield* Deferred.await(harness.writtenSignal);
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server crashed after start.",
        output: "",
      });
      yield* Deferred.await(harness.created);

      // macOS destroys the window on close; the Dock click must bring the error back.
      assert.lengthOf(harness.windows, 1);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

  it.effect("closing the recovery window hands the launch back to the app window", () => {
    const harness = makeHarness({
      mainWindow: Option.some(asBrowserWindow(makeFakeWindow(() => undefined))),
    });
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server exited with code 1.",
        output: "boom",
      });
      yield* Deferred.await(harness.loaded);
      const window = harness.windows[0]!;
      window.fireReadyToShow();
      yield* Deferred.await(harness.recoveryOpened);

      asBrowserWindow(window).close();
      yield* Deferred.await(harness.recoveryClosed);
      assert.deepStrictEqual(harness.recoveryEvents, ["opened", "closed"]);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });
});
