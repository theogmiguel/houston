import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import {
  SourceControlProviderKind,
  UsageDay,
  type PullRequestListEntry,
  type UsageBucket,
} from "@houston-app/contracts";
import { formatDayShort, makeWindow } from "@houston-app/shared/usageFormat";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { SETTINGS_SECTION_LABELS } from "~/components/settings/settingsSearch";
import { getRouter } from "~/router";
import { installFakeEnvironment, PROJECT_ID, threadWithHistory } from "../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../test/loadedLayout";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
type FakeDriver = import("../../test/fakeEnvironment").FakeDriver;

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const AT = "2026-03-17T19:12:28.000Z";
const PHONE_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 320, height: 640 },
] as const;

function pullRequestEntry(overrides: Partial<PullRequestListEntry>): PullRequestListEntry {
  return {
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    projectId: PROJECT_ID,
    projectTitle: "render",
    repository: "theogmiguel/houston",
    number: 42,
    title: "A pull request title long enough to need truncating on a phone screen",
    url: "https://github.com/theogmiguel/houston/pull/42",
    author: { login: "theogmiguel", name: "Theo", avatarUrl: null },
    headBranch: "v2-phone-pages-layout",
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 12,
    deletions: 3,
    createdAt: AT,
    updatedAt: AT,
    viewerReviewRequested: false,
    labels: [{ name: "renderer", color: "ededed" }],
    reviewDecision: "approved",
    checksState: "passing",
    ...overrides,
  };
}

const pullRequests: ReadonlyArray<PullRequestListEntry> = [
  pullRequestEntry({ number: 42 }),
  pullRequestEntry({
    number: 7,
    title: "A stacked pull request whose title is short",
    headBranch: "fix/phone",
    checksState: "failing",
    reviewDecision: "changes-requested",
    labels: [],
  }),
];

function usageBucket(day: string, model: string, costUsd: number): UsageBucket {
  return {
    day: UsageDay.make(day),
    provider: "codex",
    model,
    totals: {
      uncachedInputTokens: 12_000,
      cachedInputTokens: 48_000,
      cacheCreationTokens: 0,
      outputTokens: 6_000,
      reasoningTokens: 0,
    },
    costUsd,
    cacheSavingsUsd: costUsd / 4,
    costSource: "modelPriced",
    records: 4,
    unpricedRecords: 0,
    sessions: 2,
  };
}

const usageBuckets: ReadonlyArray<UsageBucket> = [
  usageBucket("2026-11-03", "gpt-5.4", 1.25),
  usageBucket("2026-11-05", "gpt-5.4-mini", 0.4),
  usageBucket("2026-11-08", "claude-sonnet-4-5-20250929-with-a-long-name", 2.1),
];

/** A thread that the server reports deleted, so its route names a thread that is gone. */
function installMissingThreadEnvironment(): Disposable {
  return installFakeEnvironment([threadWithHistory("thread-phone", 2)], {
    deletedThreadIds: ["missing-thread"],
  });
}

function installEnvironment(): Disposable {
  return installFakeEnvironment([threadWithHistory("thread-phone", 2)], {
    pullRequests: { entries: pullRequests, viewers: { "github.com": "theogmiguel" } },
    usage: { buckets: usageBuckets },
  });
}

async function mountApp(path: string, width: number, height: number) {
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(width, height);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${height}px; width: ${width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { screen, router };
}

interface AuditFinding {
  readonly name: string;
  readonly tag: string;
  readonly left: number;
  readonly right: number;
}

function* ancestorsOf(element: HTMLElement) {
  for (let current = element.parentElement; current !== null; current = current.parentElement) {
    yield current;
  }
}

/** Everything a phone must keep reachable: no page scroll and no control past the viewport. */
function auditPage() {
  const root = document.documentElement;
  const viewport = window.innerWidth;
  const outside: AuditFinding[] = [];
  const controls = document.querySelectorAll<HTMLElement>(
    'button, a[href], input, textarea, select, [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="treeitem"], [role="option"], [role="combobox"], [tabindex]:not([tabindex="-1"])',
  );
  for (const control of controls) {
    if (control.closest("[inert]") !== null) continue;
    // A control inside a horizontally scrollable region is reachable by scrolling it.
    if (
      [...ancestorsOf(control)].some((ancestor) => {
        const style = getComputedStyle(ancestor);
        return (
          (style.overflowX === "auto" || style.overflowX === "scroll") &&
          ancestor.scrollWidth > ancestor.clientWidth + 1
        );
      })
    )
      continue;
    const style = getComputedStyle(control);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const rect = control.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (rect.left < -0.5 || rect.right > viewport + 0.5) {
      outside.push({
        name: (control.getAttribute("aria-label") ?? control.textContent ?? "").trim().slice(0, 60),
        tag: control.tagName.toLowerCase(),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
      });
    }
  }
  return {
    viewport,
    scrollWidth: root.scrollWidth,
    clientWidth: root.clientWidth,
    overflow: root.scrollWidth - root.clientWidth,
    outside,
  };
}

function expectPhoneLayout(label: string) {
  const audit = auditPage();
  expect(
    { label, overflow: audit.overflow, outside: audit.outside },
    `${label} at ${audit.viewport}px`,
  ).toEqual({ label, overflow: 0, outside: [] });
}

const rectOf = (element: Element) => element.getBoundingClientRect();
const centerY = (element: Element) => rectOf(element).top + rectOf(element).height / 2;
const leafWithText = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLElement>("span, h1, code, button")].find(
    (element) => element.children.length === 0 && element.textContent?.trim() === text,
  ) ?? null;
/** The element's text is shown whole: no ellipsis clips it and nothing overflows its box. */
const expectNotTruncated = (element: HTMLElement, label: string) =>
  expect(element.scrollWidth, `${label} is clipped`).toBeLessThanOrEqual(element.clientWidth + 1);
