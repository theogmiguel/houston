import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../test/render";
import { configureMotion } from "../motion/registry";
import { useLayoutBehaviorStore } from "./layoutBehavior";
import { finishWorkspaceSwitch } from "../motion/workspaceSwitch";
import { buildLayout } from "./layoutFixtures";
import { createLayoutState, findLayoutTab, selectFocusedPane } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import type { LayoutTabLabel } from "./PaneTabBar";
import { LayoutWorkspaceStrip, type LayoutWorkspaceStripProps } from "./WorkspaceStrip";

const POINTER_ID = 11;

function resetSession() {
  finishWorkspaceSwitch();
  useLayoutStore.getState().reset();
  useLayoutStore.setState({ maximizedTabId: null, unseenTabIds: new Set() });
  configureMotion({ off: false });
}

/** Puts a layout in the store for one test and clears every session value when the test ends. */
function openLayout(shape: string[][][][]): Disposable {
  resetSession();
  useLayoutStore.getState().setLayoutFromServer(buildLayout(shape));
  return { [Symbol.dispose]: resetSession };
}

function Harness({
  width = 1000,
  height = 600,
  ...props
}: Partial<LayoutWorkspaceStripProps> & { width?: number; height?: number }) {
  const layout = useLayoutStore((state) => state.layout);
  return (
    <div style={{ width, height, position: "relative" }}>
      <LayoutWorkspaceStrip
        layout={layout}
        narrow={false}
        renderTab={(tab, context) => (
          <div data-body={tab.id} data-visible={context.visible} style={{ flex: 1 }}>
            {tab.id}
          </div>
        )}
        tabLabel={(tab): LayoutTabLabel => ({ title: tab.id })}
        {...props}
      />
    </div>
  );
}

const frames = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-layout-pane-frame]")].sort(
    (a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left,
  );
const frameOf = (container: HTMLElement, paneId: string) =>
  container.querySelector<HTMLElement>(`[data-layout-pane-id='${paneId}']`)!;
const rect = (element: Element) => element.getBoundingClientRect();
/** How much of `element`'s height no clipping ancestor hides. */
function visibleHeight(element: Element): number {
  let { top, bottom } = element.getBoundingClientRect();
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).overflowY === "visible") continue;
    const clip = node.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  return Math.max(0, bottom - top);
}
const separators = (container: HTMLElement, orientation: "vertical" | "horizontal") =>
  container.querySelectorAll<HTMLElement>(`[role='separator'][aria-orientation='${orientation}']`);

function pointer(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: POINTER_ID,
      pointerType: "mouse",
      button: 0,
      clientX: x,
      clientY: y,
    }),
  );
}

