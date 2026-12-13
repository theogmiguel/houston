import { assert, describe, it } from "@effect/vitest";
import type { ClientSettings } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopCustomFrontend from "../houston/customFrontend/DesktopCustomFrontend.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopApplicationMenu from "./DesktopApplicationMenu.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

type Template = readonly {
  readonly label?: string;
  readonly enabled?: boolean;
  readonly submenu?: unknown;
}[];

// File, Edit, View: the third top-level menu off macOS.
const viewLabels = (template: Template) =>
  (template[2]!.submenu as Template).flatMap((item) =>
    item.label === undefined ? [] : [{ label: item.label, enabled: item.enabled }],
  );

const build = (input: {
  readonly saved: DesktopAppSettings.CustomFrontend | null;
  readonly active: boolean;
  readonly isDevelopment?: boolean;
  readonly language?: string;
}) => {
  const templates: Template[] = [];
  const listeners = new Set<() => void>();
  const frontend = Layer.mock(DesktopCustomFrontend.DesktopCustomFrontend, {
    current: () => (input.active ? { assetDirectory: "/dist" } : undefined),
    onChange: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => listeners.add(listener)),
        () => Effect.sync(() => listeners.delete(listener)),
      ).pipe(Effect.asVoid),
  });
  const layer = DesktopApplicationMenu.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        frontend,
        DesktopAppSettings.layerTest({
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          customFrontend: input.saved,
        }),
        Layer.mock(ElectronMenu.ElectronMenu, {
          setApplicationMenu: (template) =>
            Effect.sync(() => void templates.push(template as Template)),
        }),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "linux",
          displayName: "Houston",
          isDevelopment: input.isDevelopment ?? false,
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
        DesktopClientSettings.layerTest(
          Option.some({ language: input.language } as ClientSettings),
        ),
        Layer.mock(DesktopUpdates.DesktopUpdates, {}),
        Layer.mock(DesktopWindow.DesktopWindow, {}),
        Layer.mock(ElectronDialog.ElectronDialog, {}),
        Layer.mock(ElectronShell.ElectronShell, {}),
        Layer.mock(ElectronWindow.ElectronWindow, {}),
      ),
    ),
  );
  return { templates, listeners, layer };
};

describe("DesktopApplicationMenu custom frontend", () => {
  it.effect("offers only the picker while no frontend is saved", () => {
    const { templates, layer } = build({ saved: null, active: false });
    return Effect.gen(function* () {
      yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).configure;
      const labels = viewLabels(templates[0]!).map((item) => item.label);
      assert.include(labels, "Use Custom Frontend…");
      assert.notInclude(labels, "Restore Bundled Frontend");
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "shows the saved source and a restore item, with the bundled label in production",
    () => {
      const { templates, layer } = build({
        saved: { directory: "/work/Q&A/dist" },
        active: true,
      });
      return Effect.gen(function* () {
        yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).configure;
        const labels = viewLabels(templates[0]!);
        assert.deepInclude(labels, { label: "/work/Q&&A/dist", enabled: false });
        assert.include(
          labels.map((item) => item.label),
          "Restore Bundled Frontend",
        );
        assert.notInclude(
          labels.map((item) => item.label),
          "Saved frontend unavailable",
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "marks a saved source that is not active and restores the default in development",
    () => {
      const { templates, layer } = build({
        saved: { server: "http://127.0.0.1:5733", publicKey: "key" },
        active: false,
        isDevelopment: true,
      });
      return Effect.gen(function* () {
        yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).configure;
        const labels = viewLabels(templates[0]!).map((item) => item.label);
        assert.include(labels, "http://127.0.0.1:5733");
        assert.include(labels, "Saved frontend unavailable");
        assert.include(labels, "Restore Default Frontend");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("translates the items to the saved language", () => {
    const { templates, layer } = build({ saved: null, active: false, language: "pt-BR" });
    return Effect.gen(function* () {
      yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).configure;
      const labels = viewLabels(templates[0]!).map((item) => item.label);
      assert.notInclude(labels, "Use Custom Frontend…");
      assert.include(labels, "Usar frontend personalizado…");
    }).pipe(Effect.provide(layer));
  });

  it.effect("rebuilds the menu whenever the frontend changes", () => {
    const { templates, listeners, layer } = build({ saved: null, active: false });
    return Effect.gen(function* () {
      yield* DesktopApplicationMenu.DesktopApplicationMenu;
      assert.strictEqual(listeners.size, 1);
      for (const listener of listeners) listener();
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      assert.strictEqual(templates.length, 1);
    }).pipe(Effect.provide(layer));
  });
});
