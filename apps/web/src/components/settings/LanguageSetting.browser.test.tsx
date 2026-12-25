import { RegistryContext } from "@effect/atom-react";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { WindowSection } from "./tabs/app/WindowSection";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { validateSettingsScopeSearch } from "./settingsScope";

async function mountWindow() {
  const route = createRootRoute({
    validateSearch: validateSettingsScopeSearch,
    component: () => (
      <SettingsScopeProvider search={route.useSearch()} onChange={() => {}}>
        <WindowSection />
      </SettingsScopeProvider>
    ),
  });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/settings/app"] }),
  });
  await router.load();
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
    { router: false },
  );
}

/**
 * Starts a test from saved settings and restores the defaults when the test ends. Choosing a
 * language also writes it to storage, which later test files in the same browser would hydrate.
 */
function savedSettings(language: string): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, language });
  return {
    [Symbol.dispose]: () => {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      localStorage.removeItem("houston:client-settings:v1");
    },
  };
}

describe("Language setting", () => {
  it("shows English with the current value by default", async () => {
    using _settings = savedSettings("en");
    await page.viewport(1440, 900);
    await using _screen = await mountWindow();

    await expect
      .element(page.getByRole("combobox", { name: "Language" }))
      .toHaveTextContent("English");
  });

  it("re-renders translated labels as soon as Português (Brasil) is chosen", async () => {
    using _settings = savedSettings("en");
    await page.viewport(1440, 900);
    await using screen = await mountWindow();
    await expect.element(screen.getByText("Time format", { exact: true })).toBeVisible();

    await page.getByRole("combobox", { name: "Language" }).click();
    await page.getByRole("option", { name: "Português (Brasil)" }).click();

    await expect.element(screen.getByText("Formato de hora", { exact: true })).toBeVisible();
    expect(screen.getByText("Time format", { exact: true }).query()).toBeNull();
    expect(getClientSettings().language).toBe("pt-BR");
    await expect
      .element(page.getByRole("combobox", { name: "Idioma" }))
      .toHaveTextContent("Português (Brasil)");
  });

  it("renders English text for a saved language it has no catalogue for", async () => {
    using _settings = savedSettings("klingon");
    await page.viewport(1440, 900);
    await using screen = await mountWindow();

    await expect.element(screen.getByText("Time format", { exact: true })).toBeVisible();
  });
});
