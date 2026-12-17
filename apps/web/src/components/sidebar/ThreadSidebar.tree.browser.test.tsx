import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { ThreadId } from "@houston-app/contracts";

import { render } from "../../../test/render";
import { clearThreadSelection } from "../../threads/sidebarModel";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarWorkspaceGroup } from "./ThreadSidebar";
import type { SidebarWorkspaceSection } from "./sidebarWorkspaceSections";

vi.mock("../../commandPaletteBus", () => ({
  openCommandPalette: () => {},
  isCommandPaletteOpen: () => false,
}));
vi.mock("../AddProjectDialog", () => ({ openAddProjectDialog: () => {} }));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => []) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "env-1") as never,
  useEnvironmentMachines: (() => new Map()) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
}));

function thread(id: string, overrides: Partial<EnvironmentThreadShell> = {}) {
  return {
    id,
    environmentId: "env-1",
    projectId: "project-1",
    title: id,
    branch: "main",
    pullRequests: [],
    branchPullRequest: null,
    providerInstanceId: "claude",
    snoozedUntil: null,
    settledOverride: null,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    autoSettleDisabledAt: null,
    lastVisitedAt: null,
    unsettledAt: null,
    tags: [],
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: ThreadId.make(id),
      sideChat: false,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

function section(
  id: string,
  threads: EnvironmentThreadShell[],
  overrides: Partial<SidebarWorkspaceSection> = {},
): SidebarWorkspaceSection {
  return {
    workspaceId: id,
    name: id,
    pinned: false,
    hidden: false,
    empty: threads.length === 0,
    threads,
    needsYouThreads: [],
    ...overrides,
  };
}

function groupProps(
  value: SidebarWorkspaceSection,
  overrides: Partial<ComponentProps<typeof SidebarWorkspaceGroup>> = {},
): ComponentProps<typeof SidebarWorkspaceGroup> {
  return {
    section: value,
    query: "",
    open: false,
    collapsed: false,
    onToggleCollapsed: () => {},
    previousWorkspaceId: null,
    nextWorkspaceId: null,
    hiddenWorkspaces: [],
    moveTargetsSignature: "",
    focusedThreadKey: null,
    providerEntriesByEnvironment: new Map(),
    projectTitleOf: () => "Houston",
    nowIso: "2026-01-01T00:00:00.000Z",
    selection: clearThreadSelection(),
    runningSubagents: new Map(),
    dragging: null,
    reorder: { drag: null, begin: () => {} },
    onOpenThread: () => {},
    onSelectThread: () => {},
    onCloseThread: () => {},
    onHoldThread: () => {},
    onPickHoldTime: async () => null,
    onDropOnWorkspace: () => {},
    onCreateWorkspace: () => {},
    onCreateThread: () => {},
    onRenameThread: () => {},
    onSetAutoClose: () => {},
    workspaceMoveFor: () => undefined,
    ...overrides,
  };
}

const needsYou = (id = "asks") => thread(id, { hasPendingUserInput: true });
const rect = (element: Element) => element.getBoundingClientRect();
const rails = [280, 240] as const;

function tree(
  values: ReadonlyArray<{
    value: SidebarWorkspaceSection;
    overrides?: Partial<ComponentProps<typeof SidebarWorkspaceGroup>>;
  }>,
  width = 280,
) {
  return (
    <TooltipProvider delay={0}>
      <div style={{ width }} className="flex flex-col gap-px">
        {values.map(({ value, overrides }) => (
          <SidebarWorkspaceGroup key={value.workspaceId} {...groupProps(value, overrides)} />
        ))}
      </div>
    </TooltipProvider>
  );
}

const workspaceRow = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-workspace-key="${id}"] [data-workspace-heading-row]`)!;
const cardsOf = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-workspace-key="${id}"] [data-workspace-guide]`);