/** A phone control reaches 44px tall. */
const expectTapHeight = (element: Element, label: string) =>
  expect(rectOf(element).height, `${label} height`).toBeGreaterThanOrEqual(43.5);
const expectGutter = (element: Element, label: string, viewport: number) => {
  expect(Math.round(rectOf(element).left), `${label} left gutter`).toBe(16);
  expect(Math.round(viewport - rectOf(element).right), `${label} right gutter`).toBe(16);
};

/** One phone empty state: a centred 15px title, one muted 14px line and 44px actions. */
function expectEmptyState(root: HTMLElement, label: string, viewport: number) {
  const title = root.querySelector<HTMLElement>("h2");
  expect(title, `${label} title`).not.toBeNull();
  const body = title!.nextElementSibling as HTMLElement;
  expect(getComputedStyle(title!).fontSize, `${label} title size`).toBe("15px");
  expect(getComputedStyle(title!).fontWeight, `${label} title weight`).toBe("500");
  expect(getComputedStyle(body).fontSize, `${label} line size`).toBe("14px");
  for (const text of [title!, body]) {
    expect(getComputedStyle(text).textAlign, `${label} alignment`).toBe("center");
    const rect = rectOf(text);
    expect(Math.abs(rect.left + rect.width / 2 - viewport / 2), `${label} centred`).toBeLessThan(2);
    expect(rect.left, `${label} left gutter`).toBeGreaterThanOrEqual(16);
    expect(viewport - rect.right, `${label} right gutter`).toBeGreaterThanOrEqual(16);
  }
  const stack = title!.parentElement!;
  for (const action of stack.querySelectorAll("button, a"))
    expectTapHeight(action, `${label} action`);
  expect(stack.querySelector(":scope > svg"), `${label} has no illustration`).toBeNull();
}

const waitForText = (text: string) =>
  vi.waitFor(() => expect(document.body.textContent).toContain(text), { timeout: 10_000 });

const waitForSelector = (selector: string) =>
  vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull(), { timeout: 10_000 });

// The client keeps the shell it last read, so the test that needs a workspace without threads runs
// before any test that installs threads.
it("offers a new thread in a workspace that has none", async () => {
  using _environment = installFakeEnvironment([], {});
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/", width, height);
    await using _screen = screen;
    await waitForSelector("[data-workspace-empty]");
    const empty = document.querySelector<HTMLElement>("[data-workspace-empty]")!;
    expect(empty.textContent).toContain("No threads yet");
    expect(
      Math.round(rectOf(empty.querySelector("[data-workspace-empty-label]")!).left),
      "empty line gutter",
    ).toBeGreaterThanOrEqual(16);
    const action = empty.querySelector<HTMLElement>("button")!;
    expect(action.textContent).toContain("New thread");
    expectTapHeight(action, "New thread");
    expectPhoneLayout(`empty workspace at ${width}px`);
    await screen.unmount();
  }
});

// The client keeps what it read for each usage window, so this test reads a window (90 days) that
// no test with buckets reads.
it("shows one short line instead of zeroed cards when usage is empty", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-phone", 2)], {
    usage: { buckets: [] },
  });
  for (const { width, height } of PHONE_VIEWPORTS) {
    localStorage.setItem(
      "houston:usage-page-preferences:v1",
      JSON.stringify({ metric: "cost", windowDays: 90 }),
    );
    const { screen } = await mountApp("/usage", width, height);
    await using _screen = screen;
    await waitForSelector("[data-usage-empty]");
    expect(document.body.textContent).not.toContain("API-equivalent cost");
    expect(document.body.textContent).not.toContain("0 sessions");
    expectEmptyState(
      document.querySelector<HTMLElement>("[data-usage-empty]")!,
      `empty usage at ${width}px`,
      width,
    );
    expectPhoneLayout(`empty usage at ${width}px`);
    await screen.unmount();
  }
  localStorage.removeItem("houston:usage-page-preferences:v1");
});

it("shows the shared empty state, with a 44px Check again, when there are no pull requests", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-phone", 2)], {
    pullRequests: { entries: [], viewers: {} },
  });
  for (const { width, height } of PHONE_VIEWPORTS) {
    // A window of its own, so the empty list does not stand in for the default window's rows.
    const { screen } = await mountApp(
      "/pull-requests?state=merged&involvement=reviewing",
      width,
      height,
    );
    await using _screen = screen;
    await waitForSelector("[data-pull-request-empty]");
    const empty = document.querySelector<HTMLElement>("[data-pull-request-empty]")!;
    expectEmptyState(empty, `empty pull requests at ${width}px`, width);
    expectTapHeight(screen.getByRole("button", { name: /Check again/ }).element(), "Check again");
    expectPhoneLayout(`empty pull requests at ${width}px`);
    await screen.unmount();
  }
});

it("keeps pull requests and their detail on a phone screen", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/pull-requests", width, height);
    await using _screen = screen;
    await waitForSelector("[data-pull-request-key]");
    expectPhoneLayout("pull requests");
    expect(
      document.querySelector<HTMLElement>("[data-pull-request-key]")?.getBoundingClientRect()
        .height,
    ).toBeGreaterThanOrEqual(44);

    const row = screen.getByRole("button", { name: /A pull request title long enough/ });
    await userEvent.click(row);
    await waitForSelector('[data-preview-panel-maximized="true"]');
    expectPhoneLayout("pull request detail");

    // The open request takes the page; Back returns to the list it came from.
    await userEvent.click(
      screen.getByRole("button", { name: "Back to this thread's pull requests" }),
    );
    await vi.waitFor(
      () => expect(document.querySelector('[data-preview-panel-maximized="true"]')).toBeNull(),
      { timeout: 5_000 },
    );
    await expect
      .element(screen.getByRole("button", { name: /A pull request title long enough/ }))
      .toBeVisible();
    expectPhoneLayout("pull requests after Back");
    await screen.unmount();
  }
});

