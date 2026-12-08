import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import { vi } from "vite-plus/test";

import * as ElectronTheme from "./ElectronTheme.ts";

vi.mock("electron", () => ({ nativeTheme: { themeSource: "system" } }));

describe("ElectronTheme system color scheme", () => {
  it.effect("logs a D-Bus client that fails to load, with the module name", () => {
    const logged: Array<Record<string, unknown>> = [];
    const layerLogger = Logger.layer([
      Logger.make(({ fiber }) => {
        logged.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
      }),
    ]);
    return Effect.gen(function* () {
      yield* ElectronTheme.makeWith((_onChange, onLoadError) => {
        onLoadError(new Error("Cannot find module './dbus-next-abc123.cjs'"));
        return { stop: () => undefined };
      });
      yield* Effect.yieldNow;

      assert.deepStrictEqual(logged, [
        {
          component: "desktop-theme",
          module: "dbus-next",
          cause: "Error: Cannot find module './dbus-next-abc123.cjs'",
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerLogger));
  });
});
