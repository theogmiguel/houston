// The theme gallery and the docked "edit on screen" panel in the real app shell. With
// HOUSTON_CAPTURE_DIR set the last tests also photograph them.
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { refreshTheme, setAppearanceMode, setTheme } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import type { OpenVsxThemeExtension } from "../../openVsxThemes";
import {
  getCustomThemes,
  installCustomTheme,
  invalidateCustomThemes,
  parseThemeFile,
  THEME_FILE_VERSION,
  THEME_HALVES_STORAGE_KEY,
} from "../../themePalette";
import {
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";
import { useThemeDockStore } from "./themeDockStore";

const searchOpenVsxThemes = vi.hoisted(() => vi.fn());
const importOpenVsxThemeExtension = vi.hoisted(() => vi.fn());
vi.mock("../../openVsxThemes", () => ({ searchOpenVsxThemes, importOpenVsxThemeExtension }));

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const WIDE = { width: 1400, height: 900 } as const;
const NARROW = { width: 820, height: 900 } as const;
const PHONE = { width: 390, height: 844 } as const;

async function open(path: string, size: { width: number; height: number } = WIDE) {
  await page.viewport(size.width, size.height);
  const environment = installFakeEnvironment([threadWithHistory("thread-one", 1)], {
    projectTitle: "houston",
  });
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${size.height}px; width: ${size.width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect
    .element(page.getByRole("heading", { name: "Settings", level: 1 }), { timeout: 8_000 })
    .toBeInTheDocument();
  await document.fonts.ready;
  return {
    router,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
      resetThemeState();
    },
  };
}

const nord = (name = "Nord") =>
  parseThemeFile({
    version: THEME_FILE_VERSION,
    name,
    appearance: "dark",
    colors: { canvas: "#2e3440", sidebar: "#272c36", accent: "#88c0d0", text: "#eceff4" },
  });

const extension: OpenVsxThemeExtension = {
  id: "acme.nightfall",
  collectionId: "acme.nightfall",
  name: "Nightfall",
  publisher: "acme",
  description: "A dark theme",
  downloadCount: 128_000,
  iconUrl: null,
  sourceUrl: null,
  manifestUrl: "https://example.test/manifest",
  sha256Url: "https://example.test/sha256",
  vsixUrl: "https://example.test/vsix",
  version: "1.0.0",
  license: "MIT",
};

const halves = () => JSON.parse(localStorage.getItem(THEME_HALVES_STORAGE_KEY) ?? "{}");
const radio = (group: "Light theme" | "Dark theme", name: string) =>
  page
    .getByRole("radiogroup", { name: group })
    .getByRole("radio", { name: new RegExp(`^${name}`) });
const dock = () => document.querySelector<HTMLElement>("[data-theme-dock]");

function resetThemeState() {
  searchOpenVsxThemes.mockReset().mockResolvedValue([]);
  importOpenVsxThemeExtension.mockReset();
  localStorage.clear();
  invalidateCustomThemes();
  useThemeDockStore.getState().closeDock();
  setTheme("system");
  setAppearanceMode("dark");
  refreshTheme();
}
resetThemeState();

describe("the theme gallery", () => {
  it("applies a theme to one appearance and keeps the other", async () => {
    await using _app = await open("/settings/theme");
    await expect.element(radio("Light theme", "Ocean")).toBeVisible();
    await radio("Light theme", "Ocean").click();
    await expect.element(radio("Light theme", "Ocean")).toHaveAttribute("aria-checked", "true");
    await radio("Dark theme", "Grove").click();
    expect(halves()).toEqual({ light: "ocean", dark: "grove" });
    await radio("Dark theme", "Houston").click();
    await expect.element(radio("Dark theme", "Houston")).toHaveAttribute("aria-checked", "true");
    await expect.element(radio("Light theme", "Ocean")).toHaveAttribute("aria-checked", "true");
  });

  it("moves and chooses with the arrow keys and reaches the tile menu", async () => {
    await using _app = await open("/settings/theme");
    const first = radio("Dark theme", "Houston").element() as HTMLElement;
    first.focus();
    await userEvent.keyboard("{ArrowRight}");
    const next = document.activeElement as HTMLElement;
    expect(next).not.toBe(first);
    await expect.poll(() => next.getAttribute("aria-checked")).toBe("true");
    await userEvent.keyboard("{Tab}{Enter}");
    await expect.element(page.getByRole("menuitem", { name: "Duplicate and edit" })).toBeVisible();
  });

  it("filters by name and says when nothing matches", async () => {
    installCustomTheme(nord());
    await using _app = await open("/settings/theme");
    await page.getByRole("searchbox", { name: "Search themes" }).fill("nor");
    await expect.element(radio("Dark theme", "Nord")).toBeVisible();
    await expect.poll(() => document.querySelectorAll('[role="radio"]').length).toBe(1);
    await page.getByRole("searchbox", { name: "Search themes" }).fill("zzz");
    await expect.element(page.getByText("No themes of yours match “zzz”.")).toBeVisible();
    await expect.element(page.getByText("No community themes found")).toBeVisible();
  });

  it("asks the community only after a search, and recovers from a failure", async () => {
    searchOpenVsxThemes.mockRejectedValueOnce(new Error("You appear to be offline."));
    await using _app = await open("/settings/theme");
    await expect.element(radio("Dark theme", "Houston")).toBeVisible();
    expect(searchOpenVsxThemes).not.toHaveBeenCalled();
    await page.getByRole("searchbox", { name: "Search themes" }).fill("night");
    await expect.element(page.getByText("You appear to be offline.")).toBeVisible();
    searchOpenVsxThemes.mockResolvedValue([extension]);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByText("Nightfall")).toBeVisible();
  });

  it("installs a community theme and applies it in one click", async () => {
    searchOpenVsxThemes.mockResolvedValue([extension]);
    importOpenVsxThemeExtension.mockResolvedValue([
      { ...nord("Nightfall"), collection: { id: "acme.nightfall", label: "Nightfall" } },
    ]);
    await using _app = await open("/settings/theme");
    await page.getByRole("searchbox", { name: "Search themes" }).fill("night");
    await page.getByRole("button", { name: "Add Nightfall" }).click();
    await expect.poll(() => halves().dark).toBe("nightfall");
  });

  it("deletes the theme in use after saying what takes its place", async () => {
    installCustomTheme(nord());
    await using _app = await open("/settings/theme");
    await radio("Dark theme", "Nord").click();
    await page.getByRole("button", { name: "More for Nord, dark" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect.element(page.getByText(/Houston takes its place for dark/)).toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => getCustomThemes()).toEqual([]);
    await expect.element(radio("Dark theme", "Houston")).toHaveAttribute("aria-checked", "true");
  });

  it("says so when storage refuses the choice", async () => {
    await using _app = await open("/settings/theme");
    await expect.element(radio("Dark theme", "Grove")).toBeVisible();
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      await radio("Dark theme", "Grove").click();
      await expect.element(page.getByText("Couldn’t save theme selection")).toBeVisible();
    } finally {
      refuse.mockRestore();
    }
  });
});

