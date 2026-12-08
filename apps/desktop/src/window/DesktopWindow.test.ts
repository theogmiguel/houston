import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type * as Electron from "electron";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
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
import * as DesktopWindow from "./DesktopWindow.ts";

interface FakeWebContents {
  sent: Array<{ channel: string; payload: unknown }>;
}

const makeHarness = () => {
  const reveals: Array<"main" | "splash"> = [];
  const webContents: FakeWebContents = { sent: [] };
  const splashListeners = new Map<string, () => void>();
  let mainWindow: Electron.BrowserWindow | null = null;

  const main = {
    webContents: {
      send: (channel: string, payload: unknown) => {
        webContents.sent.push({ channel, payload });
      },
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
    },
    isDestroyed: () => false,
  } as unknown as Electron.BrowserWindow;

  const splash = {
    webContents: {},
    isDestroyed: () => false,
    once: (event: string, listener: () => void) => {
      splashListeners.set(event, listener);
    },
    loadURL: () => Promise.resolve(),
    show: () => undefined,
  } as unknown as Electron.BrowserWindow;

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.succeed(splash),
    main: Effect.sync(() => Option.fromNullishOr(mainWindow)),
    currentMainOrFirst: Effect.sync(() => Option.fromNullishOr(mainWindow)),
    focusedMainOrFirst: Effect.sync(() => Option.fromNullishOr(mainWindow)),
    reveal: (window: Electron.BrowserWindow) =>
      Effect.sync(() => {
        reveals.push(window === splash ? "splash" : "main");
      }),
    setMain: () => Effect.void,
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
      setMainWindow: () => Effect.void,
    } as unknown as PreviewManager.PreviewManager["Service"]),
    Layer.succeed(PreviewPasskeys.PreviewPasskeys, {
      bridgeEnabled: false,
    } as unknown as PreviewPasskeys.PreviewPasskeys["Service"]),
    Layer.succeed(TrayHost.TrayHost, {
      hidesOnCloseNow: () => false,
    } as unknown as TrayHost.TrayHost["Service"]),
  );

  return {
    reveals,
    webContents,
    splashListeners,
    openMainWindow: () => {
      mainWindow = main;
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

  it.effect("a menu action reaches the renderer without revealing the unpainted main window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const window = yield* DesktopWindow.DesktopWindow;
      yield* window.showConnectingSplash({ wsl: false });
      harness.openMainWindow();

      yield* window.dispatchMenuAction("reload");

      assert.deepStrictEqual(harness.reveals, ["splash"]);
      assert.deepStrictEqual(
        harness.webContents.sent.map((entry) => entry.channel),
        ["desktop:menu-action"],
      );
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });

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
});
