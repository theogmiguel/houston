import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import { vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as TrayHost from "./TrayHost.ts";

vi.mock("electron", () => ({
  screen: { getPrimaryDisplay: () => ({ scaleFactor: 1 }) },
}));

const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
  platform: "linux",
  stateDir: "/missing/state",
  path: { join: (...parts: string[]) => parts.join("/") },
} as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

describe("TrayHost probe", () => {
  it.effect("logs the module that failed to load and refuses the tray", () => {
    const logged: Array<Record<string, unknown>> = [];
    const layerLogger = Logger.layer([
      Logger.make(({ fiber }) => {
        logged.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
      }),
    ]);
    return Effect.gen(function* () {
      const tray = yield* TrayHost.makeWith(() =>
        Promise.reject(new Error("Cannot find module './dbus-next-abc123.cjs'")),
      );
      yield* tray.initialize;

      const state = yield* tray.state;
      assert.isFalse(state.available);
      assert.strictEqual(state.reason, "No tray on this desktop: the session bus probe failed");
      assert.deepStrictEqual(logged, [
        {
          component: "desktop-tray",
          module: "dbus-next",
          cause: "Error: Cannot find module './dbus-next-abc123.cjs'",
        },
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(layerEnvironment, FileSystem.layerNoop({}), layerLogger)),
    );
  });
});
