import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { FULL_ROW_SETTINGS } from "../../../test/classicRowLayout";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ThreadCard } from "./ThreadCard";
import type { SidebarProviderEntry } from "./SidebarProviderStack";
import { resolveSidebarRowLayout } from "../../threads/sidebarRowLayout";
import { SidebarRowPreviewContext } from "./sidebarRowLayoutContext";

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => []) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "env-1") as never,
  useEnvironmentMachines: (() => new Map()) as never,
}));

vi.mock(import("../../hooks/useSupportsMultiplePullRequests"), () => ({
  useSupportsMultiplePullRequests: () => false,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProject: (() => null) as never,
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
}));

const pullRequest = {
  number: 88,
  url: "https://github.com/acme/app/pull/88",
  linkedAt: "2026-01-01T00:00:00.000Z",
  snapshot: {
    state: "open",
    isDraft: false,
    title: "Ship it",
    updatedAt: "2026-01-02T00:00:00.000Z",
    checksState: null,
  },
};

function thread(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    id: "thread-a",
    environmentId: "env-1",
    projectId: "project-1",
    title: "Layout thread",
    branch: "feat/layout",
    worktreePath: null,
    pullRequests: [pullRequest],
    branchPullRequest: null,
    issues: [],
    tags: ["alpha"],
    providerInstanceId: "claude",
    providerInstanceHistory: [],
    modelSelection: { instanceId: "claude", model: "fixture" },
    snoozedUntil: null,
    settledOverride: null,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    autoSettleDisabledAt: null,
    lastVisitedAt: null,
    unsettledAt: null,
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: "thread-a",
      sideChat: false,
    },
    ...overrides,
  } as EnvironmentThreadShell;
}

/** Composed fixture: the provider entry a thread's `providerInstanceId` resolves to. */
const PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map([
  [
    "claude",
    {
      instanceId: "claude",
      driverKind: "claudeAgent",
      enabled: true,
      displayName: "Claude",
      accentColor: undefined,
      acpRegistryAgentId: undefined,
      acpRegistryIconUrl: undefined,
      models: [],
    } as unknown as SidebarProviderEntry,
  ],
]);

function card(
  value: EnvironmentThreadShell,
  runningSubagents = 0,
  providerEntries: ReadonlyMap<string, SidebarProviderEntry> = PROVIDER_ENTRIES,
  projectsDiffer = true,
) {
  return (
    <TooltipProvider delay={0}>
      <ThreadCard
        workspaceId="ws-a"
        thread={value}
        query=""
        providerEntries={providerEntries}
        nowIso="2026-01-01T00:00:00.000Z"
        focused={false}
        selected={false}
        dragging={false}
        projectTitle="Houston"
        projectsDiffer={projectsDiffer}
        runningSubagents={runningSubagents}
        onOpen={() => {}}
        onSelect={() => {}}
        onClose={() => {}}
        onHold={() => {}}
        onPickHoldTime={async () => null}
        onRename={() => {}}
        onSetAutoClose={() => {}}
        onDropOnThread={() => {}}
      />
    </TooltipProvider>
  );
}

const MARKERS: ReadonlyArray<readonly [string, string]> = [
  ["[data-thread-project]", "project"],
  ["[data-thread-time]", "time"],
  ["[data-card-open]", "title"],
  ["[data-thread-branch]", "branch"],
  ["[data-thread-tag]", "tag"],
  ["[data-thread-remote]", "environment"],
  ["[data-thread-pr-slot]", "pullRequest"],
  ["[data-thread-provider-mark]", "provider"],
  ["[data-thread-issues]", "issues"],
];

/** The markers of a line, in DOM order. */
function lineOrder(container: HTMLElement, line: "top" | "middle" | "bottom"): string[] {
  const root = container.querySelector(`[data-thread-line="${line}"]`);
  if (root === null) return [];
  const selector = MARKERS.map(([css]) => css).join(",");
  return [...root.querySelectorAll(selector)].map(
    (element) => MARKERS.find(([css]) => element.matches(css))![1],
  );
}