it("keeps usage on a phone screen", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    localStorage.removeItem("houston:usage-page-preferences:v1");
    const { screen } = await mountApp("/usage", width, height);
    await using _screen = screen;
    await waitForText("API-equivalent cost");
    await vi.waitFor(
      () => expect(document.querySelector('ul[aria-label="Usage by model"]')).not.toBeNull(),
      { timeout: 10_000 },
    );
    expectPhoneLayout("usage");
    expect(
      document
        .querySelector<HTMLElement>('ul[aria-label="Usage by model"] button')
        ?.getBoundingClientRect().height,
    ).toBeGreaterThanOrEqual(44);

    // The range filter changes the window the page reports.
    const sevenDays = page.getByRole("button", { name: "7 days" });
    await userEvent.click(sevenDays);
    await expect.element(sevenDays).toHaveAttribute("aria-pressed", "true");
    const week = makeWindow(7, undefined, "day");
    await waitForText(`${formatDayShort(week.sinceDay)} to ${formatDayShort(week.untilDay)}`);
    expectPhoneLayout("usage after a range change");
    await screen.unmount();
  }
});

it("gives the pull requests list the phone bar, a 16px gutter and 44px controls", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/pull-requests", width, height);
    await using _screen = screen;
    await waitForSelector("[data-pull-request-key]");

    const bar = document.querySelector<HTMLElement>("[data-phone-page-bar]");
    expect(bar, `phone bar at ${width}px`).not.toBeNull();
    expect(rectOf(bar!).height).toBe(44);
    expect(rectOf(bar!).top).toBeGreaterThanOrEqual(0);
    expect(getComputedStyle(bar!).borderBottomWidth).toBe("1px");
    const title = bar!.querySelector<HTMLElement>("h1")!;
    expect(title.textContent).toBe("Pull requests");
    expectNotTruncated(title, "pull requests title");
    expect(Math.round(rectOf(title).left)).toBe(16);
    // The bar carries no panel toggles; the tab bar is the navigation.
    expect(screen.getByRole("button", { name: "Toggle main sidebar" }).elements()).toHaveLength(0);
    expect(document.querySelector("[data-workspace-titlebar-controls]")).toBeNull();

    const involvement = document.querySelector<HTMLElement>(
      '[aria-label="Pull request involvement"]',
    )!;
    const refresh = screen.getByRole("button", { name: "Refresh pull requests" }).element();
    const search = document.querySelector<HTMLElement>('input[aria-label="Search pull requests"]')!;
    expectGutter(search.closest('[data-slot="input-group"]') ?? search, "search", width);
    expect(Math.round(rectOf(involvement).left), "segment left gutter").toBe(16);
    expect(Math.round(width - rectOf(involvement).right), "segment right gutter").toBe(16);
    for (const toggle of involvement.querySelectorAll("button")) expectTapHeight(toggle, "segment");
    expectTapHeight(refresh, "refresh");
    expectTapHeight(search, "search");
    // The refresh is the bar's trailing icon: its glyph ends on the right gutter.
    expect(bar!.contains(refresh), "refresh in the bar").toBe(true);
    expect(
      Math.round(width - rectOf(refresh.querySelector("svg")!).right),
      "refresh glyph right gutter",
    ).toBe(16);
    // The segments are equal: one width, one padding.
    const segments = [...involvement.querySelectorAll<HTMLElement>("button")];
    const widths = segments.map((segment) => rectOf(segment).width);
    expect(Math.max(...widths) - Math.min(...widths), "equal segment widths").toBeLessThan(1);
    expect(
      new Set(segments.map((segment) => getComputedStyle(segment).paddingLeft)).size,
      "one segment padding",
    ).toBe(1);
    for (const segment of segments) expectNotTruncated(segment, "involvement segment");
    // Every stacked control row sits one 12px step under the one above.
    const view = document.querySelector<HTMLElement>('[aria-label="Pull request view"]')!;
    const searchBox = search.closest<HTMLElement>('[data-slot="input-group"]') ?? search;
    const sort = screen.getByRole("button", { name: /^Sort pull requests/ }).element();
    const rows = [bar!, view, involvement, searchBox, sort];
    for (let index = 1; index < rows.length; index += 1) {
      expect(
        Math.round(rectOf(rows[index]!).top - rectOf(rows[index - 1]!).bottom),
        `control row ${index} gap at ${width}px`,
      ).toBe(12);
    }
    for (const name of [/^Sort pull requests/, /^Filters/, /^Filter by provider/]) {
      expectTapHeight(screen.getByRole("button", { name }).element(), String(name));
    }
    for (const toggle of document.querySelectorAll('[aria-label="Pull request view"] button')) {
      expectTapHeight(toggle, "view segment");
    }
    expectPhoneLayout(`pull requests list at ${width}px`);
    await screen.unmount();
  }
});

