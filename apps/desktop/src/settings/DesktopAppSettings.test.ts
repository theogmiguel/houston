import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopAppSettings from "./DesktopAppSettings.ts";

const APP_VERSION = "1.2.3";

const layerSettings = (settingsPath: string) =>
  DesktopAppSettings.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          desktopSettingsPath: settingsPath,
          appVersion: APP_VERSION,
          defaultDesktopSettings: DesktopAppSettings.resolveDefaultDesktopSettings(APP_VERSION),
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size)),
        ),
        NodeServices.layer,
      ),
    ),
  );

const settingsFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "houston-desktop-settings-" });
  return path.join(directory, "desktop-settings.json");
});

describe("DesktopAppSettings custom frontend", () => {
  it.effect("round-trips a directory and a server selection through the settings file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* settingsFile;
      for (const selection of [
        { directory: "/work/houston/apps/web/dist" },
        { server: "http://192.168.1.2:5733", publicKey: "key" },
      ]) {
        yield* Effect.gen(function* () {
          const settings = yield* DesktopAppSettings.DesktopAppSettings;
          yield* settings.setCustomFrontend(selection);
        }).pipe(Effect.provide(layerSettings(file)));
        assert.deepEqual(JSON.parse(yield* fs.readFileString(file)).customFrontend, selection);

        const reloaded = yield* Effect.gen(function* () {
          const settings = yield* DesktopAppSettings.DesktopAppSettings;
          return (yield* settings.load).customFrontend;
        }).pipe(Effect.provide(layerSettings(file)));
        assert.deepEqual(reloaded, selection);
      }

      yield* Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* settings.setCustomFrontend(null);
      }).pipe(Effect.provide(layerSettings(file)));
      assert.notProperty(JSON.parse(yield* fs.readFileString(file)), "customFrontend");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads a corrupt selection as none and keeps the other saved settings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* settingsFile;
      for (const corrupt of [
        { server: "http://192.168.1.2:5733" },
        { directory: "" },
        "dist",
        42,
        null,
      ]) {
        yield* fs.writeFileString(
          file,
          JSON.stringify({ customFrontend: corrupt, tailscaleServePort: 8443 }),
        );
        const loaded = yield* Effect.gen(function* () {
          const settings = yield* DesktopAppSettings.DesktopAppSettings;
          return yield* settings.load;
        }).pipe(Effect.provide(layerSettings(file)));
        assert.isNull(loaded.customFrontend, JSON.stringify(corrupt));
        assert.strictEqual(loaded.tailscaleServePort, 8443, JSON.stringify(corrupt));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