function useLayout(sidebarRowLayout: Record<string, ReadonlyArray<string>>) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout });
}

__setClientSettingsForTests(FULL_ROW_SETTINGS);

describe("ThreadCard layout", () => {
  it("leads the default card with its title and keeps the facts on one line under it", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    await using screen = await render(card(thread()));
    expect(lineOrder(screen.container, "top")).toEqual(["title"]);
    expect(lineOrder(screen.container, "bottom")).toEqual([
      "project",
      "pullRequest",
      "branch",
      "time",
    ]);
    expect(screen.container.querySelector("[data-thread-title-line]")).toBeNull();
  });

  it("names the project under mixed only where the rows around it differ in project", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    await using alone = await render(card(thread(), 0, PROVIDER_ENTRIES, false));
    expect(alone.container.querySelector("[data-thread-project]")).toBeNull();
    await using mixed = await render(card(thread(), 0, PROVIDER_ENTRIES, true));
    expect(mixed.container.querySelector("[data-thread-project]")).not.toBeNull();
  });

  it("redraws a row when a neighbour from another project joins it", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const value = thread();
    const screen = await render(card(value, 0, PROVIDER_ENTRIES, false));
    await screen.rerender(card(value, 0, PROVIDER_ENTRIES, true));
    expect(screen.container.querySelector("[data-thread-project]")).not.toBeNull();
    await screen.unmount();
  });

  it("moves an item to the line it was dragged to and drops a hidden one", async () => {
    useLayout({
      top: ["projectName", "spacer", "tags", "time"],
      middle: ["title"],
      bottom: ["branch:wide", "spacer", "pullRequest", "agents"],
      hidden: ["issues", "terminals", "subagents", "environment"],
      keep: ["middle", "bottom"],
    });
    await using screen = await render(card(thread()));
    expect(lineOrder(screen.container, "top")).toEqual(["project", "tag", "time"]);
    expect(lineOrder(screen.container, "bottom")).toEqual(["branch", "pullRequest", "provider"]);

    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["tags", "spacer", "agents"],
      hidden: ["branch", "pullRequest"],
      keep: ["middle", "bottom"],
    });
    await using hidden = await render(card(thread()));
    expect(hidden.container.querySelector("[data-thread-branch]")).toBeNull();
    expect(hidden.container.querySelector("[data-thread-pr-slot]")).toBeNull();
    expect(lineOrder(hidden.container, "bottom")).toEqual(["tag", "provider"]);
  });

  it.each([
    ["sidebarRowShowBranch", "[data-thread-branch]"],
    ["sidebarRowShowPullRequest", "[data-thread-pr-slot]"],
  ] as const)(
    "hides the item the retired %s setting turned off while no layout is stored",
    async (key, selector) => {
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, [key]: false });
      await using screen = await render(card(thread()));
      expect(screen.container.querySelector(selector)).toBeNull();
    },
  );

  it("hides running subagents under the retired setting, and shows them once a layout is stored", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowShowSubagents: false });
    await using off = await render(card(thread(), 2));
    expect(off.container.querySelector('[aria-label="2 subagents running"]')).toBeNull();
    await off[Symbol.asyncDispose]();

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowShowSubagents: false,
      sidebarRowLayout: {
        top: ["projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["subagents", "spacer", "agents"],
        hidden: [],
        keep: ["middle", "bottom"],
      },
    });
    await using stored = await render(card(thread(), 2));
    await expect.element(stored.getByRole("img", { name: "2 subagents running" })).toBeVisible();
  });

  it("keeps the time, status and hover actions together wherever the time is", async () => {
    useLayout({
      top: ["projectName"],
      middle: ["title"],
      bottom: ["branch", "spacer", "time"],
      hidden: [],
      keep: [],
    });
    await using screen = await render(card(thread()));
    const bottom = screen.container.querySelector('[data-thread-line="bottom"]')!;
    expect(bottom.querySelector("[data-thread-time]")).not.toBeNull();
    expect(bottom.querySelector('[aria-label="Close thread"]')).not.toBeNull();
    expect(bottom.querySelector('[aria-label^="Thread actions for"]')).not.toBeNull();
    const top = screen.container.querySelector('[data-thread-line="top"]')!;
    expect(top.querySelector("[data-thread-time]")).toBeNull();
    expect(top.querySelector('[aria-label="Close thread"]')).toBeNull();
  });

  it("keeps the status and hover actions at the end of the top line while the time is hidden", async () => {
    useLayout({
      top: ["projectName"],
      middle: ["title"],
      bottom: ["branch", "spacer", "agents"],
      hidden: ["time"],
      keep: [],
    });
    await using screen = await render(card(thread()));
    const top = screen.container.querySelector('[data-thread-line="top"]')!;
    expect(top.querySelector('[aria-label="Close thread"]')).not.toBeNull();
    expect(top.lastElementChild?.querySelector('[aria-label="Close thread"]')).not.toBeNull();
  });

  it("folds a line with nothing to show under Fit each thread and keeps it under Same height", async () => {
    const bare = thread({ branch: null, tags: [], pullRequests: [] });
    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["branch", "tags", "pullRequest", "spacer", "agents"],
      hidden: [],
      keep: [],
    });
    await using fit = await render(card(bare));
    expect(fit.container.querySelector('[data-thread-line="bottom"]')).toBeNull();
    // The provider follows the title when its own line folds.
    expect(lineOrder(fit.container, "middle")).toEqual(["title", "provider"]);
    const fitHeight = fit.container
      .querySelector("[data-thread-row]")!
      .getBoundingClientRect().height;
    await fit[Symbol.asyncDispose]();

    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["branch", "tags", "pullRequest", "spacer", "agents"],
      hidden: [],
      keep: ["middle", "bottom"],
    });
    await using same = await render(card(bare));
    expect(same.container.querySelector('[data-thread-line="bottom"]')).not.toBeNull();
    // A folded line gives its height back; cards of one height keep three lines' worth.
    const sameHeight = same.container
      .querySelector("[data-thread-row]")!
      .getBoundingClientRect().height;
    expect(sameHeight).toBe(76);
    expect(fitHeight).toBeLessThan(sameHeight);
  });

  it("lets a long title wrap in the form the layout stores", async () => {
    const long = "A very long thread title ".repeat(8).trim();
    await page.viewport(1024, 768);
    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title:wrap"],
      bottom: ["agents"],
      hidden: [],
      keep: [],
    });
    await using wrapped = await render(card(thread({ title: long })));
    const wrappedTitle = wrapped.container.querySelector<HTMLElement>("[data-card-open]")!;
    await wrapped[Symbol.asyncDispose]();
    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title:truncate"],
      bottom: [],
      hidden: [],
      keep: [],
    });
    await using truncated = await render(card(thread({ title: long })));
    const truncatedTitle = truncated.container.querySelector<HTMLElement>("[data-card-open]")!;
    expect(truncatedTitle.getBoundingClientRect().height).toBeLessThan(
      wrappedTitle.getBoundingClientRect().height || Number.POSITIVE_INFINITY,
    );
  });

  it("shows linked issues as a count and the environment as its name when the layout asks", async () => {
    const layout = resolveSidebarRowLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["issues", "environment:wide", "spacer", "agents"],
      hidden: [],
      keep: [],
    });
    const linked = thread({ issues: [{ displayKey: "#1" }, { displayKey: "#2" }] as never });
    await using screen = await render(
      <SidebarRowPreviewContext.Provider
        value={{
          layout,
          environmentInfo: () => ({
            remote: false,
            multiple: true,
            label: "Studio Mac",
            machine: "laptop",
          }),
        }}
      >
        {card(linked)}
      </SidebarRowPreviewContext.Provider>,
    );
    await expect.element(screen.getByRole("img", { name: "2 linked issues" })).toBeVisible();
    await expect.element(screen.getByText("Studio Mac")).toBeVisible();
  });

  it("leaves no empty provider slot when the item is hidden or the provider is unknown", async () => {
    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["branch", "spacer"],
      hidden: ["agents"],
      keep: [],
    });
    await using hidden = await render(card(thread()));
    expect(hidden.container.querySelector("[data-thread-provider-mark]")).toBeNull();
    await hidden[Symbol.asyncDispose]();

    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["branch", "spacer", "agents"],
      hidden: [],
      keep: [],
    });
    await using unknown = await render(card(thread(), 0, new Map()));
    expect(unknown.container.querySelector("[data-thread-provider-mark]")).toBeNull();
  });

  it("keeps provider marks in one column whatever else the bottom line carries", async () => {
    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["branch", "tags", "spacer", "agents"],
      hidden: ["pullRequest", "issues", "terminals", "subagents", "environment"],
      keep: ["middle", "bottom"],
    });
    await page.viewport(1024, 768);
    await using screen = await render(
      <div style={{ width: 280 }}>
        {card(thread({ id: "thread-a" } as never))}
        {card(thread({ id: "thread-b", tags: [], pullRequests: [] } as never))}
      </div>,
    );
    const marks = [...screen.container.querySelectorAll("[data-thread-provider-mark]")];
    expect(marks).toHaveLength(2);
    expect(marks[0]!.getBoundingClientRect().right).toBeCloseTo(
      marks[1]!.getBoundingClientRect().right,
      1,
    );
    expect(marks[0]!.getBoundingClientRect().width).toBeGreaterThan(0);
  });

  it.each([
    ["Same height", ["middle", "bottom"]],
    ["Fit each thread", []],
  ])("keeps the gap between cards when a title wraps (%s)", async (_mode, keep) => {
    const long = "A very long thread title that wraps onto a second and a third line ".repeat(2);
    useLayout({
      top: ["projectName", "spacer", "time"],
      middle: ["title:wrap"],
      bottom: ["branch", "spacer", "agents"],
      hidden: [],
      keep,
    });
    await page.viewport(1024, 768);
    await using screen = await render(
      <div style={{ width: 280, display: "flex", flexDirection: "column", gap: 2 }}>
        {card(thread({ id: "thread-a", title: "Short" } as never))}
        {card(thread({ id: "thread-b", title: long } as never))}
        {card(thread({ id: "thread-c", title: "Short again" } as never))}
        {card(thread({ id: "thread-d", title: long } as never))}
        {card(thread({ id: "thread-e", title: "Last" } as never))}
      </div>,
    );
    const rows = [...screen.container.querySelectorAll<HTMLElement>("[data-thread-row]")].map(
      (row) => row.getBoundingClientRect(),
    );
    expect(rows).toHaveLength(5);
    const gaps = rows.slice(1).map((rect, index) => rect.top - rows[index]!.bottom);
    for (const gap of gaps) expect(gap).toBeCloseTo(2, 1);
    expect(rows[1]!.height).toBeGreaterThan(rows[0]!.height);
    // Every card keeps its outer padding: its content never spills past the card's own box.
    for (const row of screen.container.querySelectorAll<HTMLElement>("[data-thread-row]")) {
      const frame = row.getBoundingClientRect();
      const lines = row.querySelectorAll<HTMLElement>("[data-thread-line]");
      const first = lines[0]!.getBoundingClientRect();
      const last = lines[lines.length - 1]!.getBoundingClientRect();
      expect(first.top - frame.top).toBeGreaterThanOrEqual(7);
      expect(frame.bottom - last.bottom).toBeGreaterThanOrEqual(7);
    }
  });
});
