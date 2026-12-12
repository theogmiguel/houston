import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as Electron from "electron";

import * as DesktopAppLinks from "./DesktopAppLinks.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

const mainWindow = {
  id: 1,
  loadURL: () => Promise.resolve(),
} as unknown as Electron.BrowserWindow;

const makeHarness = (activated: Deferred.Deferred<void>) => {
  const listeners = new Map<string, Array<(...args: readonly unknown[]) => void>>();
  const reveals: Electron.BrowserWindow[] = [];
  const activations: string[] = [];

  const emit = (event: string, ...args: readonly unknown[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };

  const layerApp = Layer.succeed(ElectronApp.ElectronApp, {
    quit: Effect.void,
    on: (event: string, listener: (...args: readonly unknown[]) => void) =>
      Effect.sync(() => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      }),
  } as unknown as ElectronApp.ElectronApp["Service"]);

  const layerShell = Layer.succeed(ElectronShell.ElectronShell, {
    openExternal: () => Effect.succeed(true),
    copyText: () => Effect.void,
  } as unknown as ElectronShell.ElectronShell["Service"]);

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    main: Effect.succeedSome(mainWindow),
    currentMainOrFirst: Effect.succeedSome(mainWindow),
    focusedMainOrFirst: Effect.succeedSome(mainWindow),
    reveal: (window: Electron.BrowserWindow) =>
      Effect.sync(() => {
        reveals.push(window);
      }),
  } as unknown as ElectronWindow.ElectronWindow["Service"]);

  const layerWebLinks = Layer.succeed(DesktopWebLinks.DesktopWebLinks, {
    receive: () => Effect.void,
    setRendererReady: () => Effect.void,
  } as unknown as DesktopWebLinks.DesktopWebLinks["Service"]);

  const layerActivation = Layer.succeed(DesktopAppActivation.DesktopAppActivation, {
    activateWorkspace: () => Effect.void,
  } as unknown as DesktopAppActivation.DesktopAppActivation["Service"]);

  const layerDesktopWindow = Layer.succeed(DesktopWindow.DesktopWindow, {
    activate: Effect.sync(() => {
      activations.push("activate");
      Deferred.doneUnsafe(activated, Effect.void);
    }),
  } as unknown as DesktopWindow.DesktopWindow["Service"]);

  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: `/tmp/houston-desktop-links-home-${process.pid}`,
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
        DesktopConfig.layerTest({ HOUSTON_HOME: `/tmp/houston-desktop-links-${process.pid}` }),
      ),
    ),
  );

  return {
    emit,
    reveals,
    activations,
    layer: DesktopAppLinks.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          DesktopState.layer,
          layerEnvironment,
          layerApp,
          layerShell,
          layerWindow,
          layerWebLinks,
          layerActivation,
          layerDesktopWindow,
        ),
      ),
    ),
  };
};

describe("second instance handling", () => {
  it("does nothing while the app quits for an update, so the relaunch is not fought", () => {
    assert.isFalse(DesktopAppLinks.shouldHandleSecondInstance(true));
  });

  it("focuses and opens the launch targets otherwise", () => {
    assert.isTrue(DesktopAppLinks.shouldHandleSecondInstance(false));
  });

  it.effect(
    "during boot activates the window policy instead of revealing the unpainted main",
    () => {
      const activated = Deferred.makeUnsafe<void>();
      const harness = makeHarness(activated);
      return Effect.gen(function* () {
        const links = yield* DesktopAppLinks.DesktopAppLinks;
        yield* links.configure;

        harness.emit("second-instance", {}, [], "/");
        yield* Deferred.await(activated);

        // The launch gate decides whether the splash or the main window is focused.
        assert.deepStrictEqual(harness.activations, ["activate"]);
        assert.lengthOf(harness.reveals, 0);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    },
  );

  it.effect("a provider-auth return during boot activates the window policy too", () => {
    const activated = Deferred.makeUnsafe<void>();
    const harness = makeHarness(activated);
    return Effect.gen(function* () {
      const links = yield* DesktopAppLinks.DesktopAppLinks;
      yield* links.configure;

      harness.emit("open-url", { preventDefault: () => undefined }, "houston://app/settings");
      yield* Deferred.await(activated);

      assert.deepStrictEqual(harness.activations, ["activate"]);
      assert.lengthOf(harness.reveals, 0);
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });
});