it("lays pull request rows out the same way, with no persistent fill", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/pull-requests", width, height);
    await using _screen = screen;
    await waitForSelector("[data-pull-request-key]");
    // Opening and closing a request leaves it selected, which must not fill its row.
    await userEvent.click(screen.getByRole("button", { name: /A stacked pull request/ }));
    await waitForSelector('[data-preview-panel-maximized="true"]');
    await userEvent.click(
      screen.getByRole("button", { name: "Back to this thread's pull requests" }),
    );
    await vi.waitFor(
      () => expect(document.querySelector('[data-preview-panel-maximized="true"]')).toBeNull(),
      { timeout: 5_000 },
    );

    const rows = [...document.querySelectorAll<HTMLElement>("[data-pull-request-key]")];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const numberTops: number[] = [];
    const numberLefts: number[] = [];
    for (const row of rows) {
      // Rows below the fold skip their contents until scrolled to, so bring each one into view.
      row.scrollIntoView({ block: "nearest" });
      await vi.waitFor(() => expect(rectOf(row).bottom).toBeLessThanOrEqual(window.innerHeight));
      expect(getComputedStyle(row).backgroundColor, "row fill").toBe("rgba(0, 0, 0, 0)");
      expectGutter(row, "row", width);
      expectTapHeight(row, "row");
      const number =
        [...row.querySelectorAll<HTMLElement>("span")].find(
          (element) => element.children.length === 0 && /^#\d+$/.test(element.textContent ?? ""),
        ) ?? null;
      expect(number, "row number").not.toBeNull();
      numberTops.push(rectOf(number!).top - rectOf(row).top);
      numberLefts.push(rectOf(number!).left);
      const author = leafWithText(row, "theogmiguel");
      expect(author, "row author").not.toBeNull();
      expectNotTruncated(author!, "row author");
      const stat = leafWithText(row, "+12");
      expect(stat, "row diff stat").not.toBeNull();
      // The stat shares the meta line with the author instead of floating on its own line.
      expect(Math.abs(centerY(stat!) - centerY(author!))).toBeLessThan(4);
      // The repository chip yields its room to the author on a phone.
      const repository = leafWithText(row, "theogmiguel/houston");
      expect(repository === null || rectOf(repository).width === 0, "repository chip hidden").toBe(
        true,
      );
    }
    const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
    expect(
      spread(numberTops),
      `number offsets ${numberTops.join(", ")} at ${width}px`,
    ).toBeLessThan(1.5);
    expect(spread(numberLefts), `number x ${numberLefts.join(", ")} at ${width}px`).toBeLessThan(
      1.5,
    );
    await screen.unmount();
  }
});

it("shows a pull request on the phone bar with wrapped text and one gutter", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/pull-requests", width, height);
    await using _screen = screen;
    await waitForSelector("[data-pull-request-key]");
    await userEvent.click(screen.getByRole("button", { name: /A pull request title long enough/ }));
    await waitForSelector('[data-preview-panel-maximized="true"]');

    // No desktop tab strip: the page has its own back control instead.
    expect(document.querySelector("[data-right-panel-tabbar]")).toBeNull();
    const back = screen
      .getByRole("button", { name: "Back to this thread's pull requests" })
      .element();
    expectTapHeight(back, "back");
    expectTapHeight(
      document.querySelector('nav[aria-label="Pull request tabs"] button')!,
      "detail tab",
    );
    const heading = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-preview-panel-maximized="true"] h1');
      if (found === null) throw new Error("no title");
      return found;
    });
    expect(heading.scrollHeight).toBeGreaterThan(24);
    expectNotTruncated(heading, "title");
    expect(Math.round(rectOf(heading).left), "title gutter").toBe(16);
    const barBottom = Math.max(
      ...[...document.querySelectorAll<HTMLElement>('[data-preview-panel-maximized="true"] button')]
        .filter((button) => rectOf(button).top < 44)
        .map((button) => rectOf(button).bottom),
    );
    expect(
      Math.round(rectOf(heading).top - barBottom),
      "title sits under the bar",
    ).toBeGreaterThanOrEqual(12);
    // The bar's controls are bare 44px icon buttons; the last glyph ends on the right gutter.
    const barButtons = [
      ...document.querySelectorAll<HTMLElement>('[data-preview-panel-maximized="true"] button'),
    ].filter(
      (button) =>
        rectOf(button).top < 44 && rectOf(button).height > 0 && button.textContent?.trim() === "",
    );
    for (const button of barButtons) {
      expectTapHeight(button, `bar control ${button.getAttribute("aria-label")}`);
      expect(getComputedStyle(button).borderTopColor, "bar control border").toBe(
        "rgba(0, 0, 0, 0)",
      );
    }
    const lastGlyph = barButtons[barButtons.length - 1]!.querySelector("svg")!;
    expect(Math.round(width - rectOf(lastGlyph).right), "bar's last glyph gutter").toBe(16);
    const barIcons = barButtons.map((button) => getComputedStyle(button).color);
    expect(new Set(barIcons.slice(-2)).size, "bar icons share one colour").toBe(1);
    expect(Math.round(rectOf(back).left) + 14, "back glyph gutter").toBe(16);
    const tabs = document.querySelector<HTMLElement>('nav[aria-label="Pull request tabs"]')!;
    expect(Math.round(rectOf(tabs.firstElementChild!).left), "tab gutter").toBe(16);
    expect(Math.round(width - rectOf(tabs.firstElementChild!).right), "tab right gutter").toBe(16);
    const tabWidths = [...tabs.querySelectorAll("button")].map((tab) => rectOf(tab).width);
    expect(Math.max(...tabWidths) - Math.min(...tabWidths), "equal tabs").toBeLessThan(1);
    const checkout = document.querySelector<HTMLElement>(
      '[aria-label="Copy checkout command"] code',
    );
    if (checkout !== null) {
      expectNotTruncated(checkout, "checkout command");
      expect(Math.round(rectOf(checkout).left), "checkout command gutter").toBe(16);
    }
    // The panel runs down to the tab bar instead of stopping short.
    const panel = document.querySelector<HTMLElement>('[data-preview-panel-maximized="true"]')!;
    const tabBar = document.querySelector<HTMLElement>("[data-phone-tab-bar]")!;
    expect(Math.round(rectOf(panel).bottom)).toBe(Math.round(rectOf(tabBar).top));
    const content = document.querySelector<HTMLElement>(
      '[data-right-panel-surface-content] [data-slot="swap-layer"][data-state="active"] > div > *',
    )!;
    // Compared by height: the panel's entrance animation offsets its top by a few pixels.
    expect(Math.round(rectOf(content).height), "detail fills the panel").toBe(
      Math.round(rectOf(panel).height),
    );
    expectPhoneLayout(`pull request detail at ${width}px`);
    // The open request outlives the mount, so close it for the next viewport.
    await userEvent.click(back);
    await vi.waitFor(
      () => expect(document.querySelector('[data-preview-panel-maximized="true"]')).toBeNull(),
      { timeout: 5_000 },
    );
    await screen.unmount();
  }
});