describe("one pane", () => {
  it("fills the strip, with its tabs in a window bar above the surface and its tab's content on it", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const frame = frameOf(screen.container, "w0c0p0");
    expect(rect(frame)).toMatchObject({ left: 8, top: 0, width: 984, height: 592 });
    const bar = frame.querySelector("[data-layout-tab-bar]")!;
    expect(bar.getAttribute("data-layout-tab-bar")).toBe("window");
    expect(rect(bar).height).toBe(44);
    const surface = frame.querySelector("[data-layout-pane-surface]")!;
    expect(rect(surface).top).toBe(44);
    const body = screen.container.querySelector("[data-body='a']")!;
    expect(rect(body).top).toBeGreaterThanOrEqual(44);
    expect(screen.container.querySelector("[data-body='b']")).toBeNull();
    expect(separators(screen.container, "vertical")).toHaveLength(0);
    expect(separators(screen.container, "horizontal")).toHaveLength(0);
  });

  it("rounds all four corners of the tab's content like the card under it", async () => {
    using _layout = openLayout([[[["a"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const radii = (selector: string) => {
      const style = getComputedStyle(screen.container.querySelector(selector)!);
      return [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ];
    };
    const card = radii("[data-layout-pane-surface]");
    expect(card).not.toContain("0px");
    expect(radii("[data-layout-pane-content]")).toEqual(card);
  });

  it("shows a pane's tab content when its tab is chosen", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    await userEvent.click(screen.getByText("b", { exact: true }).first());
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-body='b']")).not.toBeNull(),
    );
    expect(screen.container.querySelector("[data-body='a']")).toBeNull();
  });
});

describe("columns and stacked panes", () => {
  it("lays columns side by side with one gutter between them", async () => {
    using _layout = openLayout([[[["a"]], [["b"]], [["c"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const [first, second, third] = frames(screen.container);
    expect(rect(first!).right + 4).toBeCloseTo(rect(second!).left - 4, 0);
    expect(rect(second!).left - rect(first!).right).toBe(8);
    expect(rect(third!).left - rect(second!).right).toBe(8);
    expect(rect(third!).right).toBe(992);
    for (const frame of frames(screen.container)) {
      expect(
        frame.querySelector("[data-layout-tab-bar]")!.getAttribute("data-layout-tab-bar"),
      ).toBe("window");
    }
    expect(separators(screen.container, "vertical")).toHaveLength(3);
  });

  it("stacks a column's panes, the lower one with its bar above its own card", async () => {
    using _layout = openLayout([[[["a"], ["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const top = frameOf(screen.container, "w0c0p0");
    const bottom = frameOf(screen.container, "w0c0p1");
    expect(rect(bottom).top - rect(top).bottom).toBe(8);
    expect(top.querySelector("[data-layout-tab-bar]")!.getAttribute("data-layout-tab-bar")).toBe(
      "window",
    );
    const lower = bottom.querySelector("[data-layout-tab-bar]")!;
    expect(lower.getAttribute("data-layout-tab-bar")).toBe("pane");
    expect(lower.closest("[data-layout-pane-surface]")).toBeNull();
    expect(rect(lower).height).toBe(32);
    expect(separators(screen.container, "horizontal")).toHaveLength(1);
  });

  it("keeps a tab's content mounted when its pane moves to another column", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const body = screen.container.querySelector("[data-body='a']")!;
    await act(() => {
      useLayoutStore.getState().moveTab("a", { kind: "split", paneId: "w0c1p0", side: "down" });
    });
    expect(screen.container.querySelector("[data-body='a']")).toBe(body);
  });
});

describe("focus", () => {
  it("marks only the focused pane, and moves the mark to a pane pressed on", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const surface = (id: string) =>
      frameOf(screen.container, id).querySelector<HTMLElement>("[data-layout-pane-surface]")!;
    expect(surface("w0c0p0").hasAttribute("data-focused")).toBe(true);
    // The focused pane draws no frame: its cue is the quieter labels of the others.
    expect(surface("w0c0p0").querySelector("[data-layout-focus-edge]")).toBeNull();
    expect(surface("w0c1p0").querySelector("[data-layout-focus-edge]")).toBeNull();
    expect(surface("w0c1p0").hasAttribute("data-focused")).toBe(false);
    const body = screen.container.querySelector("[data-body='b']")!;
    const at = rect(body);
    await act(() => pointer("pointerdown", body, at.left + 10, at.top + 10));
    expect(selectFocusedPane(useLayoutStore.getState().layout)?.id).toBe("w0c1p0");
    expect(surface("w0c1p0").hasAttribute("data-focused")).toBe(true);
    expect(surface("w0c0p0").hasAttribute("data-focused")).toBe(false);
  });

  it("drops every tab label one tier in an unfocused pane, and nothing in a lone pane", async () => {
    using _layout = openLayout([[[["a", "b"]], [["c", "d"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const probe = document.createElement("span");
    screen.container.append(probe);
    const resolve = (cls: string) => {
      probe.className = cls;
      return getComputedStyle(probe).color;
    };
    const tabIn = (paneId: string, active: boolean) =>
      frameOf(screen.container, paneId).querySelector<HTMLElement>(
        `[data-layout-pane-tab]${active ? "[data-active]" : ":not([data-active])"}`,
      )!;
    const focusedActive = getComputedStyle(tabIn("w0c0p0", true)).color;
    const focusedInactive = getComputedStyle(tabIn("w0c0p0", false)).color;
    const dimmedActive = getComputedStyle(tabIn("w0c1p0", true)).color;
    const dimmedInactive = getComputedStyle(tabIn("w0c1p0", false)).color;
    expect(focusedActive).toBe(resolve("text-foreground"));
    expect(focusedInactive).toBe(resolve("text-muted-foreground"));
    expect(dimmedActive).toBe(resolve("text-muted-foreground"));
    expect(dimmedInactive).toBe(resolve("text-muted-foreground/70"));
  });

  it("dims nothing in a lone pane", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    expect(screen.container.querySelector("[data-pane-dimmed]")).toBeNull();
  });

  it("tells a tab's content whether its pane is focused", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    const seen = new Map<string, boolean>();
    await using _screen = await render(
      <Harness
        renderTab={(tab, context) => {
          seen.set(tab.id, context.focused);
          return <div data-body={tab.id} />;
        }}
      />,
      { router: false },
    );
    expect(Object.fromEntries(seen)).toEqual({ a: true, b: false });
  });
});

describe("empty", () => {
  it("shows the caller's empty content in a lone pane for a workspace with no tabs", async () => {
    using _layout = openLayout([[]]);
    await using screen = await render(<Harness empty={<p data-launcher="">Start something</p>} />, {
      router: false,
    });
    const empty = screen.container.querySelector<HTMLElement>("[data-layout-empty-workspace]")!;
    expect(rect(empty)).toMatchObject({ width: 984, height: 592 });
    expect(empty.querySelector("[data-launcher]")).not.toBeNull();
    expect(screen.container.querySelectorAll("[data-layout-tab-strip]")).toHaveLength(0);
  });

  it("shows the caller's empty content, with no tab strip, for a workspace holding only its launcher", async () => {
    using _layout = openLayout([[]]);
    const blank = createLayoutState();
    useLayoutStore.getState().setLayoutFromServer(blank);
    expect(selectFocusedPane(blank)?.tabs.map((tab) => tab.content.kind)).toEqual(["launcher"]);
    await using screen = await render(<Harness empty={<p data-launcher="">Start something</p>} />, {
      router: false,
    });
    const empty = screen.container.querySelector<HTMLElement>("[data-layout-empty-workspace]")!;
    expect(empty.querySelector("[data-launcher]")).not.toBeNull();
    expect(screen.container.querySelectorAll("[data-layout-tab-strip]")).toHaveLength(0);
    expect(screen.container.querySelector("[data-body]")).toBeNull();
  });

  it("shows a pane with no active tab as empty rather than blank", async () => {
    using _layout = openLayout([[[["a"]]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = null;
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<Harness />, { router: false });
    expect(screen.container.querySelector("[data-layout-empty-pane]")).not.toBeNull();
    expect(screen.container.querySelector("[data-body]")).toBeNull();
  });
});

describe("narrow window", () => {
  it("shows only the focused pane, at full size, and no resize handles", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness narrow width={480} />, { router: false });
    expect(frames(screen.container)).toHaveLength(1);
    expect(rect(frames(screen.container)[0]!)).toMatchObject({ width: 464, height: 592 });
    expect(screen.container.querySelector("[data-body='b']")).toBeNull();
    expect(separators(screen.container, "vertical")).toHaveLength(0);
  });

  it("shows the maximized pane alone", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    await act(() => {
      useLayoutStore.getState().focusTab("b");
      useLayoutStore.getState().toggleMaximizedTab("b");
    });
    expect(frames(screen.container)).toHaveLength(1);
    expect(screen.container.querySelector("[data-body='b']")).not.toBeNull();
  });
});

describe("scrolling strip", () => {
  it("scrolls sideways when the columns are wider than the window and reveals a focused column", async () => {
    using _layout = openLayout([[[["a"]], [["b"]], [["c"]], [["d"]]]]);
    const layout = useLayoutStore.getState().layout;
    for (const column of layout.workspaces[0]!.columns) column.width = 0.6;
    layout.workspaces[0]!.cameraWidth = 1000;
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<Harness />, { router: false });
    const scroller = screen.container.querySelector<HTMLElement>("[data-layout-strip]")!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    await act(() => useLayoutStore.getState().focusPane("w0c3p0"));
    // The scroll lands at once; the stage then springs there, so the frame's rect is mid-flight.
    await vi.waitFor(() => expect(scroller.scrollLeft).toBeGreaterThanOrEqual(1399));
  });

  it("marks a pane an agent opened off screen with a dot that brings it in", async () => {
    using _layout = openLayout([[[["a"]], [["b"]], [["c"]], [["d"]]]]);
    const layout = useLayoutStore.getState().layout;
    for (const column of layout.workspaces[0]!.columns) column.width = 0.6;
    layout.workspaces[0]!.cameraWidth = 1000;
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<Harness />, { router: false });
    await act(() => useLayoutStore.getState().markTabUnseen("d"));
    const dot = screen.container.querySelector<HTMLElement>("[data-layout-unseen-peek='right']")!;
    expect(dot).not.toBeNull();
    await act(() => dot.click());
    expect(selectFocusedPane(useLayoutStore.getState().layout)?.id).toBe("w0c3p0");
  });
});

describe("tab strip of a pane", () => {
  it("shows a pane's active tab when its thread is opened again after its strip was scrolled away", async () => {
    const names = Array.from({ length: 24 }, (_, index) => `a${index}`);
    using _layout = openLayout([[[names], [["b"]]]]);
    const layout = useLayoutStore.getState().layout;
    layout.workspaces[0]!.columns[0]!.panes[0]!.activeTabId = "a20";
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<Harness width={1400} />, { router: false });
    const strip = screen.container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;
    const hidden = () =>
      rect(screen.container.querySelector("[data-layout-pane-tab='a20']")!).right -
      rect(strip).right;
    await vi.waitFor(() => expect(hidden()).toBeLessThanOrEqual(0));
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event("scroll"));
    await act(() => useLayoutStore.getState().focusTab("b"));
    expect(hidden()).toBeGreaterThan(0);
    await act(() => useLayoutStore.getState().focusTab("a20"));
    await vi.waitFor(() => expect(hidden()).toBeLessThanOrEqual(0));
  });
});

describe("workspaces", () => {
  it("shows the focused workspace and switches to another", async () => {
    using _layout = openLayout([[[["a"]]], [[["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    expect(screen.container.querySelector("[data-body='a']")).not.toBeNull();
    expect(screen.container.querySelector("[data-body='b']")).toBeNull();
    await act(() => useLayoutStore.getState().focusWorkspace("w1"));
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-body='b']")).not.toBeNull(),
    );
    await vi.waitFor(() => expect(screen.container.querySelector("[data-body='a']")).toBeNull());
  });

  it("draws both workspaces while a switch is in motion", async () => {
    using _layout = openLayout([[[["a"]]], [[["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    // The strip treats a route restore in its first frames as not worth animating.
    let polls = 0;
    await vi.waitFor(() => expect(++polls).toBeGreaterThan(12));
    await act(() => useLayoutStore.getState().focusWorkspace("w1"));
    expect(screen.container.querySelector("[data-body='a']")).not.toBeNull();
    expect(screen.container.querySelector("[data-body='b']")).not.toBeNull();
  });

  it.each([
    ["an empty workspace", "w1", "[data-launcher]"],
    ["a workspace with panes", "w0", "[data-body='a']"],
  ])("paints %s while it moves in", async (_name, target, content) => {
    using _layout = openLayout([[[["a"]]], []]);
    if (target === "w0") useLayoutStore.getState().focusWorkspace("w1");
    await using screen = await render(<Harness empty={<p data-launcher="">Start</p>} />, {
      router: false,
    });
    // The strip treats a route restore in its first frames as not worth animating.
    let polls = 0;
    await vi.waitFor(() => expect(++polls).toBeGreaterThan(12));
    await act(() => useLayoutStore.getState().focusWorkspace(target));
    const stage = screen.container.querySelector<HTMLElement>("[data-layout-stage]")!;
    const [slide] = stage.getAnimations();
    slide!.pause();
    slide!.currentTime = 80;
    expect(visibleHeight(screen.container.querySelector(content)!)).toBeGreaterThan(0);
  });

  it("takes a click on the workspace that is still moving in", async () => {
    using _layout = openLayout([[[["a"]]], []]);
    useLayoutStore.getState().focusWorkspace("w1");
    await using screen = await render(<Harness empty={<p data-launcher="">Start</p>} />, {
      router: false,
    });
    let polls = 0;
    await vi.waitFor(() => expect(++polls).toBeGreaterThan(12));
    await act(() => useLayoutStore.getState().focusWorkspace("w0"));
    const stage = screen.container.querySelector<HTMLElement>("[data-layout-stage]")!;
    const [slide] = stage.getAnimations();
    slide!.pause();
    slide!.currentTime = 80;
    const body = screen.container.querySelector("[data-body='a']")!;
    const strip = screen.container.querySelector("[data-layout-strip]")!;
    const { left, top } = rect(body);
    // Halfway down the part of the incoming pane that is on screen.
    const y = (top + Math.min(rect(strip).bottom, window.innerHeight)) / 2;
    expect(y).toBeGreaterThan(top);
    expect(body.contains(document.elementFromPoint(left + 20, y))).toBe(true);
  });

  it("switches without a transition when motion is off", async () => {
    using _layout = openLayout([[[["a"]]], [[["b"]]]]);
    configureMotion({ off: true });
    await using screen = await render(<Harness />, { router: false });
    await act(() => useLayoutStore.getState().focusWorkspace("w1"));
    expect(screen.container.querySelector("[data-body='a']")).toBeNull();
    expect(screen.container.querySelector("[data-body='b']")).not.toBeNull();
  });
});

describe("resizing", () => {
  it("resizes a column by its handle and commits once on release", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "vertical")[0]!;
    const at = rect(handle);
    const x = at.left + at.width / 2;
    const y = at.top + 200;
    const before = rect(frameOf(screen.container, "w0c0p0")).width;
    const widthBefore = useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.width;
    await act(() => pointer("pointerdown", handle, x, y));
    await act(() => pointer("pointermove", handle, x + 200, y));
    await vi.waitFor(() =>
      expect(rect(frameOf(screen.container, "w0c0p0")).width).toBeGreaterThan(before + 100),
    );
    expect(useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.width).toBe(widthBefore);
    expect(document.querySelector("[data-layout-pill]")?.textContent).toMatch(/% width/);
    await act(() => pointer("pointerup", handle, x + 200, y));
    expect(useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.width).toBeGreaterThan(
      widthBefore,
    );
    expect(document.querySelector("[data-layout-pill]")).toBeNull();
  });

  it("keeps panes where they are when a handle is pressed, and inside the stage while it drags", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "vertical")[0]!;
    const at = rect(handle);
    const x = at.left + at.width / 2;
    const y = at.top + 200;
    const stage = rect(screen.container.querySelector("[data-layout-stage]")!);
    const placed = () =>
      frames(screen.container).map((frame) => [rect(frame).left, rect(frame).width] as const);
    const before = placed();
    await act(() => pointer("pointerdown", handle, x, y));
    await act(() => pointer("pointermove", handle, x, y));
    await vi.waitFor(() => expect(document.querySelector("[data-layout-pill]")).not.toBeNull());
    expect(placed()).toEqual(before);
    await act(() => pointer("pointermove", handle, x - 60, y));
    const last = rect(frames(screen.container).at(-1)!);
    expect(last.right).toBeLessThanOrEqual(stage.right + 0.5);
    await act(() => pointer("pointerup", handle, x - 60, y));
  });

  it("moves a column edge with the pointer from the first pixel, to the left and to the right", async () => {
    using _layout = openLayout([[[["a"]], [["b"]], [["c"]]]]);
    await using screen = await render(<Harness width={1400} />, { router: false });
    const handle = separators(screen.container, "vertical")[0]!;
    const at = rect(handle);
    const x = at.left + at.width / 2;
    const y = at.top + 200;
    const first = rect(frameOf(screen.container, "w0c0p0")).width;
    const edge = () => rect(handle).left + rect(handle).width / 2 - x;
    await act(() => pointer("pointerdown", handle, x, y));
    await act(() => pointer("pointermove", handle, x - 1, y));
    await vi.waitFor(() => expect(edge()).toBeLessThan(0));
    expect(Math.abs(edge() + 1)).toBeLessThanOrEqual(1.5);
    await act(() => pointer("pointermove", handle, x + 1, y));
    await vi.waitFor(() => expect(edge()).toBeGreaterThan(0));
    // A wider column makes the strip start to scroll, which draws every column about 1% wider.
    expect(edge() - 1).toBeLessThanOrEqual(first * 0.014);
    await act(() => pointer("pointerup", handle, x + 1, y));
  });

  it.each([
    ["3 equal columns", 1160, [1 / 3, 1 / 3, 1 / 3], 0],
    ["4 equal columns", 1400, [0.25, 0.25, 0.25, 0.25], 0],
    ["6 equal columns", 1400, Array.from({ length: 6 }, () => 1 / 6), 1],
    ["a 10% column", 1400, [0.1, 0.3, 0.3, 0.3], 0],
  ])(
    "in Always shrink, leaves %s alone when an edge is pressed and moves it with the pointer",
    async (_name, width, shares, index) => {
      const behavior = useLayoutBehaviorStore.getState().behavior;
      using _restore: Disposable = {
        [Symbol.dispose]: () => useLayoutBehaviorStore.setState({ behavior }),
      };
      useLayoutBehaviorStore.setState({ behavior: { ...behavior, whenNoRoom: "always-shrink" } });
      using _layout = openLayout([shares.map((_share, column) => [[`t${column}`]])]);
      const set = useLayoutStore.getState();
      const loaded = useLayoutStore.getState().layout;
      set.setLayoutFromServer({
        ...loaded,
        workspaces: loaded.workspaces.map((workspace) => ({
          ...workspace,
          columns: workspace.columns.map((entry, column) => ({ ...entry, width: shares[column]! })),
        })),
      });
      await using screen = await render(<Harness width={width} />, { router: false });
      const handle = separators(screen.container, "vertical")[index]!;
      const at = rect(handle);
      const x = at.left + at.width / 2;
      const y = at.top + 200;
      const edge = () => rect(handle).left + rect(handle).width / 2 - x;
      const placed = () => frames(screen.container).map((frame) => rect(frame).width);
      const before = placed();
      await act(() => pointer("pointerdown", handle, x, y));
      await act(() => pointer("pointermove", handle, x, y));
      await vi.waitFor(() => expect(document.querySelector("[data-layout-pill]")).not.toBeNull());
      expect(placed()).toEqual(before);
      for (const dx of [1, -1, 12, -12]) {
        await act(() => pointer("pointermove", handle, x + dx, y));
        await vi.waitFor(() => expect(Math.abs(edge() - dx)).toBeLessThanOrEqual(1.5));
      }
      await act(() => pointer("pointerup", handle, x - 12, y));
      for (const frame of frames(screen.container)) expect(rect(frame).width).toBeGreaterThan(60);
    },
  );

  it("paints the resize guide and pill above hosted webviews, on the dragged edge", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "vertical")[0]!;
    const at = rect(handle);
    const x = at.left + at.width / 2;
    const y = at.top + 200;
    await act(() => pointer("pointerdown", handle, x, y));
    await act(() => pointer("pointermove", handle, x + 120, y));
    const pill = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-layout-pill]");
      expect(found).not.toBeNull();
      return found!;
    });
    // A hosted webview is a fixed z-30 element in the window's stacking context, so a guide
    // inside the strip's isolated stage is painted under it.
    expect(pill.closest("[data-layout-stage]")).toBeNull();
    const layer = pill.closest<HTMLElement>("[data-layout-window-layer]")!;
    expect(getComputedStyle(layer).position).toBe("fixed");
    expect(Number(getComputedStyle(layer).zIndex)).toBeGreaterThan(30);
    // The layer sits exactly over the stage, so strip coordinates land where they did inside it.
    const stage = rect(screen.container.querySelector("[data-layout-stage]")!);
    const frame = rect(layer.firstElementChild!);
    expect([frame.left, frame.top, frame.width, frame.height]).toEqual([
      stage.left,
      stage.top,
      stage.width,
      stage.height,
    ]);
    const guide = document.querySelector("[data-layout-resize-guide='vertical']")!;
    await vi.waitFor(() => expect(rect(guide).left).toBeGreaterThan(x + 100));
    await act(() => pointer("pointerup", handle, x + 120, y));
    expect(document.querySelector("[data-layout-pill]")).toBeNull();
  });

  it("lays out a drag step in the frame it arrives, not a frame later", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "vertical")[0]!;
    const at = rect(handle);
    const x = at.left + at.width / 2;
    const y = at.top + 200;
    const before = rect(frameOf(screen.container, "w0c0p0")).width;
    await act(() => pointer("pointerdown", handle, x, y));
    // No act and no wait: the move's own task must already have drawn the new width.
    pointer("pointermove", handle, x + 200, y);
    expect(rect(frameOf(screen.container, "w0c0p0")).width).toBeGreaterThan(before + 100);
    await act(() => pointer("pointerup", handle, x + 200, y));
  });

  it("leaves the styles of panes a column drag neither resizes nor moves alone", async () => {
    using _layout = openLayout([[[["a"]], [["b"]], [["c"]], [["d"]]]]);
    const layout = useLayoutStore.getState().layout;
    for (const column of layout.workspaces[0]!.columns) column.width = 0.6;
    layout.workspaces[0]!.cameraWidth = 1000;
    useLayoutStore.getState().setLayoutFromServer(layout);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "vertical")[2]!;
    const at = rect(handle);
    const x = at.left + at.width / 2;
    const y = at.top + 200;
    await act(() => pointer("pointerdown", handle, x, y));
    // The drag draws in pixels from its first step on; steps after it must not restyle.
    await act(() => pointer("pointermove", handle, x + 50, y));
    const untouched = [
      frameOf(screen.container, "w0c0p0"),
      screen.container.querySelector<HTMLElement>("[data-layout-body-pane-id='w0c0p0']")!,
    ];
    const restyled: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) restyled.push(String(record.oldValue));
    });
    for (const element of untouched) {
      observer.observe(element, {
        attributes: true,
        attributeFilter: ["style"],
        attributeOldValue: true,
      });
    }
    const movedPane = frameOf(screen.container, "w0c3p0");
    const leftAfterFirstStep = movedPane.style.left;
    await act(() => pointer("pointermove", handle, x + 150, y));
    await act(() => pointer("pointermove", handle, x + 250, y));
    await vi.waitFor(() => expect(movedPane.style.left).not.toBe(leftAfterFirstStep));
    observer.disconnect();
    await act(() => pointer("pointerup", handle, x + 250, y));
    expect(restyled).toEqual([]);
  });

  it("resizes stacked panes by their divider", async () => {
    using _layout = openLayout([[[["a"], ["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "horizontal")[0]!;
    const at = rect(handle);
    const x = at.left + 100;
    const y = at.top + at.height / 2;
    await act(() => pointer("pointerdown", handle, x, y));
    await act(() => pointer("pointermove", handle, x, y + 120));
    await act(() => pointer("pointerup", handle, x, y + 120));
    const [first, second] = useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.panes;
    expect(first!.size).toBeGreaterThan(0.5);
    expect(first!.size + second!.size).toBeCloseTo(1, 5);
  });

  it("steps a column with the arrow keys", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = separators(screen.container, "vertical")[0]!;
    handle.focus();
    const before = useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.width;
    await userEvent.keyboard("{ArrowRight}");
    expect(useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.width).not.toBe(before);
  });

  it("evens out a column and its neighbor on a double-click of their handle", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    await act(() => useLayoutStore.getState().resizeColumn("w0c0", 0.3));
    const [left, right] = useLayoutStore.getState().layout.workspaces[0]!.columns;
    const pair = left!.width + right!.width;
    expect(left!.width).not.toBeCloseTo(right!.width, 5);
    const handle = separators(screen.container, "vertical")[0]!;
    await act(() => handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const columns = useLayoutStore.getState().layout.workspaces[0]!.columns;
    expect(columns[0]!.width).toBeCloseTo(pair / 2, 5);
    expect(columns[1]!.width).toBeCloseTo(pair / 2, 5);
    // Within a pixel: the gutter between the frames rounds to whole pixels.
    await vi.waitFor(() =>
      expect(
        Math.abs(
          rect(frameOf(screen.container, "w0c0p0")).width -
            rect(frameOf(screen.container, "w0c1p0")).width,
        ),
      ).toBeLessThanOrEqual(1),
    );
  });

  it("evens out stacked panes on a double-click of their divider", async () => {
    using _layout = openLayout([[[["a"], ["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    await act(() => useLayoutStore.getState().resizePane("w0c0p0", 0.7));
    const handle = separators(screen.container, "horizontal")[0]!;
    await act(() => handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const [first, second] = useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.panes;
    expect(first!.size).toBeCloseTo(0.5, 5);
    expect(second!.size).toBeCloseTo(0.5, 5);
  });
});

describe("a drag while tabs slide", () => {
  it("drops the tab between the tabs' resting places", async () => {
    using _layout = openLayout([[[["a", "b", "c", "d"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const tab = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-layout-pane-tab='${id}']`)!;
    const [first, second] = [rect(tab("a")), rect(tab("b"))];
    const height = first.top + first.height / 2;
    await act(() => useLayoutStore.getState().closeTab("a"));
    // Held at their start, "b" and "c" are still drawn one place further on.
    for (const animation of screen.container.getAnimations({ subtree: true })) {
      if (animation instanceof CSSTransition) continue;
      animation.pause();
      animation.currentTime = 0;
    }
    const grabbed = rect(tab("d"));
    await act(() => pointer("pointerdown", tab("d"), grabbed.left + 10, height));
    await act(() => pointer("pointermove", window, second.left + 5, height));
    await act(() => pointer("pointerup", window, second.left + 5, height));
    expect(
      useLayoutStore.getState().layout.workspaces[0]!.columns[0]!.panes[0]!.tabs.map((t) => t.id),
    ).toEqual(["b", "d", "c"]);
  });
});

describe("motion and themes", () => {
  it("drops every transition when motion is off", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    configureMotion({ off: true });
    await using screen = await render(<Harness />, { router: false });
    const tab = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab]")!;
    expect(getComputedStyle(tab).transitionProperty).toBe("none");
  });

  it("eases tab feedback on the feedback role when motion is on", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const tab = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab]")!;
    expect(getComputedStyle(tab).transitionDuration).toBe("0.1s");
  });

  it.each(["light", "dark"] as const)(
    "paints the surface with the pane token in the %s theme",
    async (theme) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      try {
        using _layout = openLayout([[[["a", "b"]]]]);
        await using screen = await render(
          <>
            <Harness />
            <span data-probe="" style={{ background: "var(--pane)" }} />
            <span data-probe-bar="" style={{ background: "var(--app-chrome-background)" }} />
          </>,
          { router: false },
        );
        const surface = screen.container.querySelector<HTMLElement>("[data-layout-pane-surface]")!;
        const probe = screen.container.querySelector<HTMLElement>("[data-probe]")!;
        expect(getComputedStyle(surface).backgroundColor).toBe(
          getComputedStyle(probe).backgroundColor,
        );
        const bar = screen.container.querySelector<HTMLElement>("[data-layout-strip]")!;
        const chrome = screen.container.querySelector<HTMLElement>("[data-probe-bar]")!;
        expect(getComputedStyle(bar).backgroundColor).toBe(
          getComputedStyle(chrome).backgroundColor,
        );
        const active = screen.container.querySelector<HTMLElement>(
          "[data-layout-pane-tab][data-active]",
        )!;
        expect(getComputedStyle(active).backgroundColor).toBe(
          getComputedStyle(probe).backgroundColor,
        );
        expect(
          findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === "a"),
        ).not.toBeNull();
      } finally {
        document.documentElement.classList.remove("dark");
      }
    },
  );
});
