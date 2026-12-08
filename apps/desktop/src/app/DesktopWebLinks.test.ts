import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as Electron from "electron";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

const makeHarness = () => {
  const revealed: Electron.BrowserWindow[] = [];
  const activations: string[] = [];
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const listeners = new Map<string, Array<() => void>>();
  const once = new Map<string, Array<() => void>>();
  const emit = (event: string) => {
    for (const listener of listeners.get(event) ?? []) listener();
    const pending = once.get(event) ?? [];
    once.delete(event);
    for (const listener of pending) listener();
  };
  const webContents = {
    sent,
    emit,
    send: (channel: string, payload: unknown) => {
      sent.push({ channel, payload });
    },
    isDestroyed: () => false,
    on: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    once: (event: string, listener: () => void) => {
      once.set(event, [...(once.get(event) ?? []), listener]);
    },
    removeListener: (event: string, listener: () => void) => {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((registered) => registered !== listener),
      );
    },
  };
  const window = { webContents, isDestroyed: () => false } as unknown as Electron.BrowserWindow;

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    currentMainOrFirst: Effect.succeedSome(window),
    reveal: (target: Electron.BrowserWindow) =>
      Effect.sync(() => {
        revealed.push(target);
      }),
  } as unknown as ElectronWindow.ElectronWindow["Service"]);

  const layerDesktopWindow = Layer.succeed(DesktopWindow.DesktopWindow, {
    activate: Effect.sync(() => {
      activations.push("activate");
    }),
  } as unknown as DesktopWindow.DesktopWindow["Service"]);

  return {
    webContents,
    revealed,
    activations,
    layer: DesktopWebLinks.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(layerWindow, layerDesktopWindow)),
    ),
  };
};

describe("web links", () => {
  it("accepts only web pages and web protocols", () => {
    assert.isTrue(DesktopWebLinks.isWebLink("https://example.com/page"));
    assert.isTrue(DesktopWebLinks.isWebLink("http://example.com"));
    assert.isFalse(DesktopWebLinks.isWebLink("file:///tmp/page.html"));
    assert.isFalse(DesktopWebLinks.isWebLink("not a url"));
  });

  it.effect(
    "a flushed link activates the window policy instead of revealing an unpainted main",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const links = yield* DesktopWebLinks.DesktopWebLinks;

        yield* links.receive("https://example.com/page");
        yield* links.setRendererReady(true);

        assert.deepStrictEqual(
          harness.webContents.sent.map((entry) => entry.channel),
          [WEB_LINK_OPEN_CHANNEL],
        );
        assert.deepStrictEqual(harness.activations, ["activate"]);
        assert.deepStrictEqual(harness.revealed, []);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    },
  );

  it.effect("a link waits for the renderer before it is flushed", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const links = yield* DesktopWebLinks.DesktopWebLinks;

      yield* links.receive("https://example.com/page");
      assert.lengthOf(harness.webContents.sent, 0);

      yield* links.setRendererReady(true);
      assert.deepStrictEqual(
        harness.webContents.sent.map((entry) => entry.payload),
        ["https://example.com/page"],
      );
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  });
});