it("titles usage once, inside the gutter, with 44px controls", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    localStorage.removeItem("houston:usage-page-preferences:v1");
    const { screen } = await mountApp("/usage", width, height);
    await using _screen = screen;
    await waitForText("API-equivalent cost");

    const headings = [...document.querySelectorAll("h1")].filter(
      (heading) => heading.textContent === "Usage",
    );
    expect(headings, "one Usage title").toHaveLength(1);
    expect(headings[0]!.closest("[data-phone-page-bar]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Toggle main sidebar" }).elements()).toHaveLength(0);

    const period = document.querySelector<HTMLElement>('[aria-label="Usage period"]')!;
    const metric = document.querySelector<HTMLElement>('[aria-label="Usage metric"]')!;
    for (const group of [period, metric]) {
      expect(Math.round(rectOf(group).left), "segment left gutter").toBe(16);
      expect(Math.round(width - rectOf(group).right), "segment right gutter").toBe(16);
      for (const toggle of group.querySelectorAll("button")) expectTapHeight(toggle, "segment");
    }
    const card = document.querySelector<HTMLElement>("section")!;
    expectGutter(card, "usage card", width);
    // A card's text sits one card padding (16px + the 1px border) inside it, as in settings.
    const cost = card.firstElementChild as HTMLElement;
    expect(cost.textContent, "cost card").toContain("API-equivalent cost");
    const label = leafWithText(cost, "API-equivalent cost")!;
    expect(Math.round(rectOf(label).left - rectOf(cost).left), "card text inset").toBe(17);
    expectTapHeight(screen.getByRole("button", { name: "Refresh usage" }).element(), "refresh");
    expectPhoneLayout(`usage at ${width}px`);
    await screen.unmount();
  }
});

it("renders a missing thread inside the phone shell", async () => {
  using _environment = installMissingThreadEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/environment-render/missing-thread", width, height);
    await using _screen = screen;
    await waitForSelector("[data-layout-missing-thread]");
    // The thread bar stays, so back to the home is one tap away; a thread has no tab bar.
    expect(document.querySelector("[data-phone-thread-bar]")).not.toBeNull();
    expect(document.querySelector("[data-phone-tab-bar]")).toBeNull();
    expectEmptyState(
      document.querySelector<HTMLElement>("[data-layout-missing-thread]")!,
      `missing thread at ${width}px`,
      width,
    );
    const message = screen.getByText("This thread no longer exists").element();
    const detail = screen.getByText(/No thread with id missing-thread/).element();
    for (const text of [message, detail]) {
      expect(getComputedStyle(text).textWrap, "balanced text").toMatch(/balance/);
      expect(rectOf(text).left, "text gutter").toBeGreaterThanOrEqual(16);
      expect(width - rectOf(text).right, "text gutter").toBeGreaterThanOrEqual(16);
    }
    const close = screen.getByRole("button", { name: "Close tab" }).element();
    expectTapHeight(close, "Close tab");
    expectPhoneLayout(`missing thread at ${width}px`);
    await screen.unmount();
  }
});