describe("sidebar tree: workspace row", () => {
  it("is a 28px regular muted row with a chevron that stays put, and the workspace on screen takes primary ink", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([
        { value: section("w1", [thread("a")]), overrides: { open: true } },
        { value: section("w2", [thread("b")]) },
      ]),
    );
    const onScreen = workspaceRow(screen.container, "w1");
    const other = workspaceRow(screen.container, "w2");
    expect(rect(onScreen).height).toBe(28);
    const name = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-workspace-name]")!;
    expect(getComputedStyle(name(other)).fontSize).toBe("12px");
    expect(Number(getComputedStyle(name(other)).fontWeight)).toBe(400);
    expect(getComputedStyle(name(onScreen)).color).not.toBe(getComputedStyle(name(other)).color);
    const chevron = other.querySelector<HTMLElement>("[data-workspace-chevron-box]")!;
    expect(rect(chevron).width).toBe(14);
  });

  it("keeps primary ink on the workspace on screen while it is collapsed", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([
        { value: section("w1", [thread("a")]), overrides: { open: true, collapsed: true } },
        { value: section("w2", [thread("b")]), overrides: { collapsed: true } },
      ]),
    );
    const name = (id: string) =>
      workspaceRow(screen.container, id).querySelector<HTMLElement>("[data-workspace-name]")!;
    expect(getComputedStyle(name("w1")).color).not.toBe(getComputedStyle(name("w2")).color);
  });

  it("shows only the needs-you dot while collapsed, without a count or empty label", async () => {
    await page.viewport(1440, 900);
    const busy = section("w1", [thread("a"), needsYou()]);
    const empty = section("w2", []);
    await using screen = await render(
      tree([{ value: busy, overrides: { collapsed: true } }, { value: empty }]),
    );
    const collapsed = workspaceRow(screen.container, "w1");
    expect(collapsed.querySelector("[data-heading-count]")).toBeNull();
    const dot = collapsed.querySelector<HTMLElement>("[data-needs-you-dot]")!;
    expect(dot).not.toBeNull();
    expect(rect(dot).right).toBeCloseTo(rect(collapsed).right - 8, 0);

    const emptyRow = workspaceRow(screen.container, "w2");
    expect(emptyRow.querySelector("[data-heading-trailing]")).toBeNull();
    expect(emptyRow.textContent).not.toContain("empty");

    await screen.rerender(tree([{ value: busy }, { value: empty }]));
    expect(workspaceRow(screen.container, "w1").querySelector("[data-heading-count]")).toBeNull();
    expect(workspaceRow(screen.container, "w1").querySelector("[data-needs-you-dot]")).toBeNull();
  });
});

describe("sidebar tree: guides and alignment", () => {
  it("hangs a workspace's cards from a guide line under the chevron's centre", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([{ value: section("w1", [thread("a"), thread("b")]), overrides: { open: true } }]),
    );
    const cards = cardsOf(screen.container, "w1")!;
    const [first, last] = screen.container.querySelectorAll<HTMLElement>("[data-workspace-rail]");
    const chevron = workspaceRow(screen.container, "w1").querySelector<HTMLElement>(
      "[data-workspace-chevron-box]",
    )!;
    const chevronCentre = rect(chevron).left + rect(chevron).width / 2;
    // The 1px line ends on the chevron's centre.
    expect(rect(first!).left + 1).toBeCloseTo(chevronCentre, 0);
    expect(rect(first!).left).toBeCloseTo(rect(cards).left, 0);
    const card = screen.container.querySelector<HTMLElement>("[data-thread-key]")!;
    expect(rect(card).left - rect(cards).left).toBeCloseTo(7, 0);
    expect(rect(card).height).toBe(76);
    // The line starts under the heading and runs unbroken into the next card's branch.
    expect(rect(first!).top).toBeCloseTo(rect(cards).top, 0);
    expect(rect(last!).top).toBeLessThanOrEqual(rect(first!).bottom);
    // Only the last card's branch ends the line.
    expect(first!.children).toHaveLength(2);
    expect(last!.children).toHaveLength(1);
  });

  it("bends each branch into the middle of its card, on the default layout's title line", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([{ value: section("w1", [thread("a"), thread("b")]), overrides: { open: true } }]),
    );
    for (const title of ["a", "b"]) {
      const card = screen.container.querySelector<HTMLElement>(`[data-thread-key$="${title}"]`)!;
      const branch = card.closest<HTMLElement>("[data-workspace-branch]")!;
      const elbow = branch.querySelector<HTMLElement>("[data-workspace-elbow]")!;
      const titleText = [...card.querySelectorAll<HTMLElement>("button")].find(
        (button) => button.textContent === title,
      )!;
      const titleMiddle = rect(titleText).top + rect(titleText).height / 2;
      expect(Math.abs(rect(elbow).bottom - titleMiddle)).toBeLessThanOrEqual(1.5);
      expect(rect(elbow).bottom).toBeCloseTo(rect(card).top + rect(card).height / 2, 0);
      expect(rect(elbow).right).toBeCloseTo(rect(card).left, 0);
    }
  });

  it("draws a placeholder icon for a Lucide name this build does not have", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([
        {
          value: section("made-up", [thread("a")], {
            icon: { kind: "lucide", name: "not-a-real-icon", color: "red" },
          }),
        },
      ]),
    );
    await expect
      .poll(() =>
        screen.container.querySelector(`[data-workspace-key="made-up"] [data-workspace-icon] svg`),
      )
      .not.toBeNull();
  });

  it("draws a monogram and emoji while keeping the guide line neutral", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([
        {
          value: section("mono", [thread("a")], {
            icon: { kind: "monogram", text: "CD", color: "amber" },
          }),
        },
        { value: section("emoji", [thread("b")], { icon: { kind: "emoji", emoji: "🚀" } }) },
      ]),
    );
    const within = (id: string, selector: string) =>
      screen.container.querySelector<HTMLElement>(`[data-workspace-key="${id}"] ${selector}`)!;
    expect(within("mono", "[data-workspace-icon] text").textContent).toBe("CD");
    expect(within("mono", "[data-workspace-icon] svg").getAttribute("class")).toContain(
      "--workspace-amber",
    );
    expect(within("mono", "[data-workspace-rail]").className).toContain("text-sidebar-foreground");
    expect(within("emoji", "[data-workspace-icon]").textContent).toBe("🚀");
    expect(within("emoji", "[data-workspace-rail]").className).toContain("text-sidebar-foreground");
  });

  it("keeps the guide line neutral and concentrates the icon color in its badge, updating immediately when changed", async () => {
    await page.viewport(1440, 900);
    const plain = section("plain", [thread("a")]);
    const colored = section("colored", [thread("b")], {
      icon: { kind: "lucide", name: "rocket", color: "violet" },
    });
    await using screen = await render(
      tree([{ value: plain, overrides: { open: true } }, { value: colored }]),
    );
    const railOf = (id: string) =>
      screen.container.querySelector<HTMLElement>(
        `[data-workspace-key="${id}"] [data-workspace-rail]`,
      )!;
    expect(railOf("plain").className).toContain("text-sidebar-foreground");
    expect(railOf("plain").className).toContain("opacity-40");
    expect(railOf("colored").className).toContain("text-sidebar-foreground");
    expect(railOf("colored").className).toContain("opacity-20");
    const badge = screen.container.querySelector<HTMLElement>(
      `[data-workspace-key="colored"] [data-workspace-icon] > span`,
    )!;
    expect(badge.className).toContain("--workspace-violet");
    await expect
      .poll(() =>
        screen.container.querySelector(`[data-workspace-key="colored"] [data-workspace-icon] svg`),
      )
      .not.toBeNull();
    expect(
      screen.container.querySelector(`[data-workspace-key="plain"] [data-workspace-icon]`),
    ).toBeNull();

    // Regression: memoized SidebarWorkspaceGroup must repaint immediately when only `section.icon` changes.
    await screen.rerender(
      tree([
        { value: plain, overrides: { open: true } },
        {
          value: { ...colored, icon: { kind: "lucide", name: "rocket", color: "teal" } },
        },
      ]),
    );
    expect(
      screen.container.querySelector<HTMLElement>(
        `[data-workspace-key="colored"] [data-workspace-icon] > span`,
      )!.className,
    ).toContain("--workspace-teal");
  });

  it("keeps a card's right edge on the heading row's, at every rail width", async () => {
    await page.viewport(1440, 900);
    for (const width of rails) {
      await using screen = await render(
        tree([{ value: section("w1", [thread("a")]), overrides: { open: true } }], width),
      );
      const card = screen.container.querySelector<HTMLElement>("[data-thread-key]")!;
      const row = workspaceRow(screen.container, "w1");
      expect(rect(card).right).toBeCloseTo(rect(row).right, 0);
      expect(rect(card).left).toBeGreaterThan(rect(row).left);
    }
  });

  it("leaves 7px between a workspace's last card and the next workspace row, and 3px between collapsed ones (2px margin plus the rail's 1px gap)", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([
        { value: section("w1", [thread("a")]), overrides: { open: true } },
        { value: section("w2", [thread("b")]), overrides: { collapsed: true } },
        { value: section("w3", [thread("c")]), overrides: { collapsed: true } },
      ]),
    );
    const card = screen.container.querySelector<HTMLElement>("[data-thread-key]")!;
    const afterCards = rect(workspaceRow(screen.container, "w2")).top - rect(card).bottom;
    const betweenBare =
      rect(workspaceRow(screen.container, "w3")).top -
      rect(workspaceRow(screen.container, "w2")).bottom;
    expect(afterCards).toBeCloseTo(7, 0);
    expect(betweenBare).toBeCloseTo(3, 0);
  });
});

