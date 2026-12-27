// Settings in the real app shell against a fake server. With HOUSTON_CAPTURE_DIR set the last test
// also photographs each view:
//   HOUSTON_CAPTURE_DIR=/tmp/shots pnpm --filter @houston-app/web exec vp test run \
//     --project browser src/components/settings/shell/SettingsShell.browser.test.tsx
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  threadWithHistory,
  ENVIRONMENT_ID,
  type FakeDriver,
} from "../../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../../test/loadedLayout";
import { render } from "../../../../test/render";
import {
  filterAvailableSettingsSearchItems,
  settingsForThisPlatform,
  type SettingsSearchItem,
} from "../settingsSearch";
import { findSettingsSection, SETTINGS_INNER_SCREENS, SETTINGS_TABS } from "./sections";

vi.mock(
  "../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../test/fakeEnvironment"),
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
const FULL_HD = { width: 1920, height: 1080 } as const;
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
    },
  };
}

const shownTitle = () =>
  document.querySelector("[data-settings-page-scroll] h2")?.textContent?.trim();
const shownSections = () =>
  [...document.querySelectorAll<HTMLElement>("[data-settings-section]")].map(
    (node) => node.dataset.settingsSection,
  );
const sectionList = () => page.getByRole("navigation", { name: "Settings sections" });
const listedSections = () =>
  [...document.querySelectorAll('nav[aria-label="Settings sections"] button')].map((node) =>
    node.textContent?.trim(),
  );
const currentSection = () =>
  document
    .querySelector('nav[aria-label="Settings sections"] [aria-current="page"]')
    ?.textContent?.trim();
const openSection = (name: string) =>
  sectionList().getByRole("button", { name, exact: true }).click();
const ALL_SECTIONS = SETTINGS_TABS.flatMap((tab) => tab.sections);
const scroller = () => document.querySelector<HTMLElement>("[data-settings-page-scroll]")!;
const search = () => page.getByRole("combobox", { name: "Search settings" });

async function chooseProject() {
  await page.getByRole("button", { name: /^Project scope:/ }).click();
  await page.getByRole("menuitemradio", { name: /houston/ }).click();
  await expect.element(page.getByRole("button", { name: "Project scope: houston" })).toBeVisible();
}

// Rows that wait for what this host does not answer or have: voice models, source control, task
// sources, telemetry, tool servers, a chosen project, a second machine, stored data, or the desktop
// preview recorder.
const NEEDS_MORE_THAN_THE_FAKE_HOST = [
  "/settings/app#browser-recording-frame-rate",
  "/settings/app#browser-recording-key-presses",
  "/settings/app#browser-recording-mouse-presses",
  "/settings/archived#archive",
  "/settings/diagnostics#telemetry-export",
  "/settings/machines#pull-request-routing",
  "/settings/projects#project-actions",
  "/settings/projects#project-overview",
  "/settings/source-control#source-control",
  "/settings/source-control#source-control-host-bitbucket",
  "/settings/source-control#source-control-host-gitcafe",
  "/settings/source-control#source-control-host-github",
  "/settings/storage#storage-delete-now",
  "/settings/task-sources#task-sources-slack",
  // Listed only while new threads start in a new worktree; the fake host starts them locally.
  "/settings/threads#start-from-origin",
  "/settings/threads#storage-worktrees-location",
  "/settings/tools#mcp-add-server",
  "/settings/voice#speech-correction-word",
  "/settings/voice#speech-hardware",
  "/settings/voice#speech-models",
  "/settings/voice#speech-post-processing-model",
  "/settings/voice#transcription-test",
];

function openableItems(): readonly SettingsSearchItem[] {
  return settingsForThisPlatform(
    filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    }),
  );
}

const searchablePaths = () => [
  ...new Set(openableItems().flatMap((item) => (item.to === "/usage" ? [] : [item.to]))),
];