it("returns to the home from a missing thread's Close tab", async () => {
  using _environment = installMissingThreadEnvironment();
  const { screen, router } = await mountApp("/environment-render/missing-thread", 390, 844);
  await using _screen = screen;
  await waitForSelector("[data-layout-missing-thread]");

  await userEvent.click(screen.getByRole("button", { name: "Close tab" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"), { timeout: 5_000 });
  await waitForSelector("[data-phone-home]");
});

const SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "connections",
  "devices",
  "access",
  "providers",
  "projects",
  "chat",
  "voice",
  "diffs",
  "keybindings",
  "snap-shot",
  "threads",
  "browser",
  "scheduled-tasks",
  "source-control",
  "worktrees",
  "task-sources",
  "secrets",
  "maintenance",
  "labs",
  "about",
  "archived",
] as const;

const GUTTER = 16;

/** The settings page bar: the 44px bar with a bottom border and a 44px back control on the 16px gutter. */
function expectSettingsBar(label: string, viewport: number) {
  const back = document.querySelector<HTMLElement>('[aria-label="Back to settings sections"]');
  expect(back, `${label}: back control`).not.toBeNull();
  const bar = back?.closest("header") ?? null;
  expect(bar, `${label}: bar`).not.toBeNull();
  const barRect = bar?.getBoundingClientRect();
  expect(barRect?.height, `${label}: bar height`).toBe(44);
  expect(
    parseFloat(getComputedStyle(bar as HTMLElement).borderBottomWidth),
    `${label}: border`,
  ).toBeGreaterThan(0);
  const rect = back?.getBoundingClientRect();
  expect(rect?.width ?? 0, `${label}: back width`).toBeGreaterThanOrEqual(44);
  expect(rect?.height ?? 0, `${label}: back height`).toBeGreaterThanOrEqual(44);
  // The 16px glyph is centred in the hit area, so its edge lands on the gutter.
  expect(Math.round((rect?.left ?? 0) + ((rect?.width ?? 0) - GUTTER) / 2), label).toBe(GUTTER);
  expect(viewport).toBeGreaterThan(0);
}

/** Cards, headings and notes share the 16px gutter; dividers inside a card are inset at both ends. */
function expectSettingsGutters(label: string, viewport: number) {
  const heading = document.querySelector<HTMLElement>("[data-settings-page-scroll] h1");
  expect(Math.round(heading?.getBoundingClientRect().left ?? -1), `${label}: heading`).toBe(GUTTER);
  const cards = document.querySelectorAll<HTMLElement>(
    '[data-settings-page-scroll] [data-slot="settings-group"]',
  );
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (rect.width === 0) continue;
    const nested = card.parentElement?.closest('[data-slot="settings-group"]') !== null;
    if (nested) continue;
    expect(Math.round(rect.left), `${label}: card left`).toBe(GUTTER);
    expect(Math.round(viewport - rect.right), `${label}: card right`).toBe(GUTTER);
    for (const row of Array.from(card.children).slice(1)) {
      const before = getComputedStyle(row, "::before");
      if (before.content === "none" || before.position !== "absolute") continue;
      expect({ left: before.left, right: before.right }, `${label}: divider inset`).toEqual({
        left: `${GUTTER}px`,
        right: `${GUTTER}px`,
      });
    }
  }
  for (const note of document.querySelectorAll<HTMLElement>(
    '[data-settings-page-scroll] [role="status"]',
  )) {
    if (note.closest('[data-slot="settings-group"]') !== null) continue;
    expect(Math.round(note.getBoundingClientRect().left), `${label}: note`).toBe(GUTTER);
  }
  for (const trigger of document.querySelectorAll<HTMLElement>(
    '[aria-label^="Project scope"], [aria-label^="Environment scope"]',
  )) {
    const icon = trigger.querySelector("svg");
    const text = trigger.querySelector("span");
    if (icon === null || text === null) continue;
    const gap = text.getBoundingClientRect().left - icon.getBoundingClientRect().right;
    expect(gap, `${label}: scope icon gap`).toBeGreaterThanOrEqual(4);
  }
}

async function auditSettingsPages({ width, height }: { width: number; height: number }) {
  for (const section of SETTINGS_SECTIONS) {
    const { screen } = await mountApp(`/settings/${section}`, width, height);
    await using _screen = screen;
    await waitForSelector("[data-settings-page-scroll]");
    await waitForText(SETTINGS_SECTION_LABELS[`/settings/${section}`]);
    expectPhoneLayout(`settings/${section}`);
    expectSettingsBar(`settings/${section}`, width);
    expectSettingsGutters(`settings/${section}`, width);
    await screen.unmount();
  }
}

it("keeps settings pages on a 390px phone screen", async () => {
  using _environment = installEnvironment();
  await auditSettingsPages({ width: 390, height: 844 });
});

it("keeps settings pages on a 320px phone screen", async () => {
  using _environment = installEnvironment();
  await auditSettingsPages({ width: 320, height: 640 });
});

async function openSettings(section: string, width: number, height: number) {
  const { screen } = await mountApp(`/settings/${section}`, width, height);
  await waitForSelector("[data-settings-page-scroll]");
  await waitForText(
    SETTINGS_SECTION_LABELS[`/settings/${section}` as keyof typeof SETTINGS_SECTION_LABELS],
  );
  return screen;
}

const maybeRectOf = (element: Element | null | undefined) => element?.getBoundingClientRect();
const fontSizeOf = (element: Element) => parseFloat(getComputedStyle(element).fontSize);

it("keeps controls and values aligned on settings pages", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    {
      await using screen = await openSettings("connections", width, height);
      const add = page.getByRole("button", { name: "Add environment" }).element();
      expect(
        add.closest('[data-slot="settings-group"]'),
        "Add environment sits in a card",
      ).not.toBeNull();
      expect(maybeRectOf(add)?.height ?? 0).toBeGreaterThanOrEqual(44);
      const restart = page.getByRole("button", { name: "Restart" }).element();
      expect(getComputedStyle(restart).borderTopWidth, "Restart is a bordered button").not.toBe(
        "0px",
      );
      void screen;
    }
    {
      await using _screen = await openSettings("labs", width, height);
      const intro = [...document.querySelectorAll("p")].find((node) =>
        node.textContent?.startsWith("Optional features"),
      );
      const description = document.querySelector("h1 + p");
      expect(fontSizeOf(intro as Element)).toBe(fontSizeOf(description as Element));
    }
    {
      await using _screen = await openSettings("appearance", width, height);
      const values = [
        ...document.querySelectorAll<HTMLElement>('span[aria-hidden="true"].tabular-nums'),
      ];
      expect(values.length).toBeGreaterThanOrEqual(2);
      expect(new Set(values.map((value) => Math.round(maybeRectOf(value)?.width ?? 0))).size).toBe(
        1,
      );
      for (const value of values) expect(value.textContent).toMatch(/%$/);
    }
    {
      await using _screen = await openSettings("voice", width, height);
      await waitForText("Microphone");
      const triggers = [
        ...document.querySelectorAll<HTMLElement>('[data-slot="select-trigger"]'),
      ].filter((trigger) => trigger.closest('[data-slot="settings-row"]') !== null);
      expect(triggers.length).toBeGreaterThanOrEqual(2);
      // The microphone select shares its line with the refresh button, so it ends before the rest.
      const rights = new Set(
        triggers
          .filter((trigger) => trigger.getAttribute("aria-label") !== "Microphone")
          .map((trigger) => Math.round(maybeRectOf(trigger)?.right ?? 0)),
      );
      const lefts = new Set(triggers.map((trigger) => Math.round(maybeRectOf(trigger)?.left ?? 0)));
      expect({ lefts: lefts.size, rights: rights.size }).toEqual({ lefts: 1, rights: 1 });
      expect(Math.round(width - ([...rights][0] ?? 0))).toBe(GUTTER * 2 + 1);
    }
    {
      await using _screen = await openSettings("threads", width, height);
      const sizes = new Set(
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-slot="settings-row"] button, [data-slot="settings-row"] [data-slot="select-trigger"]',
          ),
        ]
          .filter((control) => (control.textContent ?? "").trim() !== "")
          .map((control) => fontSizeOf(control)),
      );
      expect([...sizes].filter((size) => size > 14)).toEqual([]);
    }
    {
      await using _screen = await openSettings("task-sources", width, height);
      await waitForSelector("#task-sources-import");
      // The import card is one card, not a card inside a card.
      const inner = document.querySelectorAll<HTMLElement>(
        '#task-sources-import [data-slot="settings-group"] [data-slot="settings-group"]',
      );
      for (const group of inner) expect(getComputedStyle(group).borderTopWidth).toBe("0px");
    }
    {
      await using _screen = await openSettings("keybindings", width, height);
      const row = document.querySelector<HTMLElement>("tbody tr");
      const title = row?.querySelector("td:first-child *");
      const chip = row?.querySelector('button[aria-label^="Edit shortcut"] > *');
      expect(Math.round(maybeRectOf(chip)?.left ?? -1)).toBe(
        Math.round(maybeRectOf(title)?.left ?? -2),
      );
    }
    {
      await using _screen = await openSettings("devices", width, height);
      await waitForText("Local simulators");
      const description = [...document.querySelectorAll("p")].find((node) =>
        node.textContent?.startsWith("Simulators and emulators installed"),
      );
      expect(description, "Local simulators description").toBeDefined();
      expect((description as HTMLElement).scrollWidth).toBeLessThanOrEqual(
        (description as HTMLElement).clientWidth,
      );
      const title = description?.previousElementSibling?.querySelector("p");
      expect(Math.round(maybeRectOf(description)?.left ?? -1)).toBe(
        Math.round(maybeRectOf(title)?.left ?? -2),
      );
    }
  }
});

