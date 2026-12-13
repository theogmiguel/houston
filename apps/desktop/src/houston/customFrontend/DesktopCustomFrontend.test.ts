// @effect-diagnostics nodeBuiltinImport:off -- The test plays the development server's signing side with Node's own crypto.
import * as NodeCrypto from "node:crypto";

import {
  DESKTOP_FRONTEND_HEADER,
  DESKTOP_FRONTEND_KEY,
  DESKTOP_FRONTEND_KEY_TYPE,
  DESKTOP_FRONTEND_PROOF,
  frontendProof,
} from "@houston-app/shared/devProxy";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

const { netFetchMock } = vi.hoisted(() => ({ netFetchMock: vi.fn() }));
vi.mock("electron", () => ({ net: { fetch: netFetchMock } }));

import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopCustomFrontend from "./DesktopCustomFrontend.ts";

const unused = Effect.die("unused");

/** A development server that signs its handshake and then holds the connection open. */
function answerAsServer() {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync(DESKTOP_FRONTEND_KEY_TYPE);
  const encodedKey = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const signals: AbortSignal[] = [];
  netFetchMock.mockReset();
  netFetchMock.mockImplementation((_url: string, init: RequestInit) => {
    signals.push(init.signal as AbortSignal);
    const challenge = new Headers(init.headers).get(DESKTOP_FRONTEND_HEADER)!;
    const proof = NodeCrypto.sign(null, frontendProof(challenge, "instance-1"), privateKey);
    return Promise.resolve(
      new Response(new ReadableStream({ start: () => {} }), {
        headers: {
          [DESKTOP_FRONTEND_HEADER]: "instance-1",
          [DESKTOP_FRONTEND_KEY]: encodedKey,
          [DESKTOP_FRONTEND_PROOF]: proof.toString("base64url"),
        },
      }),
    );
  });
  return { signals };
}

const quietLayer = (settings: Layer.Layer<DesktopAppSettings.DesktopAppSettings>) =>
  DesktopCustomFrontend.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        settings,
        Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.succeedNone,
        } as unknown as DesktopClientSettings.DesktopClientSettings["Service"]),
        Layer.succeed(ElectronDialog.ElectronDialog, {
          pickFolder: () => unused,
          pickFiles: () => unused,
          showMessageBox: () => unused,
          showErrorBox: () => unused,
        }),
        Layer.succeed(DesktopWindow.DesktopWindow, {
          runMainContentsCommand: () => Effect.void,
        } as unknown as DesktopWindow.DesktopWindow["Service"]),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );

describe("DesktopCustomFrontend", () => {
  it.effect("reloads only when index.html changes, not on other files' change events", () =>
    Effect.gen(function* () {
      const realFs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* realFs.makeTempDirectoryScoped({ prefix: "houston-custom-frontend-" });
      const dist = path.join(root, "dist");
      yield* realFs.makeDirectory(path.join(dist, "assets"), { recursive: true });
      yield* realFs.writeFileString(path.join(dist, "index.html"), "<script src=/assets/a.js>");
      yield* realFs.writeFileString(path.join(dist, "assets", "chunk.js"), "export {}");

      // Windows reports an NTFS last-access update after a read as a change event.
      const events = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const reloads = yield* Ref.make(0);
      const indexChecks = yield* Queue.unbounded<void>();
      const layer = DesktopCustomFrontend.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(FileSystem.FileSystem, {
              ...realFs,
              stat: (file) =>
                realFs.stat(file).pipe(Effect.tap(() => Queue.offer(indexChecks, undefined))),
              watch: (_watched, options) =>
                options?.recursive ? Stream.fromQueue(events) : Stream.never,
            }),
            DesktopAppSettings.layerTest(),
            Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
              get: Effect.succeedNone,
            } as unknown as DesktopClientSettings.DesktopClientSettings["Service"]),
            Layer.succeed(ElectronDialog.ElectronDialog, {
              pickFolder: () => unused,
              pickFiles: () => unused,
              showMessageBox: () => unused,
              showErrorBox: () => unused,
            }),
            Layer.succeed(DesktopWindow.DesktopWindow, {
              runMainContentsCommand: () => Ref.update(reloads, (n) => n + 1),
            } as unknown as DesktopWindow.DesktopWindow["Service"]),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
        const error = yield* frontend.choose({ directory: dist }, () => Effect.succeed(true));
        assert.strictEqual(error, undefined);
        assert.strictEqual(yield* Ref.get(reloads), 1);

        yield* Queue.clear(indexChecks);
        yield* Queue.offer(events, { _tag: "Update", path: path.join(dist, "assets", "chunk.js") });
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
        yield* TestClock.adjust("1 second");
        yield* Queue.take(indexChecks);
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;

        assert.strictEqual(yield* Ref.get(reloads), 1);

        yield* realFs.writeFileString(
          path.join(dist, "index.html"),
          "<script src=/assets/rebuilt.js>",
        );
        yield* Queue.clear(indexChecks);
        yield* Queue.offer(events, { _tag: "Update", path: path.join(dist, "index.html") });
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
        yield* TestClock.adjust("1 second");
        yield* Queue.take(indexChecks);
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;

        assert.strictEqual(yield* Ref.get(reloads), 2);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("quotes the value it could not use, so a path with spaces reads unambiguously", () =>
    Effect.gen(function* () {
      const realFs = yield* FileSystem.FileSystem;
      const layer = DesktopCustomFrontend.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(FileSystem.FileSystem, realFs),
            DesktopAppSettings.layerTest(),
            Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
              get: Effect.succeedNone,
            } as unknown as DesktopClientSettings.DesktopClientSettings["Service"]),
            Layer.succeed(ElectronDialog.ElectronDialog, {
              pickFolder: () => unused,
              pickFiles: () => unused,
              showMessageBox: () => unused,
              showErrorBox: () => unused,
            }),
            Layer.succeed(DesktopWindow.DesktopWindow, {
              runMainContentsCommand: () => Effect.void,
            } as unknown as DesktopWindow.DesktopWindow["Service"]),
          ),
        ),
        Layer.provide(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
        const error = yield* frontend.choose({ directory: "/no such/build folder" }, () =>
          Effect.succeed(true),
        );
        assert.include(error, '"/no such/build folder"');
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "tells listeners when start brings back the saved frontend, so the View menu matches",
    () =>
      Effect.gen(function* () {
        const realFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* realFs.makeTempDirectoryScoped({ prefix: "houston-custom-frontend-" });
        const dist = yield* realFs
          .realPath(root)
          .pipe(Effect.map((real) => path.join(real, "dist")));
        yield* realFs.makeDirectory(dist);
        yield* realFs.writeFileString(path.join(dist, "index.html"), "<p>saved</p>");
        const layer = quietLayer(
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            customFrontend: { directory: dist },
          }),
        );
        yield* Effect.gen(function* () {
          const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
          let changes = 0;
          yield* frontend.onChange(() => changes++);
          yield* frontend.start;
          assert.isDefined(frontend.current());
          assert.strictEqual(changes, 1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "releases the development server's connection when the bundled frontend is restored",
    () =>
      Effect.gen(function* () {
        const server = answerAsServer();
        yield* Effect.gen(function* () {
          const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
          const error = yield* frontend.choose({ server: "http://127.0.0.1:5801" }, () =>
            Effect.succeed(true),
          );
          assert.strictEqual(error, undefined);
          assert.isFalse(server.signals[0]!.aborted, "the active source keeps its connection");
          yield* frontend.restore;
          assert.isTrue(server.signals[0]!.aborted, "restore releases the connection");
        }).pipe(Effect.provide(quietLayer(DesktopAppSettings.layerTest())), Effect.scoped);
      }),
  );

  it.effect("tells the user a restore that could not be saved comes back at next launch", () =>
    Effect.gen(function* () {
      const realFs = yield* FileSystem.FileSystem;
      const dialogs = yield* Ref.make<ReadonlyArray<Electron.MessageBoxOptions>>([]);
      const settingsPath = "/readonly/desktop-settings.json";
      const layer = DesktopCustomFrontend.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(FileSystem.FileSystem, realFs),
            Layer.mock(DesktopAppSettings.DesktopAppSettings, {
              setCustomFrontend: () =>
                Effect.fail(
                  new DesktopAppSettings.DesktopSettingsWriteError({
                    operation: "replace-settings-file",
                    path: settingsPath,
                    cause: "EACCES",
                  }),
                ),
            }),
            Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
              get: Effect.succeedNone,
            } as unknown as DesktopClientSettings.DesktopClientSettings["Service"]),
            Layer.succeed(ElectronDialog.ElectronDialog, {
              pickFolder: () => unused,
              pickFiles: () => unused,
              showMessageBox: (options) =>
                Ref.update(dialogs, (all) => [...all, options]).pipe(
                  Effect.as({ response: 0, checkboxChecked: false }),
                ),
              showErrorBox: () => unused,
            }),
            Layer.succeed(DesktopWindow.DesktopWindow, {
              runMainContentsCommand: () => Effect.void,
            } as unknown as DesktopWindow.DesktopWindow["Service"]),
          ),
        ),
        Layer.provide(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
        yield* frontend.restore;
        const [shown] = yield* Ref.get(dialogs);
        assert.strictEqual(
          shown?.message,
          "Restored for now. The change could not be saved, so the custom frontend returns at next launch.",
        );
        assert.include(shown?.detail, settingsPath);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
