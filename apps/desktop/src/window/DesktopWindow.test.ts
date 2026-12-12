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
import { vi } from "vite-plus/test";

import type * as Electron from "electron";

// The window service reads connected displays directly from Electron.
vi.mock("electron", () => ({
  screen: { getAllDisplays: () => [] },
}));

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopStartupRecovery from "../app/DesktopStartupRecovery.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as TrayHost from "../tray/TrayHost.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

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

type WindowKind = "main" | "splash" | "recovery";

interface FakeWindow {
  readonly kind: WindowKind;
  readonly browserWindow: Electron.BrowserWindow;
  readonly loadUrls: string[];
  readonly closed: Deferred.Deferred<void>;
  readonly visible: boolean;
  readonly destroyed: boolean;
}

const makeFakeWindow = (input: {
  readonly kind: WindowKind;
  readonly id: number;
  readonly onShow?: (() => void) | undefined;
}): FakeWindow => {
  const listeners = new Map<string, Array<(...args: readonly unknown[]) => void>>();
  const onceListeners = new Map<string, Array<(...args: readonly unknown[]) => void>>();
  const contentsListeners = new Map<string, Array<(...args: readonly unknown[]) => void>>();
  const contentsOnceListeners = new Map<string, Array<(...args: readonly unknown[]) => void>>();
  const state = { visible: false, destroyed: false };
  const closed = Deferred.makeUnsafe<void>();
  const loadUrls: string[] = [];

  const add = (
    map: Map<string, Array<(...args: readonly unknown[]) => void>>,
    event: string,
    listener: (...args: readonly unknown[]) => void,
  ) => {
    map.set(event, [...(map.get(event) ?? []), listener]);
  };
  const emitFrom = (
    map: Map<string, Array<(...args: readonly unknown[]) => void>>,
    onceMap: Map<string, Array<(...args: readonly unknown[]) => void>>,
    event: string,
    args: readonly unknown[],
  ) => {
    for (const listener of map.get(event) ?? []) listener(...args);
    const once = [...(onceMap.get(event) ?? [])];
    onceMap.delete(event);
    for (const listener of once) listener(...args);
  };

  const webContents = {
    on: (event: string, listener: (...args: readonly unknown[]) => void) =>
      add(contentsListeners, event, listener),
    once: (event: string, listener: (...args: readonly unknown[]) => void) =>
      add(contentsOnceListeners, event, listener),
    send: () => undefined,
    isDestroyed: () => state.destroyed,
    isLoadingMainFrame: () => false,
    getURL: () => "",
    setWindowOpenHandler: () => undefined,
    setBackgroundThrottling: () => undefined,
    openDevTools: () => undefined,
  };

  const emit = (event: string, ...args: readonly unknown[]) =>
    emitFrom(listeners, onceListeners, event, args);
  const emitContents = (event: string, ...args: readonly unknown[]) =>
    emitFrom(contentsListeners, contentsOnceListeners, event, args);

  const browserWindow = {
    id: input.id,
    webContents,
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    on: (event: string, listener: (...args: readonly unknown[]) => void) =>
      add(listeners, event, listener),
    once: (event: string, listener: (...args: readonly unknown[]) => void) =>
      add(onceListeners, event, listener),
    show: () => {
      state.visible = true;
      emit("show");
      input.onShow?.();
    },
    hide: () => {
      state.visible = false;
    },
    close: () => {
      if (state.destroyed) return;
      state.destroyed = true;
      state.visible = false;
      emit("closed");
      Deferred.doneUnsafe(closed, Effect.void);
    },
    destroy: () => {
      state.destroyed = true;
      state.visible = false;
    },
    focus: () => undefined,
    maximize: () => undefined,
    isMaximized: () => false,
    isMinimized: () => false,
    isFullScreen: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    getNormalBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    setAutoHideCursor: () => undefined,
    setTitle: () => undefined,
    loadURL: (url: string) => {
      loadUrls.push(url);
      // The fake page paints at once: ready-to-show, then did-finish-load.
      emit("ready-to-show");
      emitContents("did-finish-load");
      return Promise.resolve();
    },
  } as unknown as Electron.BrowserWindow;

  return {
    kind: input.kind,
    browserWindow,
    loadUrls,
    closed,
    get visible() {
      return state.visible;
    },
    get destroyed() {
      return state.destroyed;
    },
  };
};