describe("sidebar tree: hover and focus", () => {
  it("keeps the workspace actions on the row's right edge, shown on hover by opacity", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([{ value: section("w1", [thread("a")]), overrides: { open: true } }]),
    );
    const row = workspaceRow(screen.container, "w1");
    const more = row.querySelector<HTMLElement>('[aria-label^="Workspace actions"]')!;
    expect(getComputedStyle(more).opacity).toBe("0");
    expect(getComputedStyle(more).display).not.toBe("none");
    await userEvent.hover(row);
    await expect.poll(() => getComputedStyle(more).opacity).toBe("1");
    expect(rect(more).right).toBeLessThanOrEqual(rect(row).right + 0.5);
  });

  it("hides the collapsed needs-you dot while the actions are shown, without toggling display", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(
      tree([{ value: section("w1", [needsYou()]), overrides: { collapsed: true } }]),
    );
    const row = workspaceRow(screen.container, "w1");
    const trailing = row.querySelector<HTMLElement>("[data-heading-trailing]")!;
    expect(getComputedStyle(trailing).opacity).toBe("1");
    await userEvent.hover(row);
    await expect.poll(() => getComputedStyle(trailing).opacity).toBe("0");
    expect(getComputedStyle(trailing).display).not.toBe("none");
  });

  it("draws keyboard focus as the inset ring on the row's button", async () => {
    await page.viewport(1440, 900);
    await using _screen = await render(tree([{ value: section("w1", [thread("a")]) }]));
    await userEvent.tab();
    const focused = document.activeElement as HTMLElement;
    expect(focused.matches("[data-sidebar-row]")).toBe(true);
    expect(getComputedStyle(focused).boxShadow).toContain("inset");
  });
});