/**
 * Every phone control a settings page draws is a 44px tap target, except inline affordances:
 * the micro glyphs marked touch-exempt and the scope pickers set inside the page's sentence.
 */
const SETTINGS_CONTROL_SELECTOR = [
  '[data-slot="select-trigger"]',
  "button:not(.touch-exempt):not([role=switch]):not([role=checkbox])",
  '[data-slot="toggle"]',
  '[data-slot="input"]',
].join(",");

function shortControls(): string[] {
  const scroll = document.querySelector<HTMLElement>("[data-settings-page-scroll]");
  const found: string[] = [];
  for (const control of scroll?.querySelectorAll<HTMLElement>(SETTINGS_CONTROL_SELECTOR) ?? []) {
    const rect = control.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (control.closest("[inert], [hidden]") !== null) continue;
    if (rect.height < 43.5) {
      const name = control.getAttribute("aria-label") ?? (control.textContent ?? "").trim();
      found.push(`${name.slice(0, 40)} (${Math.round(rect.height)}px)`);
    }
  }
  return found;
}

const TAP_TARGET_SECTIONS = [
  "general",
  "chat",
  "browser",
  "diffs",
  "threads",
  "voice",
  "maintenance",
  "worktrees",
  "providers",
  "task-sources",
  "devices",
  "access",
  "keybindings",
] as const;

it("draws every settings control as a 44px tap target", async () => {
  using _environment = installEnvironment();
  const short: string[] = [];
  for (const { width, height } of PHONE_VIEWPORTS) {
    for (const section of TAP_TARGET_SECTIONS) {
      await using _screen = await openSettings(section, width, height);
      short.push(...shortControls().map((control) => `${section}@${width}: ${control}`));
    }
  }
  expect(short).toEqual([]);
});

/** The box of a control's own label text, ignoring the padding of the button around it. */
function textBoxOf(element: Element): DOMRect {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect();
}

const textElementStartingWith = (prefix: string) =>
  [...document.querySelectorAll<HTMLElement>("p, h2, h3")].find((node) =>
    node.textContent?.trim().startsWith(prefix),
  );

it("sits settings labels, swatches and trailing actions on the card insets", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const label = `at ${width}px`;
    {
      await using _screen = await openSettings("diffs", width, height);
      const swatches = document.querySelector<HTMLElement>('[aria-label="Diff colors"]');
      const rect = maybeRectOf(swatches);
      expect(rect?.width ?? 0, `diff swatches width ${label}`).toBeGreaterThanOrEqual(44);
      expect(rect?.height ?? 0, `diff swatches height ${label}`).toBeGreaterThanOrEqual(44);
    }
    {
      await using _screen = await openSettings("about", width, height);
      const view = page.getByRole("link", { name: "View", exact: true }).element();
      const text = document.querySelector<HTMLElement>(
        '[data-slot="settings-row"] h3, [data-slot="settings-row"] p',
      );
      expect(Math.round(textBoxOf(view).left), `About View ${label}`).toBe(
        Math.round(maybeRectOf(text)?.left ?? -1),
      );
    }
    {
      await using _screen = await openSettings("projects", width, height);
      const edit = [...document.querySelectorAll<HTMLElement>("button")].find((button) =>
        (button.textContent ?? "").startsWith("Edit"),
      );
      const description = textElementStartingWith("Commands a project can run");
      expect(edit, `Projects Edit ${label}`).toBeDefined();
      expect(Math.round(textBoxOf(edit as HTMLElement).left), `Projects Edit ${label}`).toBe(
        Math.round(maybeRectOf(description)?.left ?? -1),
      );
    }
    {
      await using _screen = await openSettings("scheduled-tasks", width, height);
      const add = page.getByRole("button", { name: "New task" }).element();
      expect(Math.round(width - textBoxOf(add).right), `+ New task ${label}`).toBe(GUTTER);
    }
    {
      await using _screen = await openSettings("providers", width, height);
      const refresh = page.getByRole("button", { name: "Refresh provider status" }).element();
      const glyph = refresh.querySelector("svg");
      expect(Math.round(width - (maybeRectOf(glyph)?.right ?? 0)), `refresh ${label}`).toBe(GUTTER);
    }
    {
      await using _screen = await openSettings("secrets", width, height);
      const intro = textElementStartingWith("Source control and task source tokens");
      expect(Math.round(maybeRectOf(intro)?.left ?? -1), `Secrets intro ${label}`).toBe(GUTTER);
      const notice =
        textElementStartingWith("Update Houston on") ??
        textElementStartingWith("Connect an environment");
      expect(notice, "notice present").toBeDefined();
      expect(fontSizeOf(notice as Element), `Secrets notice ${label}`).toBe(13);
    }
    {
      await using _screen = await openSettings("worktrees", width, height);
      const notice = textElementStartingWith("Update the selected environments");
      expect(notice, "notice present").toBeDefined();
      expect(fontSizeOf(notice as Element), `Worktrees notice ${label}`).toBe(13);
    }
    {
      await using _screen = await openSettings("devices", width, height);
      await waitForText("Local simulators");
      const title = textElementStartingWith("Local simulators");
      expect(fontSizeOf(title as Element), `Local simulators ${label}`).toBe(13);
    }
    {
      await using _screen = await openSettings("appearance", width, height);
      const scheme = textElementStartingWith("Color scheme");
      const theme = [...document.querySelectorAll<HTMLElement>("h2")].find(
        (node) => node.textContent === "Theme",
      );
      expect(scheme, `Color scheme heading ${label}`).toBeDefined();
      expect(fontSizeOf(scheme as Element), `Color scheme ${label}`).toBe(
        fontSizeOf(theme as Element),
      );
      expect(getComputedStyle(scheme as Element).fontWeight, `Color scheme weight ${label}`).toBe(
        getComputedStyle(theme as Element).fontWeight,
      );
    }
    {
      await using _screen = await openSettings("keybindings", width, height);
      const rows = [...document.querySelectorAll<HTMLElement>("tbody tr")].slice(1);
      expect(rows.length, `keybinding rows ${label}`).toBeGreaterThan(0);
      for (const row of rows) {
        expect(getComputedStyle(row).borderTopWidth, `row border ${label}`).toBe("0px");
        const before = getComputedStyle(row, "::before");
        expect({ left: before.left, right: before.right }, `row divider ${label}`).toEqual({
          left: `${GUTTER}px`,
          right: `${GUTTER}px`,
        });
      }
    }
  }
});

