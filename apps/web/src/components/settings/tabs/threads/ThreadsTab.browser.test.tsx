// The Threads tab in the real app shell against a fake server. With HOUSTON_CAPTURE_DIR set it also
// photographs each state.
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import {
  advertiseServerSettings,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../../../test/loadedLayout";
import { render } from "../../../../../test/render";

vi.mock(
  "../../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../../test/fakeEnvironment"),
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

async function open({
  path = "/settings/threads",
  size = WIDE,
  settings = {},
  managed,
  projectTitle = "houston",
}: {
  path?: string;
  size?: { width: number; height: number };
  settings?: Parameters<typeof advertiseServerSettings>[0];
  managed?: NonNullable<Parameters<typeof advertiseServerSettings>[1]>["managedPolicy"];
  projectTitle?: string;
} = {}) {
  await page.viewport(size.width, size.height);
  const environment = installFakeEnvironment([threadWithHistory("thread-one", 1)], {
    projectTitle,
  });
  const server = advertiseServerSettings(settings, managed ? { managedPolicy: managed } : {});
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
    .element(page.getByRole("heading", { name: "Notifications", level: 2 }), { timeout: 8_000 })
    .toBeInTheDocument();
  await document.fonts.ready;
  return {
    router,
    server,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      server[Symbol.dispose]();
      environment[Symbol.dispose]();
    },
  };
}

const value = (name: string) => page.getByRole("combobox", { name, exact: true });
async function choose(name: string, option: string) {
  await value(name).click();
  await page.getByRole("option", { name: option }).click();
}

describe("the Threads tab", () => {
  // Stays first: the cold app load counts against the first test, and this one only reads.
  it("reads a resume without a hold as resuming, and leaves it stored", async () => {
    await using app = await open({
      settings: { snoozeLimitedThreads: false, autoResumeLimitedThreads: true },
    });
    await expect.element(value("At a usage limit")).toHaveTextContent("Hold, then resume");
    expect(app.server.writes).toEqual([]);
  });

  it("writes both keys of a usage limit choice in one update", async () => {
    await using app = await open();
    await expect.element(value("At a usage limit")).toHaveTextContent("Stop");

    await choose("At a usage limit", "Hold, then resume");

    await expect
      .poll(() => app.server.writes)
      .toEqual([{ snoozeLimitedThreads: true, autoResumeLimitedThreads: true }]);
    await expect.element(value("At a usage limit")).toHaveTextContent("Hold, then resume");
  });

  it("lists where worktrees start only while new threads get one", async () => {
    await using app = await open({ settings: { defaultThreadEnvMode: "local" } });
    await expect.element(value("Work in")).toHaveTextContent("Local checkout");
    expect(value("Start worktrees from").elements()).toHaveLength(0);

    await choose("Work in", "New worktree");

    await expect.element(value("Start worktrees from")).toHaveTextContent("Remote branch");
    expect(app.server.writes).toEqual([{ defaultThreadEnvMode: "worktree" }]);
  });

  it("says what was not saved where the row is, and tries again", async () => {
    await using app = await open({ settings: { pullRequestMergeMethod: "squash" } });
    app.server.fail("/workspace/.houston/settings.json");

    await choose("Merge method", "Rebase");

    await expect
      .element(page.getByRole("alert").filter({ hasText: "Merge method: not saved" }))
      .toBeVisible();
    await expect.element(value("Merge method")).toHaveTextContent("Squash");

    await page.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => app.server.writes.length).toBe(2);
  });

  it("turns an agent tool off from its own toggle", async () => {
    await using app = await open();
    const browser = page.getByRole("button", { name: "Agent browser access" });
    await expect.element(browser).toHaveAttribute("aria-pressed", "true");

    await browser.click();

    await expect.poll(() => app.server.writes).toEqual([{ enableAgentBrowserAccess: false }]);
  });

  it("keeps a number of days that is not a preset", async () => {
    await using app = await open({ settings: { sidebarAutoSettleAfterDays: 11 } });
    await expect.element(value("Close inactive threads after")).toHaveTextContent("11 days");
    expect(app.server.writes).toEqual([]);
  });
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
const capturing = async () => (await commands.captureDirectory()) !== null;
const scroller = () => document.querySelector<HTMLElement>("[data-settings-page-scroll]")!;
const scrollToSection = (id: string) =>
  document.getElementById(`settings-section-${id}`)!.scrollIntoView({ block: "start" });

async function chooseProject(name: string) {
  await page.getByRole("button", { name: /^Project scope:/ }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(name) }).click();
}

const WORKTREE = { defaultThreadEnvMode: "worktree", defaultRuntimeMode: "full-access" } as const;

describe("Threads captures", () => {
  it("photographs every section, then light", async () => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using _app = await open({ settings: WORKTREE, size: { width: 1400, height: 1000 } });
    await photograph("threads");
    for (const id of ["notifications", "commits-and-merging", "cleanup"]) {
      scrollToSection(id);
      await photograph(`threads-${id}`);
    }
    for (const more of page.getByRole("button", { name: /more$/ }).elements()) {
      (more as HTMLElement).click();
    }
    let index = 0;
    for (const id of ["new-threads", "while-running", "commits-and-merging", "cleanup"]) {
      scrollToSection(id);
      await photograph(`more-${(index += 1)}-${id}`);
    }
    scroller().scrollTop = 0;
    setAppearanceMode("light");
    await photograph("light");
  });

  it("photographs a project with its own values", async () => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using _app = await open({
      settings: {
        ...WORKTREE,
        projectSettingsOverrides: {
          "project-render": {
            defaultRuntimeMode: "auto-accept-edits",
            pullRequestMergeMethod: "rebase",
            sidebarAutoSettleAfterDays: 7,
          },
        },
      } as never,
    });
    await chooseProject("houston");
    await photograph("threads-project");
    await page.getByRole("button", { name: /^Project scope:/ }).click();
    await photograph("threads-project-menu");
  });

  it("photographs a failed save and a managed value", async () => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using app = await open({
      settings: { pullRequestMergeMethod: "squash" },
      managed: { organization: "Acme", lockedSettings: ["defaultRuntimeMode"] },
    });
    app.server.fail("/workspace/.houston/settings.json");
    scrollToSection("commits-and-merging");
    await choose("Merge method", "Rebase");
    await expect.element(page.getByRole("alert")).toBeVisible();
    await photograph("save-failed");
    scroller().scrollTop = 0;
    await value("Work in").hover();
    await page.getByText("Full access").hover({ force: true });
    await photograph("managed");
  });

  it("photographs long names", async () => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    const projectTitle = "a-very-long-project-name-that-keeps-going-until-it-has-to-truncate";
    await using _app = await open({ projectTitle, settings: WORKTREE });
    await chooseProject(projectTitle);
    await photograph("long-names");
  });

  it.each([
    ["narrow", NARROW],
    ["phone", PHONE],
  ] as const)("photographs the %s layout", async (name, size) => {
    if (!(await capturing())) return;
    setAppearanceMode("dark");
    await using _app = await open({ size, settings: WORKTREE });
    await photograph(name);
    scrollToSection("notifications");
    await photograph(`${name}-notifications`);
  });
});
