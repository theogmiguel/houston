import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { buildLayout } from "./layoutFixtures";
import { findLayoutTab, type LayoutTab } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import { LayoutPaneTabBar, type LayoutTabLabel } from "./PaneTabBar";

const label = (tab: LayoutTab): LayoutTabLabel => ({
  title: tab.id,
  tooltip: `Thread ${tab.id}`,
});

/** Puts a layout in the store for one test and empties the store when the test ends. */
function openLayout(shape: string[][][][]): Disposable {
  useLayoutStore.getState().reset();
  useLayoutStore.getState().setLayoutFromServer(buildLayout(shape));
  return { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
}

function BarOf({
  paneId = "w0c0p0",
  placement = "pane",
  width = 480,
  ...rest
}: Partial<React.ComponentProps<typeof LayoutPaneTabBar>> & { width?: number }) {
  const layout = useLayoutStore((state) => state.layout);
  const pane = layout.workspaces[0]!.columns[0]!.panes[0]!;
  return (
    <div style={{ width, position: "relative" }}>
      <LayoutPaneTabBar
        paneId={paneId}
        tabs={pane.tabs}
        activeTabId={pane.activeTabId}
        placement={placement}
        tabLabel={label}
        {...rest}
      />
    </div>
  );
}

describe("tabs", () => {
  it("marks the pane's active tab and none of the others", async () => {
    using _layout = openLayout([[[["a", "b", "c"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    const tabs = screen.container.querySelectorAll<HTMLElement>("[data-layout-pane-tab]");
    expect([...tabs].map((tab) => tab.hasAttribute("data-active"))).toEqual([true, false, false]);
    expect(getComputedStyle(tabs[0]!).fontWeight).toBe("500");
    expect(getComputedStyle(tabs[1]!).fontWeight).not.toBe("500");
  });

  it("moves the active background to the new tab in one frame", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    const tab = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-layout-pane-tab='${id}']`)!;
    const painted = (id: string) => getComputedStyle(tab(id)).backgroundColor;
    const [active, inactive] = [painted("a"), painted("b")];
    expect(active).not.toBe(inactive);
    await userEvent.click(screen.getByText("b"));
    // Read at once: a background that faded would still be between the two.
    expect([painted("a"), painted("b")]).toEqual([inactive, active]);
    const faded = screen.container
      .getAnimations({ subtree: true })
      .map((animation) => (animation as CSSTransition).transitionProperty);
    expect(faded).not.toContain("background-color");
  });

  it("shows an inactive tab's pane on click", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    await userEvent.click(screen.getByText("b"));
    const location = findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === "b");
    expect(location?.pane.activeTabId).toBe("b");
  });

  it("keeps a ghost tab provisional until it is double-clicked", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.tabs[1]!.ghostOf = null;
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf />, { router: false });
    const ghost = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab='b']")!;
    expect(ghost.hasAttribute("data-ghost")).toBe(true);
    expect(getComputedStyle(ghost).fontStyle).toBe("italic");
    await userEvent.dblClick(ghost);
    expect(
      findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === "b")?.tab.ghostOf,
    ).toBeUndefined();
  });
});

describe("selecting several tabs", () => {
  const toggleKey = () => (/mac/i.test(navigator.platform) ? "{Meta>}" : "{Control>}");
  const toggleKeyUp = () => (/mac/i.test(navigator.platform) ? "{/Meta}" : "{/Control}");
  const selectedTabs = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>("[data-selected-tab]")].map(
      (tab) => tab.dataset.layoutPaneTab,
    );

  it("marks tabs toggled with Cmd/Ctrl-click and a Shift-click range from the active tab", async () => {
    using _layout = openLayout([[[["a", "b", "c", "d"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    await userEvent.keyboard(toggleKey());
    await userEvent.click(screen.getByText("c"));
    await userEvent.keyboard(toggleKeyUp());
    expect(selectedTabs(screen.container)).toEqual(["a", "c"]);
    await userEvent.keyboard("{Shift>}");
    await userEvent.click(screen.getByText("d"));
    await userEvent.keyboard("{/Shift}");
    expect(selectedTabs(screen.container)).toEqual(["a", "c", "d"]);
  });

  it("closes the whole selection from one tab's close button", async () => {
    using _layout = openLayout([[[["a", "b", "c", "d"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    await userEvent.keyboard("{Shift>}");
    await userEvent.click(screen.getByText("c"));
    await userEvent.keyboard("{/Shift}");
    await userEvent.hover(screen.container.querySelector("[data-layout-pane-tab='b']")!, {
      position: { x: 4, y: 4 },
    });
    await userEvent.click(screen.getByRole("button", { name: "Close b" }));
    await vi.waitFor(() =>
      expect(
        useLayoutStore
          .getState()
          .layout.workspaces[0]!.columns[0]!.panes[0]!.tabs.map((tab) => tab.id),
      ).toEqual(["d"]),
    );
  });
});

describe("closing", () => {
  it("closes a tab from its close button", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    await userEvent.hover(screen.container.querySelector("[data-layout-pane-tab='b']")!, {
      position: { x: 4, y: 4 },
    });
    await userEvent.click(screen.getByRole("button", { name: "Close b" }));
    expect(findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === "b")).toBeNull();
  });

  it("closes a tab on a middle click", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    await userEvent.click(screen.getByText("b"), { button: "middle" });
    expect(findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === "b")).toBeNull();
  });

  it("shows a resting tab's close button on hover and keeps its icon", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(
      <BarOf tabLabel={(tab) => ({ ...label(tab), icon: <span data-icon={tab.id}>*</span> })} />,
      { router: false },
    );
    const close = screen.container.querySelector<HTMLElement>("[data-tab-close='b']")!;
    const icon = screen.container.querySelector<HTMLElement>("[data-icon='b']")!;
    expect(getComputedStyle(close).opacity).toBe("0");
    expect(getComputedStyle(icon.parentElement!).visibility).toBe("visible");
    await userEvent.hover(screen.container.querySelector("[data-layout-pane-tab='b']")!, {
      position: { x: 4, y: 4 },
    });
    await vi.waitFor(() => expect(getComputedStyle(close).opacity).toBe("1"));
    expect(getComputedStyle(icon.parentElement!).visibility).toBe("visible");
  });
});

describe("menu and add", () => {
  it("asks for the tab's menu at the pointer on a right click, without showing the tab", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    const onTabContextMenu = vi.fn();
    await using screen = await render(<BarOf onTabContextMenu={onTabContextMenu} />, {
      router: false,
    });
    await userEvent.click(screen.getByText("b"), { button: "right" });
    expect(onTabContextMenu).toHaveBeenCalledOnce();
    const [tab, position] = onTabContextMenu.mock.calls[0]!;
    expect(tab.id).toBe("b");
    expect(position.x).toBeGreaterThan(0);
    const location = findLayoutTab(
      useLayoutStore.getState().layout,
      (candidate) => candidate.id === "b",
    );
    expect(location?.pane.activeTabId).toBe("a");
  });

  it("puts a + button after the last tab and calls onAdd for the pane", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    const onAdd = vi.fn();
    await using screen = await render(<BarOf onAdd={onAdd} />, { router: false });
    const add = screen.getByRole("button", { name: "New tab" });
    const lastTab = screen.container.querySelector("[data-layout-pane-tab='b']")!;
    expect(add.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
      lastTab.getBoundingClientRect().right,
    );
    await add.click();
    expect(onAdd).toHaveBeenCalledWith("w0c0p0");
  });

  it("has no + button when the caller offers no way to add a tab", async () => {
    using _layout = openLayout([[[["a"]]]]);
    await using screen = await render(<BarOf />, { router: false });
    expect(screen.container.querySelector("[data-layout-tab-add]")).toBeNull();
  });
});

describe("long titles and overflow", () => {
  it("truncates a long title inside an active tab no wider than 20rem", async () => {
    using _layout = openLayout([[[["a"]]]]);
    const title = "Investigate why the nightly release channel mapping drifts after a restart";
    await using screen = await render(
      <BarOf tabLabel={() => ({ title, tooltip: title })} width={600} />,
      { router: false },
    );
    const tab = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab]")!;
    const text = screen.getByText(title).element() as HTMLElement;
    expect(tab.getBoundingClientRect().width).toBeLessThanOrEqual(320);
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
    expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
  });

  it("scrolls when tabs do not fit, fades the edge and reveals the active tab", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `tab-${index}`);
    using _layout = openLayout([[[names]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "tab-23";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf width={420} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
    expect(strip.hasAttribute("data-overflowing")).toBe(true);
    await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));
    const bounds = strip.getBoundingClientRect();
    const active = screen.container
      .querySelector("[data-layout-pane-tab='tab-23']")!
      .getBoundingClientRect();
    expect(active.right).toBeLessThanOrEqual(bounds.right + 1);
    // The last tab is at the end: tabs are hidden only to its left.
    expect(strip.dataset.overflow).toBe("start");
  });

  it("turns the wheel into sideways scrolling over an overflowing strip", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `tab-${index}`);
    using _layout = openLayout([[[names]]]);
    await using screen = await render(<BarOf width={420} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    const before = strip.scrollLeft;
    strip.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }));
    expect(strip.scrollLeft).toBeGreaterThan(before);
  });

  it("does not fade a strip whose tabs fit", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf width={600} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    expect(strip.hasAttribute("data-overflowing")).toBe(false);
    expect(strip.dataset.overflow).toBeUndefined();
  });

  it("fades only the edges that have tabs hidden beyond them", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `tab-${index}`);
    using _layout = openLayout([[[names]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "tab-23";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf width={420} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;

    // The last tab is active and revealed: nothing is hidden to the right.
    await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));
    expect(strip.dataset.overflow).toBe("start");

    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(strip.dataset.overflow).toBe("end"));

    strip.scrollLeft = Math.round((strip.scrollWidth - strip.clientWidth) / 2);
    strip.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(strip.dataset.overflow).toBe("both"));
  });

  it("reveals a middle active tab clear of the edge fades", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `tab-${index}`);
    using _layout = openLayout([[[names]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "tab-12";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf width={420} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    const bounds = strip.getBoundingClientRect();
    await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));
    const active = screen.container
      .querySelector<HTMLElement>("[data-layout-pane-tab='tab-12']")!
      .getBoundingClientRect();
    expect(active.left).toBeGreaterThanOrEqual(bounds.left + 28 - 1);
    expect(active.right).toBeLessThanOrEqual(bounds.right - 28 + 1);
    expect(strip.dataset.overflow).toBe("both");
  });

  it("leaves a strip the user scrolled away alone when another tab's title changes", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `tab-${index}`);
    let renamed = false;
    const tabLabel = vi.fn((tab: LayoutTab): LayoutTabLabel => {
      return renamed && tab.id === "tab-2" ? { title: "tab-2 renamed" } : label(tab);
    });
    using _layout = openLayout([[[names]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "tab-23";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf width={420} tabLabel={tabLabel} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));

    // The user wheels away from the active tab to look at the first tabs.
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(strip.dataset.overflow).toBe("end"));

    renamed = true;
    const rendered = tabLabel.mock.calls.length;
    useLayoutStore
      .getState()
      .setLayoutFromServer(structuredClone(useLayoutStore.getState().layout));
    await vi.waitFor(() => expect(tabLabel.mock.calls.length).toBeGreaterThan(rendered));
    await screen.getByText("tab-2 renamed").element();
    expect(strip.scrollLeft).toBe(0);
  });

  it("brings the active tab back when a change before it pushes it out of view", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `tab-${index}`);
    using _layout = openLayout([[[names]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "tab-12";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf width={420} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    const active = () =>
      screen.container.querySelector<HTMLElement>("[data-layout-pane-tab='tab-12']")!;
    await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));

    // The user scrolls until the active tab sits just inside the left fade.
    strip.scrollLeft +=
      active().getBoundingClientRect().left - strip.getBoundingClientRect().left - 32;
    strip.dispatchEvent(new Event("scroll"));
    const inside = active().getBoundingClientRect().left - strip.getBoundingClientRect().left;
    expect(inside).toBeGreaterThanOrEqual(27);

    // Another client closes a tab hidden before it; the active tab slides left under the fade.
    const next = structuredClone(useLayoutStore.getState().layout);
    const pane = next.workspaces[0]!.columns[0]!.panes[0]!;
    pane.tabs = pane.tabs.filter((tab) => tab.id !== "tab-0");
    useLayoutStore.getState().setLayoutFromServer(next);
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-layout-pane-tab='tab-0']")).toBeNull(),
    );
    await vi.waitFor(() =>
      expect(active().getBoundingClientRect().left).toBeGreaterThanOrEqual(
        strip.getBoundingClientRect().left + 27,
      ),
    );
  });

  describe("an active tab pushed along by a change before or after it", () => {
    const LONG = "A much longer automatic title for a thread";
    const titles = new Map<string, string>();
    const titled = (tab: LayoutTab): LayoutTabLabel => ({ title: titles.get(tab.id) ?? tab.id });
    const edge = 28;

    /** Opens `count` tabs with `active` chosen and the bar `width` wide, and waits for the reveal. */
    async function openBar(count: number, active: string, width: number, longActive = false) {
      titles.clear();
      if (longActive) titles.set(active, LONG);
      const names = Array.from({ length: count }, (_, index) => `tab-${index}`);
      const layout = buildLayout([[[names]]]);
      layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = active;
      useLayoutStore.getState().reset();
      useLayoutStore.getState().setLayoutFromServer(layout);
      const screen = await render(<BarOf width={width} tabLabel={titled} />, { router: false });
      const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
      const tab = () =>
        screen.container.querySelector<HTMLElement>(`[data-layout-pane-tab='${active}']`)!;
      // How far the active tab is out of the strip, and how far into the fade at each edge.
      const out = () => {
        const bounds = strip.getBoundingClientRect();
        const rect = tab().getBoundingClientRect();
        return {
          left: Math.max(0, Math.round(bounds.left - rect.left)),
          right: Math.max(0, Math.round(rect.right - bounds.right)),
        };
      };
      return { screen, strip, tab, out };
    }

    /** Waits until `count` tabs show the long title, so the change has been drawn. */
    const longTitles = (container: HTMLElement, count: number) =>
      vi.waitFor(() =>
        expect(
          [...container.querySelectorAll("[data-layout-pane-tab]")].filter((tab) =>
            tab.textContent?.includes(LONG),
          ),
        ).toHaveLength(count),
      );

    const change = (edit: (tabs: LayoutTab[]) => LayoutTab[]) => {
      const next = structuredClone(useLayoutStore.getState().layout);
      const pane = next.workspaces[0]!.columns[0]!.panes[0]!;
      pane.tabs = edit(pane.tabs);
      useLayoutStore.getState().setLayoutFromServer(next);
    };
    const added = (id: string): LayoutTab =>
      ({ id, content: { kind: "launcher", id, context: null } }) as unknown as LayoutTab;

    it("keeps the last tab in view when an earlier tab gets a longer title", async () => {
      const { screen, out } = await openBar(12, "tab-11", 420);
      await using _screen = screen;
      await vi.waitFor(() => expect(out()).toEqual({ left: 0, right: 0 }));
      titles.set("tab-3", LONG);
      change((tabs) => tabs);
      await longTitles(screen.container, 1);
      await vi.waitFor(() => expect(out()).toEqual({ left: 0, right: 0 }));
    });

    it("keeps the last tab in view when long tabs are added before it", async () => {
      const { screen, out } = await openBar(12, "tab-11", 420);
      await using _screen = screen;
      await vi.waitFor(() => expect(out()).toEqual({ left: 0, right: 0 }));
      titles.set("new-1", LONG);
      titles.set("new-2", LONG);
      change((tabs) => [added("new-1"), added("new-2"), ...tabs]);
      await longTitles(screen.container, 2);
      await vi.waitFor(() => expect(out()).toEqual({ left: 0, right: 0 }));
    });

    it("keeps the last tab in view when a strip that fitted starts to overflow", async () => {
      const { screen, out } = await openBar(5, "tab-4", 420);
      await using _screen = screen;
      expect(out()).toEqual({ left: 0, right: 0 });
      for (const [index, id] of ["tab-0", "tab-1"].entries()) {
        titles.set(id, LONG);
        change((tabs) => tabs);
        await longTitles(screen.container, index + 1);
      }
      await vi.waitFor(() => expect(out()).toEqual({ left: 0, right: 0 }));
    });

    it("keeps the start of a tab wider than the space between the fades in view when earlier tabs grow", async () => {
      const { screen, tab, strip } = await openBar(12, "tab-6", 200, true);
      await using _screen = screen;
      await longTitles(screen.container, 1);
      for (const [index, id] of ["tab-1", "tab-2"].entries()) {
        titles.set(id, LONG);
        change((tabs) => tabs);
        await longTitles(screen.container, index + 2);
      }
      await vi.waitFor(() => {
        const start = tab().getBoundingClientRect().left - strip.getBoundingClientRect().left;
        expect(start).toBeGreaterThanOrEqual(-1);
        expect(start).toBeLessThanOrEqual(strip.getBoundingClientRect().width - edge);
      });
    });

    it("moves the last tab clear of the new fade when a tab is added after it", async () => {
      const { screen, tab, strip, out } = await openBar(12, "tab-11", 420);
      await using _screen = screen;
      await vi.waitFor(() => expect(out()).toEqual({ left: 0, right: 0 }));
      change((tabs) => [...tabs, added("tab-12")]);
      await vi.waitFor(() =>
        expect(
          strip.getBoundingClientRect().right - tab().getBoundingClientRect().right,
        ).toBeGreaterThanOrEqual(edge - 1),
      );
    });

    it("leaves a strip the user scrolled away alone when an earlier tab gets a longer title", async () => {
      const { screen, strip } = await openBar(24, "tab-20", 420);
      await using _screen = screen;
      await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));
      strip.scrollLeft = 0;
      strip.dispatchEvent(new Event("scroll"));
      titles.set("tab-3", LONG);
      change((tabs) => tabs);
      await longTitles(screen.container, 1);
      expect(strip.scrollLeft).toBe(0);
    });
  });

  it("settles on a tab wider than the space between the fades instead of alternating", async () => {
    const names = Array.from({ length: 8 }, (_, index) => `tab-${index}`);
    const tabLabel = vi.fn(label);
    using _layout = openLayout([[[names]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "tab-4";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<BarOf width={70} tabLabel={tabLabel} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    const tab = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab='tab-4']")!;
    expect(tab.getBoundingClientRect().width).toBeGreaterThan(70 - 56);
    await vi.waitFor(() => expect(strip.scrollLeft).toBeGreaterThan(0));
    const settled = strip.scrollLeft;
    for (let pass = 0; pass < 4; pass += 1) {
      const rendered = tabLabel.mock.calls.length;
      useLayoutStore
        .getState()
        .setLayoutFromServer(structuredClone(useLayoutStore.getState().layout));
      await vi.waitFor(() => expect(tabLabel.mock.calls.length).toBeGreaterThan(rendered));
      expect(strip.scrollLeft).toBe(settled);
    }
    expect(tab.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      strip.getBoundingClientRect().left + 28 - 1,
    );
  });
});

describe("placements", () => {
  it("draws the top pane's bar as tall as the title bar, with a filled 30px tab centred in it", async () => {
    using _layout = openLayout([[[["a", "b", "c"]]]]);
    await using screen = await render(<BarOf placement="window" />, { router: false });
    const bar = screen.container.querySelector<HTMLElement>("[data-layout-tab-bar='window']")!;
    // The window buttons are centred in this height; a shorter bar sets the tabs above them.
    const titleBar = getComputedStyle(bar).getPropertyValue("--workspace-topbar-height");
    const barBox = bar.getBoundingClientRect();
    expect(`${barBox.height}px`).toBe(titleBar);
    const [active, resting] =
      screen.container.querySelectorAll<HTMLElement>("[data-layout-pane-tab]");
    const tabBox = active!.getBoundingClientRect();
    expect(tabBox.height).toBe(30);
    expect(tabBox.top - barBox.top).toBe(barBox.bottom - tabBox.bottom);
    expect(getComputedStyle(active!).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(resting!).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("keeps a pane's own bar at 32px", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf placement="pane" />, { router: false });
    const bar = screen.container.querySelector<HTMLElement>("[data-layout-tab-bar='pane']")!;
    expect(bar.getBoundingClientRect().height).toBe(32);
  });

  it("shows the active tab's close button at its end and the others' on hover or focus", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<BarOf width={600} />, { router: false });
    const close = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-tab-close='${id}']`)!;
    const tab = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab='a']")!;
    expect(getComputedStyle(close("a")).opacity).toBe("1");
    expect(getComputedStyle(close("b")).opacity).toBe("0");
    const tabRect = tab.getBoundingClientRect();
    expect(close("a").getBoundingClientRect().left).toBeGreaterThan(
      tabRect.left + tabRect.width / 2,
    );
    close("b").focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Tab}");
    await vi.waitFor(() => expect(getComputedStyle(close("b")).opacity).toBe("1"));
  });

  it("gives the active tab its title's width and shrinks the others first", async () => {
    const long = "a thread whose title is far too long to ever fit in the bar";
    using _layout = openLayout([[[["a", "b", "c"]]]]);
    await using screen = await render(<BarOf width={520} tabLabel={() => ({ title: long })} />, {
      router: false,
    });
    const [active, second, third] = [
      ...screen.container.querySelectorAll<HTMLElement>("[data-layout-pane-tab]"),
    ].map((tab) => tab.getBoundingClientRect().width);
    expect(active).toBe(320);
    expect(second).toBeLessThan(150);
    expect(third).toBeLessThan(150);
  });

  it("scrolls a crowded bar instead of cutting a resting title to a couple of letters", async () => {
    const names = Array.from({ length: 12 }, (_, index) => `tab-${index}`);
    using _layout = openLayout([[[names]]]);
    await using screen = await render(
      <BarOf width={900} tabLabel={() => ({ title: "Keep the queue in order" })} />,
      { router: false },
    );
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
    for (const tab of screen.container.querySelectorAll<HTMLElement>("[data-layout-pane-tab]")) {
      expect(tab.getBoundingClientRect().width).toBeGreaterThanOrEqual(112);
    }
  });

  it("draws the bar's own mark in place of the label's icon", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(
      <BarOf
        tabLabel={(tab) => ({
          title: tab.id,
          icon: <span data-testid={`icon-${tab.id}`} />,
          ...(tab.id === "a" ? { barIcon: null } : {}),
        })}
      />,
      { router: false },
    );
    expect(screen.container.querySelector("[data-testid='icon-a']")).toBeNull();
    expect(screen.container.querySelector("[data-testid='icon-b']")).not.toBeNull();
  });

  it("leaves room for native window chrome through the insets it is given", async () => {
    using _layout = openLayout([[[["a"]]]]);
    await using screen = await render(
      <BarOf placement="window" leadingInset="4.75rem" trailingInset="90px" />,
      { router: false },
    );
    const bar = screen.container.querySelector<HTMLElement>("[data-layout-tab-bar]")!;
    expect(getComputedStyle(bar).paddingInlineStart).toBe("76px");
    expect(getComputedStyle(bar).paddingInlineEnd).toBe("90px");
  });
  it("clears the collapsed sidebar's toggle at the leading edge, and nothing outside a sidebar shell", async () => {
    using _layout = openLayout([[[["a"]]]]);
    const inset = (state: "collapsed" | undefined) => (
      <div
        data-sidebar-state={state}
        style={{ "--workspace-titlebar-content-left": "76px" } as React.CSSProperties}
      >
        <BarOf placement="window" />
      </div>
    );
    await using collapsed = await render(inset("collapsed"), { router: false });
    const collapsedBar = collapsed.container.querySelector<HTMLElement>("[data-layout-tab-bar]")!;
    expect(getComputedStyle(collapsedBar).paddingInlineStart).toBe("76px");
    await using bare = await render(inset(undefined), { router: false });
    const bareBar = bare.container.querySelector<HTMLElement>("[data-layout-tab-bar]")!;
    expect(getComputedStyle(bareBar).paddingInlineStart).not.toBe("76px");
  });
});