describe("the Settings page", () => {
  it("opens on the first section with every section listed and no thread sidebar", async () => {
    await using app = await open("/settings");
    expect(app.router.state.location.pathname).toBe("/settings/threads");
    await expect.poll(shownSections).toEqual(["new-threads"]);
    expect(shownTitle()).toBe("New threads");
    expect(listedSections()).toEqual(ALL_SECTIONS.map((section) => section.title));
    expect(currentSection()).toBe("New threads");
    const box = scroller().closest("[data-app-modal]")!.getBoundingClientRect();
    expect([box.left, box.width]).toEqual([0, WIDE.width]);
  });

  it("shows the section that is clicked, and only that one, on a tall window", async () => {
    await using app = await open("/settings", FULL_HD);
    for (const tab of SETTINGS_TABS) {
      for (const section of tab.sections) {
        await openSection(section.title);
        await expect.poll(currentSection).toBe(section.title);
        await expect.poll(shownTitle, { message: section.id }).toBe(section.title);
        if (section.to) {
          expect(app.router.state.location.pathname).toBe(section.to);
          continue;
        }
        expect(app.router.state.location.pathname).toBe(tab.to);
        await expect.poll(shownSections).toEqual([section.id]);
        const ids = [...scroller().querySelectorAll("[id]")]
          .map((node) => node.id)
          .filter((id) => !id.startsWith("base-ui") && !id.startsWith("_"));
        expect(
          ids.filter((id, index) => ids.indexOf(id) !== index),
          section.id,
        ).toEqual([]);
      }
    }
  });

  it("never shows the last page's section under the new title while the next one loads", async () => {
    await using app = await open("/settings/threads?section=automations");
    await expect.poll(shownSections).toEqual(["automations"]);
    const route = app.router.routesById["/_chat/settings/app"];
    const loaded = Promise.withResolvers<void>();
    route.options.loader = () => loaded.promise;
    try {
      await openSection("Window");
      await expect.poll(currentSection).toBe("Window");
      // Long enough for the old page's layer to finish fading out.
      await expect.poll(shownSections).toEqual([]);
      loaded.resolve();
      await expect.poll(shownSections).toEqual(["window"]);
      expect(shownTitle()).toBe("Window");
    } finally {
      loaded.resolve();
      delete route.options.loader;
    }
  });

  it("starts a section at its top and keeps it after a row's link is followed", async () => {
    await using app = await open("/settings/threads?section=while-running", {
      width: 1400,
      height: 420,
    });
    await expect.poll(shownSections).toEqual(["while-running"]);
    scroller().scrollTop = scroller().scrollHeight;
    expect(scroller().scrollTop).toBeGreaterThan(0);
    await openSection("Commits and merging");
    await expect.poll(shownSections).toEqual(["commits-and-merging"]);
    expect(scroller().scrollTop).toBe(0);

    await app.router.navigate({ to: "/settings/threads", hash: "auto-settle-merged-threads" });
    await expect.poll(() => app.router.state.location.hash).toBe("");
    expect(app.router.state.location.search).toMatchObject({ section: "cleanup" });
    // The layer fading out keeps its own section, so the new one is never mounted twice.
    expect(shownSections().filter((id) => id === "cleanup")).toHaveLength(1);
  });

  it("offers a project only where one can change something, and remembers it", async () => {
    await using app = await open("/settings/threads");
    await chooseProject();
    await openSection("Notifications");
    await expect.poll(shownSections).toEqual(["notifications"]);
    expect(page.getByRole("button", { name: /^Project scope:/ }).elements()).toHaveLength(0);
    await openSection("Cleanup");
    await expect
      .element(page.getByRole("button", { name: "Project scope: houston" }))
      .toBeVisible();

    await search().fill("at a usage limit");
    await page
      .getByRole("option", { name: /At a usage limit/ })
      .first()
      .click();
    await expect.poll(() => app.router.state.location.search).not.toHaveProperty("project");
    await expect.poll(() => document.getElementById("snooze-limited-threads")).not.toBeNull();
    expect(currentSection()).toBe("While running");
  });

  it('focuses search on "/" and names each result\'s tab and section', async () => {
    await using app = await open("/settings/app");
    await expect.poll(shownSections).toEqual(["window"]);
    await userEvent.keyboard("/");
    await expect.element(search()).toHaveFocus();
    await search().fill("merge method");
    await expect
      .element(page.getByRole("option", { name: /Threads, Commits and merging/ }).first())
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => app.router.state.location.pathname).toBe("/settings/threads");
    await expect.poll(shownSections).toEqual(["commits-and-merging"]);
  });

  it("searches by the translated title", async () => {
    await using app = await open("/settings/threads");
    await expect.poll(shownSections).toEqual(["new-threads"]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      language: "pt-BR",
    });
    try {
      await page.getByRole("combobox", { name: "Buscar configurações" }).fill("idioma");
      await expect.element(page.getByRole("option", { name: /^Idioma/ }).first()).toBeVisible();
    } finally {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      localStorage.removeItem("houston:client-settings:v1");
    }
    expect(app.router.state.location.pathname).toBe("/settings/threads");
  });

  it("offers the sections in a menu when the window is narrow", async () => {
    await using app = await open("/settings/app", NARROW);
    await expect.poll(shownSections).toEqual(["window"]);
    expect(document.querySelector('nav[aria-label="Settings sections"]')?.checkVisibility()).toBe(
      false,
    );
    await page.getByRole("button", { name: "Sections" }).click();
    await page.getByRole("menuitem", { name: "Labs" }).click();
    await expect.poll(shownSections).toEqual(["labs"]);
    expect(app.router.state.location.pathname).toBe("/settings/app");
  });

  it("keeps the header inside a phone screen", async () => {
    await using _app = await open("/settings/threads", PHONE);
    await expect.poll(shownSections).toEqual(["new-threads"]);
    for (const element of [
      search().element(),
      page.getByRole("button", { name: "Sections" }).element(),
    ]) {
      const box = element.getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(PHONE.width);
      expect(box.width).toBeGreaterThan(0);
    }
  });

  it("returns from an inner screen to its section", async () => {
    await using app = await open("/settings/storage");
    await page.getByRole("link", { name: "Cleanup" }).click();
    await expect.poll(() => app.router.state.location.pathname).toBe("/settings/threads");
    await expect.poll(shownSections).toEqual(["cleanup"]);
    expect(currentSection()).toBe("Cleanup");
  });

  it("opens an old page's link on the section its settings moved to", async () => {
    await using app = await open("/settings/diffs");
    await expect.poll(shownSections).toEqual(["diffs"]);
    await app.router.navigate({ to: "/settings/threads", hash: "text-generation" });
    await expect.poll(shownSections).toEqual(["commits-and-merging"]);
  });

  it.each([
    ["/settings/general", "time-format", "/settings/app"],
    ["/settings/chat", "", "/settings/app"],
    ["/settings/diffs", "diff-color-scheme", "/settings/app"],
    ["/settings/worktrees", "", "/settings/threads"],
    ["/settings/maintenance", "", "/settings/threads"],
    ["/settings/labs", "", "/settings/app"],
    ["/settings/beta", "", "/settings/app"],
    ["/settings/integrations", "devices", "/settings/devices"],
    ["/settings/scheduled-tasks", "", "/settings/automations"],
    ["/settings/workflows", "", "/settings/automations"],
    ["/settings/providers", "", "/settings/connections"],
    ["/settings/connections", "network-access", "/settings/access"],
  ])("sends %s#%s to %s", async (from, hash, to) => {
    await using app = await open(hash ? `${from}#${hash}` : from);
    await expect.poll(() => app.router.state.location.pathname).toBe(to);
  });

  it("renders every page a tab or inner screen names", async () => {
    await using app = await open("/settings/threads");
    for (const path of Object.keys(SETTINGS_INNER_SCREENS)) {
      if (path === "/settings/providers") continue;
      await app.router.navigate({ to: path });
      await expect.poll(() => app.router.state.location.pathname, { message: path }).toBe(path);
      await expect
        .element(page.getByRole("heading", { level: 2 }).first(), { message: path })
        .toBeInTheDocument();
    }
  });

  it.each(searchablePaths())(
    "has an anchor on %s for each search result this host can open",
    async (path) => {
      await using app = await open("/settings/threads");
      for (const item of openableItems().filter((candidate) => candidate.to === path)) {
        if (item.section !== undefined) expect(findSettingsSection(item.section)).toBeDefined();
        const target = item.targetId ?? item.id;
        if (NEEDS_MORE_THAN_THE_FAKE_HOST.includes(`${path}#${target}`)) continue;
        await app.router.navigate({
          to: item.to,
          search: { machine: ENVIRONMENT_ID },
          hash: target,
        });
        await expect
          .poll(() => document.getElementById(target), { message: `${path}#${target}` })
          .not.toBeNull();
      }
    },
  );
});