it("draws settings index labels in the primary foreground", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/settings/general", width, height);
    await using _screen = screen;
    await waitForSelector("[data-settings-page-scroll]");
    await userEvent.click(page.getByRole("button", { name: "Back to settings sections" }));
    await waitForSelector('[aria-label="Settings sections"]');
    const row = document.querySelector<HTMLElement>('[data-settings-section="/settings/general"]');
    const header = document.querySelector<HTMLElement>('[role="group"] h3');
    expect(row, "index row").not.toBeNull();
    expect(header, "index section header").not.toBeNull();
    expect(getComputedStyle(row as HTMLElement).color).not.toBe(
      getComputedStyle(header as HTMLElement).color,
    );
  }
});

it("lists settings sections as a page and returns to the chosen one", async () => {
  using _environment = installEnvironment();
  for (const { width, height } of PHONE_VIEWPORTS) {
    const { screen } = await mountApp("/settings/general", width, height);
    await using _screen = screen;
    await waitForText("Project grouping");

    await userEvent.click(page.getByRole("button", { name: "Back to settings sections" }));
    await waitForSelector('[aria-label="Settings sections"]');
    // The tab bar leaves settings; the list has no Back row, no key hints and no open page.
    expect(page.getByRole("button", { name: /^Back$/ }).elements()).toHaveLength(0);
    const nav = document.querySelector<HTMLElement>('[role="tree"]')?.closest("nav") ?? null;
    expect(nav?.querySelector("kbd")).toBeNull();
    expect(document.querySelector('[role="treeitem"][aria-selected="true"]')).toBeNull();
    const bar = nav?.firstElementChild as HTMLElement | null;
    expect(bar?.getBoundingClientRect().height).toBe(44);
    const row = page.getByRole("treeitem", { name: "General" }).element();
    expect(Math.round(row.getBoundingClientRect().left)).toBe(0);
    const rowIcon = row.querySelector("svg");
    expect(Math.round(rowIcon?.getBoundingClientRect().left ?? -1)).toBe(GUTTER);
    const searchIcon = document
      .querySelector<HTMLElement>('input[type="search"]')
      ?.closest("div.flex")
      ?.querySelector("svg");
    expect(Math.round(searchIcon?.getBoundingClientRect().left ?? -1)).toBe(GUTTER);
    expectPhoneLayout("settings sections");
    expect(
      page.getByRole("treeitem", { name: "Appearance" }).element().getBoundingClientRect().height,
    ).toBeGreaterThanOrEqual(44);

    await userEvent.click(page.getByRole("treeitem", { name: "Appearance" }));
    await vi.waitFor(
      () => expect(document.body.textContent).toContain("Theme, contrast, chat width and motion."),
      { timeout: 10_000 },
    );
    expectPhoneLayout("settings/appearance after choosing it");
    await screen.unmount();
  }
});

it("keeps the desktop layout at 1024px", async () => {
  using _environment = installEnvironment();
  await page.viewport(1024, 900);
  {
    const { screen } = await mountApp("/pull-requests", 1024, 900);
    await using _screen = screen;
    await waitForSelector("[data-pull-request-key]");
    await userEvent.click(screen.getByRole("button", { name: /A pull request title long enough/ }));
    await waitForSelector('[data-preview-panel-maximized="false"]');
    const list = document.querySelector<HTMLElement>('[data-workspace-area="pull-requests"]');
    expect(list?.getBoundingClientRect().width ?? 0).toBeGreaterThan(0);
    expect(document.querySelector("[data-pull-request-key]")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Back to this thread's pull requests" }).elements(),
    ).toHaveLength(0);
  }

  {
    const { screen } = await mountApp("/usage", 1024, 900);
    await using _screen = screen;
    await waitForText("API-equivalent cost");
    expect(document.querySelector('ul[aria-label="Usage by model"]')).toBeNull();
    expect(document.querySelector("table")).not.toBeNull();
  }

  {
    const { screen } = await mountApp("/settings/general", 1024, 900);
    await using _screen = screen;
    await waitForText("Project grouping");
    const nav = document.querySelector<HTMLElement>('[aria-label="Settings sections"]');
    expect(nav?.closest("nav")?.getBoundingClientRect().width).toBe(240);
    expect(page.getByRole("button", { name: "Back to settings sections" }).elements()).toHaveLength(
      0,
    );
  }
});