const makeHarness = () => {
  const reveals: WindowKind[] = [];
  const windows: FakeWindow[] = [];
  let mainWindow: Electron.BrowserWindow | null = null;
  const splashShown = Deferred.makeUnsafe<void>();
  const recoveryShown = Deferred.makeUnsafe<void>();
  const mainRevealed = Deferred.makeUnsafe<void>();
  const staticMain = makeFakeWindow({ kind: "main", id: 100 });

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: (
      options: Electron.BrowserWindowConstructorOptions,
      behavior?: { readonly auxiliary?: boolean },
    ) =>
      Effect.sync(() => {
        const kind: WindowKind = behavior?.auxiliary
          ? "recovery"
          : options.width === 360
            ? "splash"
            : "main";
        const window = makeFakeWindow({
          kind,
          id: windows.length + 1,
          onShow:
            kind === "splash"
              ? () => Deferred.doneUnsafe(splashShown, Effect.void)
              : kind === "recovery"
                ? () => Deferred.doneUnsafe(recoveryShown, Effect.void)
                : undefined,
        });
        windows.push(window);
        return window.browserWindow;
      }),
    main: Effect.sync(() => Option.fromNullishOr(mainWindow)),
    currentMainOrFirst: Effect.sync(() => Option.fromNullishOr(mainWindow)),
    focusedMainOrFirst: Effect.sync(() => Option.fromNullishOr(mainWindow)),
    reveal: (window: Electron.BrowserWindow) =>
      Effect.sync(() => {
        const target = windows.find((fake) => fake.browserWindow === window);
        const kind = target?.kind ?? "main";
        reveals.push(kind);
        if (target !== undefined && !target.visible) target.browserWindow.show();
        if (kind === "main") Deferred.doneUnsafe(mainRevealed, Effect.void);
      }),
    setMain: (window: Electron.BrowserWindow) =>
      Effect.sync(() => {
        mainWindow = window;
      }),
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    sendAll: () => Effect.void,
    destroyAll: Effect.void,
    syncAllAppearance: () => Effect.void,
  } as unknown as ElectronWindow.ElectronWindow["Service"]);

  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: `/tmp/houston-desktop-window-home-${process.pid}`,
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
        DesktopConfig.layerTest({ HOUSTON_HOME: `/tmp/houston-desktop-window-${process.pid}` }),
      ),
    ),
  );

  const dependencies = Layer.mergeAll(
    DesktopState.layer,
    layerEnvironment,
    layerWindow,
    Layer.succeed(ElectronApp.ElectronApp, {
      quit: Effect.void,
      on: () => Effect.void,
    } as unknown as ElectronApp.ElectronApp["Service"]),
    Layer.succeed(ElectronShell.ElectronShell, {
      parseSafeExternalUrl: () => Option.none(),
      openExternal: () => Effect.succeed(true),
      copyText: () => Effect.void,
    } as unknown as ElectronShell.ElectronShell["Service"]),
    Layer.succeed(ElectronTheme.ElectronTheme, {
      shouldUseDarkColors: Effect.succeed(false),
    } as unknown as ElectronTheme.ElectronTheme["Service"]),
    Layer.succeed(ElectronMenu.ElectronMenu, {
      popupTemplate: () => Effect.void,
    } as unknown as ElectronMenu.ElectronMenu["Service"]),
    Layer.succeed(DesktopAssets.DesktopAssets, {
      iconPaths: Effect.succeed({ png: Option.none(), ico: Option.none() }),
    } as unknown as DesktopAssets.DesktopAssets["Service"]),
    Layer.succeed(DesktopAppSettings.DesktopAppSettings, {
      get: Effect.succeed(DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS),
      setMainWindowBounds: () => Effect.void,
    } as unknown as DesktopAppSettings.DesktopAppSettings["Service"]),
    Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
      get: Effect.succeedNone,
    } as unknown as DesktopClientSettings.DesktopClientSettings["Service"]),
    Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
      register: () => Effect.void,
      shutdown: Effect.void,
    } as unknown as DesktopRendererHistory.DesktopRendererHistory["Service"]),
    Layer.succeed(PreviewManager.PreviewManager, {
      getBrowserSession: () => Effect.void,
      setMainWindow: () => Effect.void,
      reapplyZoom: () => Effect.void,
    } as unknown as PreviewManager.PreviewManager["Service"]),
    Layer.succeed(PreviewPasskeys.PreviewPasskeys, {
      bridgeEnabled: false,
    } as unknown as PreviewPasskeys.PreviewPasskeys["Service"]),
    Layer.succeed(TrayHost.TrayHost, {
      hidesOnCloseNow: () => false,
    } as unknown as TrayHost.TrayHost["Service"]),
    Layer.succeed(DesktopUpdates.DesktopUpdates, {
      getState: Effect.succeed(updateState),
      subscribe: Effect.succeed({ latest: updateState, changes: Stream.empty }),
      check: () => Effect.succeed({ checked: false, state: updateState }),
    } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
    FileSystem.layerNoop({
      readFileString: (path) =>
        Effect.fail(
          PlatformError.systemError({
            module: "FileSystem",
            method: "readFileString",
            _tag: "NotFound",
            pathOrDescriptor: path,
          }),
        ),
      writeFileString: () => Effect.void,
    }),
  );

  return {
    reveals,
    windows,
    splashShown,
    recoveryShown,
    mainRevealed,
    visibleWindows: () => windows.filter((window) => window.visible).map((window) => window.kind),
    findWindow: (kind: WindowKind) => windows.find((window) => window.kind === kind),
    openMainWindow: () => {
      mainWindow = staticMain.browserWindow;
    },
    layer: DesktopWindow.layer.pipe(Layer.provideMerge(dependencies)),
  };
};

