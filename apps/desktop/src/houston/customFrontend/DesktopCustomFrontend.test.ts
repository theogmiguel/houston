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

vi.mock("electron", () => ({ net: { fetch: vi.fn() } }));

import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopCustomFrontend from "./DesktopCustomFrontend.ts";

const unused = Effect.die("unused");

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
});
