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
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { validateSettingsScopeSearch } from "./settingsScope";

async function mountSourceControl() {
  const route = createRootRoute({
    validateSearch: validateSettingsScopeSearch,
    component: () => (
      <SettingsScopeProvider search={route.useSearch()} onChange={() => {}}>
        <ProjectDefaultsSettings category="source-control" />
      </SettingsScopeProvider>
    ),
  });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/settings/source-control"] }),
  });
  await router.load();
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
    { router: false },
  );
}

function savedLanguage(language: string): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, language });
  return {
    [Symbol.dispose]: () => {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      localStorage.removeItem("houston:client-settings:v1");
    },
  };
}

const captureDir = import.meta.env.VITE_HOUSTON_CAPTURE_DIR;

describe("the automatic pull setting", () => {
  it("shows the switch and the pre-first-turn pull in its description", async () => {
    using _settings = savedLanguage("en");
    await page.viewport(1280, 900);
    await using screen = await mountSourceControl();
    expect(screen.container.textContent).toContain("Automatically pull");
    expect(screen.container.textContent).toContain(
      "A new thread in the project checkout updates before its first turn.",
    );
    expect(
      screen.container.querySelector(
        'input[aria-label="Default automatic pull"], [role="switch"][aria-label="Default automatic pull"], button[aria-label="Default automatic pull"]',
      ),
    ).not.toBeNull();
  });

  it("translates the row in Brazilian Portuguese", async () => {
    using _settings = savedLanguage("pt-BR");
    await page.viewport(1280, 900);
    await using screen = await mountSourceControl();
    expect(screen.container.textContent).toContain("Fazer pull automaticamente");
    expect(screen.container.textContent).toContain(
      "Uma nova thread no checkout do projeto é atualizada antes do primeiro turno.",
    );
  });
});

describe.skipIf(!captureDir)("automatic pull setting captures", () => {
  it("captures the Source control row at the settings window size", async () => {
    using _settings = savedLanguage("en");
    await page.viewport(1280, 900);
    await using _screen = await mountSourceControl();
    await page.screenshot({ path: `${captureDir}/settings/automatic-pull-row.png` });
  });
});