describe("focus during the boot window", () => {
  it.effect("activation focuses the connecting splash, not the unpainted main window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const window = yield* DesktopWindow.DesktopWindow;
      yield* window.showConnectingSplash({ wsl: false });
      harness.openMainWindow();

      yield* window.activate;

      assert.deepStrictEqual(harness.reveals, ["splash"]);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

  it.effect(
    "a menu action reaches the renderer without revealing the unpainted main window",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const window = yield* DesktopWindow.DesktopWindow;
        yield* window.showConnectingSplash({ wsl: false });
        harness.openMainWindow();

        yield* window.dispatchMenuAction("reload");

        assert.deepStrictEqual(harness.reveals, ["splash"]);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    },
  );

  it.effect("after the first reveal, activation reveals the main window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      const window = yield* DesktopWindow.DesktopWindow;
      yield* window.showConnectingSplash({ wsl: false });
      harness.openMainWindow();
      yield* Deferred.succeed(state.mainWindowRevealed, undefined);

      yield* window.activate;

      assert.deepStrictEqual(harness.reveals, ["main"]);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

  it.effect("before the first reveal, activation focuses nothing when no splash exists", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const window = yield* DesktopWindow.DesktopWindow;
      harness.openMainWindow();

      yield* window.activate;

      // The launch gate owns the first reveal; an unpainted main must not be shown.
      assert.deepStrictEqual(harness.reveals, []);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });
});

describe("the never-ready launch", () => {
  it.effect("ends with exactly one visible window: the startup recovery window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      const window = yield* DesktopWindow.DesktopWindow;
      yield* DesktopStartupRecovery.listen.pipe(Effect.forkScoped);

      yield* window.showConnectingSplash({ wsl: false });
      yield* Deferred.await(harness.splashShown);
      yield* window.createMainEarly;

      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "The server exited with code 1.",
        output: "boom",
      });
      // The backend pool records the same failure on the window.
      yield* window.handleBackendStartFailure;
      yield* Deferred.await(harness.recoveryShown);
      // Recovery replaced the splash; the app window stays hidden.
      yield* Deferred.await(harness.findWindow("splash")!.closed);

      assert.deepStrictEqual(harness.visibleWindows(), ["recovery"]);

      // The user closes recovery: the painted app window takes over.
      harness.findWindow("recovery")?.browserWindow.close();
      yield* Deferred.await(harness.mainRevealed);
      assert.deepStrictEqual(harness.visibleWindows(), ["main"]);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });
});
