import { RegistryContext } from "@effect/atom-react";
import type { ComponentType } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { WindowSection } from "./tabs/app/WindowSection";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { validateSettingsScopeSearch } from "./settingsScope";

function installBridge(bridge: unknown) {
  const target: { hostBridge?: unknown } = window;
  const original = target.hostBridge;
  target.hostBridge = bridge;
  return {
    [Symbol.dispose]() {
      if (original === undefined) delete target.hostBridge;
      else target.hostBridge = original;
    },
  };
}

const buttonNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === name,
  );

async function mountAppearance(Panel: ComponentType = AppearanceSettingsPanel) {
  const route = createRootRoute({
    validateSearch: validateSettingsScopeSearch,
    component: () => (
      <SettingsScopeProvider search={route.useSearch()} onChange={() => {}}>
        <Panel />
      </SettingsScopeProvider>
    ),
  });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/settings/appearance"] }),
  });
  await router.load();
  // The route above validates the settings scope search params, which the default router lacks.
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
    { router: false },
  );
}

describe("AppearanceSettingsPanel", () => {
  it("starts every section label at the same left edge", async () => {
    await page.viewport(1440, 900);
    await using screen = await mountAppearance();

    const heading = (name: string) => {
      const match = [...screen.container.querySelectorAll<HTMLElement>("h2, h3")].find(
        (candidate) => candidate.textContent?.trim() === name,
      );
      if (!match) throw new Error(`Missing section label ${JSON.stringify(name)}`);
      return match;
    };

    // The text's own edge, so padding on a label counts.
    const textLeft = (element: HTMLElement) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    };
    const labels = ["Interface", "Typography", "Chat"];
    const edges = labels.map((name) => textLeft(heading(name)));
    expect(edges, `left edges of ${labels.join(", ")}`).toEqual(edges.map(() => edges[0]));
  });

  it("sets the slider values in the interface face with tabular figures", async () => {
    await page.viewport(1440, 900);
    await using screen = await mountAppearance();

    const sliders = [...screen.container.querySelectorAll<HTMLInputElement>("input[type=range]")];
    expect(sliders.length).toBeGreaterThanOrEqual(2);
    const sans = getComputedStyle(document.body).fontFamily;
    for (const slider of sliders) {
      const value = slider.previousElementSibling as HTMLElement;
      expect(value.textContent, "the value sits before its slider").toMatch(/\d/);
      const style = getComputedStyle(value);
      expect(style.fontFamily).toBe(sans);
      expect(style.fontVariantNumeric).toContain("tabular-nums");
    }
  });

  describe("custom frontend row", () => {
    it("offers Choose… alone on the bundled frontend", async () => {
      await page.viewport(1440, 900);
      const chooseCustomFrontend = vi.fn(() => Promise.resolve());
      using _bridge = installBridge({
        isCustomFrontend: () => false,
        chooseCustomFrontend,
        restoreBundledFrontend: () => Promise.resolve(),
      });
      await using screen = await mountAppearance(WindowSection);

      await expect.element(page.getByText("Custom frontend")).toBeInTheDocument();
      expect(buttonNamed(screen.container, "Use bundled")).toBeUndefined();
      buttonNamed(screen.container, "Choose…")!.click();
      await vi.waitFor(() => expect(chooseCustomFrontend).toHaveBeenCalledTimes(1));
    });

    it("adds Use bundled while a custom frontend runs", async () => {
      await page.viewport(1440, 900);
      const restoreBundledFrontend = vi.fn(() => Promise.resolve());
      using _bridge = installBridge({
        isCustomFrontend: () => true,
        chooseCustomFrontend: () => Promise.resolve(),
        restoreBundledFrontend,
      });
      await using screen = await mountAppearance(WindowSection);

      await expect.element(page.getByText("Custom frontend")).toBeInTheDocument();
      expect(buttonNamed(screen.container, "Choose…")).toBeDefined();
      buttonNamed(screen.container, "Use bundled")!.click();
      await vi.waitFor(() => expect(restoreBundledFrontend).toHaveBeenCalledTimes(1));
    });

    it("hides the row when the host has no picker", async () => {
      await page.viewport(1440, 900);
      using _bridge = installBridge({ isCustomFrontend: () => false });
      await using screen = await mountAppearance(WindowSection);

      // The language row proves the section rendered before the row's absence means anything.
      await expect.element(page.getByText("Time format").first()).toBeInTheDocument();
      expect(screen.container.textContent).not.toContain("Custom frontend");
      expect(buttonNamed(screen.container, "Choose…")).toBeUndefined();
    });
  });
});