describe("editing the theme on screen", () => {
  async function openDock() {
    const app = await open("/settings/app?section=look");
    await page.getByRole("button", { name: "Edit on screen" }).click();
    await expect.poll(dock).not.toBeNull();
    return app;
  }
  const paintedCanvas = () => document.documentElement.style.getPropertyValue("--app-theme-canvas");

  it("previews without saving and restores both halves and the scheme on Escape", async () => {
    await using app = await openDock();
    expect(app.router.state.location.pathname).not.toContain("/settings");
    const before = { ...localStorage };
    const canvas = paintedCanvas();
    await radio("Dark theme", "Ocean").click();
    await expect.poll(paintedCanvas).not.toBe(canvas);
    await page.getByRole("button", { name: "Light", exact: true }).click();
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    await radio("Light theme", "Grove").click();
    // Nothing is stored, so a reload here comes back to what was there.
    expect({ ...localStorage }).toEqual(before);
    await userEvent.keyboard("{Escape}");
    await expect.poll(dock).toBeNull();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(paintedCanvas()).toBe(canvas);
    expect({ ...localStorage }).toEqual(before);
  });

  it("saves both picks on Keep", async () => {
    await using _app = await openDock();
    await radio("Dark theme", "Ocean").click();
    await page.getByRole("button", { name: "Light", exact: true }).click();
    await radio("Light theme", "Grove").click();
    await page.getByRole("button", { name: "Keep Grove" }).click();
    await expect.poll(dock).toBeNull();
    expect(halves()).toEqual({ dark: "ocean", light: "grove" });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("sits beside the threads, not over them", async () => {
    await using _app = await openDock();
    const panel = dock()!.getBoundingClientRect();
    const content = document
      .querySelector<HTMLElement>('[data-slot="sidebar-inset"]')!
      .getBoundingClientRect();
    expect(content.right).toBeLessThanOrEqual(panel.left + 1);
  });
});

// Photographs wait for paint, which no DOM event announces.
// oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

async function photograph(name: string) {
  await settle();
  const picture = await page.screenshot({ base64: true });
  const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
  await commands.writeCapture(name, base64);
}

const capturing = async () => (await commands.captureDirectory()) !== null;

describe("App tab and theme captures", () => {
  it("photographs the tab, the Look screen and the gallery states", async () => {
    if (!(await capturing())) return;
    installCustomTheme(nord());
    installCustomTheme(nord("A very long theme name that never fits a tile"));
    searchOpenVsxThemes.mockResolvedValue([extension]);
    await using app = await open("/settings/app?section=look");
    await photograph("app");
    await app.router.navigate({ to: "/settings/appearance" });
    await photograph("look");
    await app.router.navigate({ to: "/settings/theme" });
    await photograph("gallery");
    await page.getByRole("button", { name: /More for Nord, dark/ }).click();
    await photograph("gallery-menu");
    await userEvent.keyboard("{Escape}");
    await page.getByRole("searchbox", { name: "Search themes" }).fill("nor");
    await expect.element(page.getByText("Nightfall")).toBeVisible();
    await photograph("gallery-search");
    searchOpenVsxThemes.mockRejectedValue(new Error("Open VSX search failed. You may be offline."));
    await page.getByRole("searchbox", { name: "Search themes" }).fill("zzz");
    await expect.element(page.getByText(/may be offline/)).toBeVisible();
    await photograph("gallery-offline");
    await page.getByRole("searchbox", { name: "Search themes" }).fill("");
    setAppearanceMode("light");
    await photograph("gallery-light");
    await app.router.navigate({ to: "/settings/app", search: { section: "look" } });
    await photograph("app-light");
  });

  it.each([
    ["narrow", NARROW],
    ["phone", PHONE],
  ] as const)("photographs the %s layouts", async (name, size) => {
    if (!(await capturing())) return;
    await using app = await open("/settings/app?section=look", size);
    await photograph(`app-${name}`);
    await app.router.navigate({ to: "/settings/theme" });
    await photograph(`gallery-${name}`);
    await app.router.navigate({ to: "/" });
    useThemeDockStore.getState().openDock();
    await expect.poll(dock).not.toBeNull();
    await photograph(`dock-${name}`);
  });

  it("photographs the docked panel", async () => {
    if (!(await capturing())) return;
    await using app = await open("/settings/app?section=look");
    await page.getByRole("button", { name: "Edit on screen" }).click();
    await expect.poll(dock).not.toBeNull();
    await photograph("dock-houston");
    await radio("Dark theme", "Ocean").click();
    await photograph("dock-ocean");
    expect(app.router.state.location.pathname).not.toContain("/settings");
  });
});
