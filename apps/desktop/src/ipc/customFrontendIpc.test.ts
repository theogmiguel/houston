import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as DesktopCustomFrontend from "../houston/customFrontend/DesktopCustomFrontend.ts";
import * as DesktopIpc from "./DesktopIpc.ts";
import * as IpcChannels from "./channels.ts";
import { isCustomFrontend, restoreBundledFrontend } from "./methods/window.ts";

// The IPC methods through which the renderer may touch custom frontends, and nothing else.
const FRONTEND_CHANNELS = [
  "CHOOSE_CUSTOM_FRONTEND_CHANNEL",
  "IS_CUSTOM_FRONTEND_CHANNEL",
  "RESTORE_BUNDLED_FRONTEND_CHANNEL",
];
const FRONTEND_BRIDGE_METHODS = [
  "chooseCustomFrontend",
  "isCustomFrontend",
  "restoreBundledFrontend",
];

function fakeIpcMain() {
  const invokeHandlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
  const syncHandlers = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
  const ipcMain: DesktopIpc.DesktopIpcMain = {
    removeHandler: (channel) => invokeHandlers.delete(channel),
    handle: (channel, listener) => invokeHandlers.set(channel, listener),
    removeAllListeners: (channel) => syncHandlers.delete(channel),
    on: (channel, listener) => syncHandlers.set(channel, listener),
  };
  return {
    ipcMain,
    invoke: (channel: string, payload?: unknown): Promise<unknown> =>
      Promise.resolve(invokeHandlers.get(channel)!({ sender: { id: 1 } }, payload)),
    sendSync: (channel: string) => {
      const event: DesktopIpc.DesktopIpcSyncEvent = { returnValue: undefined };
      syncHandlers.get(channel)!(event);
      return event.returnValue;
    },
  };
}

describe("custom frontend IPC", () => {
  it.effect("lets the renderer read the state and restore, never choose a source", () => {
    const host = fakeIpcMain();
    let restores = 0;
    let chooses = 0;
    let active = false;
    const frontend = Layer.mock(DesktopCustomFrontend.DesktopCustomFrontend, {
      current: () => (active ? { assetDirectory: "/dist" } : undefined),
      restore: Effect.sync(() => void restores++),
      choose: () => Effect.sync(() => (chooses++, undefined)),
    });
    return Effect.gen(function* () {
      const ipc = DesktopIpc.make(host.ipcMain);
      yield* ipc.handleSync(isCustomFrontend);
      yield* ipc.handle(restoreBundledFrontend);

      assert.strictEqual(host.sendSync(IpcChannels.IS_CUSTOM_FRONTEND_CHANNEL), false);
      active = true;
      assert.strictEqual(host.sendSync(IpcChannels.IS_CUSTOM_FRONTEND_CHANNEL), true);

      // A source smuggled into the payload is ignored: the only effect is a restore.
      for (const payload of [
        undefined,
        { directory: "/tmp/evil" },
        { server: "http://192.168.1.2:5733" },
        "/tmp/evil",
      ]) {
        yield* Effect.promise(() =>
          host.invoke(IpcChannels.RESTORE_BUNDLED_FRONTEND_CHANNEL, payload),
        );
      }
      assert.strictEqual(restores, 4);
      assert.strictEqual(chooses, 0);
    }).pipe(Effect.provide(frontend), Effect.scoped);
  });

  it.effect(
    "exposes exactly three custom frontend channels and no bridge method that picks a source",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const read = (file: string) => fs.readFileString(new URL(file, import.meta.url).pathname);
        const channels = yield* read("./channels.ts");
        const names = [...channels.matchAll(/export const (\w*FRONTEND\w*_CHANNEL)\b/g)].map(
          (match) => match[1],
        );
        assert.deepEqual(names.toSorted(), FRONTEND_CHANNELS);

        const preload = yield* read("../preload.ts");
        const bridgeMethods = [...preload.matchAll(/^\s{2}(\w*[Ff]rontend\w*):/gm)].map(
          (match) => match[1],
        );
        assert.deepEqual(bridgeMethods.toSorted(), FRONTEND_BRIDGE_METHODS);

        // The picker opens from the native side: neither method that acts takes an argument.
        const methods = yield* read("./methods/window.ts");
        for (const name of ["isCustomFrontend", "restoreBundledFrontend", "chooseCustomFrontend"]) {
          const declaration = methods
            .slice(methods.indexOf(`export const ${name} =`))
            .split("\n});")[0]!;
          if (name !== "isCustomFrontend") {
            assert.include(declaration, "payload: Schema.Void", name);
          }
          assert.match(declaration, /function\* \(\) \{/, `${name} handler takes no input`);
        }
        const argumentless = [...preload.matchAll(/^\s{2}(\w*[Ff]rontend\w*): \(\) =>/gm)].map(
          (match) => match[1],
        );
        assert.deepEqual(argumentless.toSorted(), FRONTEND_BRIDGE_METHODS);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