// Photographs wait for paint (theme class, scroll), which no DOM event announces.
// oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

async function photograph(name: string) {
  await settle();
  const picture = await page.screenshot({ base64: true });
  const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
  await commands.writeCapture(name, base64);
}

async function capturing() {
  return (await commands.captureDirectory()) !== null;
}

describe("Settings captures", () => {
  it("photographs every section", async () => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using _app = await open("/settings/threads", FULL_HD);
    for (const section of ALL_SECTIONS) {
      await openSection(section.title);
      await expect.poll(shownTitle).toBe(section.title);
      await photograph(section.id);
    }
  });

  it("photographs a project, the search results, light and an inner screen", async () => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using app = await open("/settings/threads");
    await chooseProject();
    await photograph("project");
    await search().fill("worktree");
    await photograph("search");
    await search().fill("");
    setAppearanceMode("light");
    await photograph("light");
    setAppearanceMode("dark");
    await app.router.navigate({ to: "/settings/storage" });
    await photograph("inner-storage");
  });

  it.each([
    ["narrow", NARROW],
    ["phone", PHONE],
  ] as const)("photographs the %s layout", async (name, size) => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using _app = await open("/settings/threads", size);
    await photograph(name);
    await page.getByRole("button", { name: "Sections" }).click();
    await photograph(`${name}-sections`);
  });
});
