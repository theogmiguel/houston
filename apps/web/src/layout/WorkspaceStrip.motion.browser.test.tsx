import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../test/render";
import { useBrowserSurfaceStore } from "../browser/browserSurfaceStore";
import { BrowserSurfaceSlot } from "../browser/BrowserSurfaceSlot";
import { configureMotion } from "../motion/registry";
import { onSlideFrame } from "../motion/slide";
import { settleStripCamera } from "../motion/stripCamera";
import { LayoutDropZones } from "./DropZones";
import { buildLayout } from "./layoutFixtures";
import { useLayoutStore } from "./layoutStore";
import { LayoutWorkspaceStrip } from "./WorkspaceStrip";

/** Puts a layout in the store for one test. */
function openLayout(shape: string[][][][]): Disposable {
  const reset = () => {
    useLayoutStore.getState().reset();
    configureMotion({ off: false });
  };
  reset();
  useLayoutStore.getState().setLayoutFromServer(buildLayout(shape));
  return { [Symbol.dispose]: reset };
}

function Harness({ width = 1000, page = false }: { width?: number; page?: boolean }) {
  const layout = useLayoutStore((state) => state.layout);
  return (
    <div style={{ width, height: 600, position: "relative" }}>
      <LayoutWorkspaceStrip
        layout={layout}
        narrow={false}
        renderTab={(tab, context) =>
          page ? (
            <BrowserSurfaceSlot tabId={tab.id} visible={context.visible} className="flex-1" />
          ) : (
            <textarea data-body={tab.id} style={{ flex: 1 }} />
          )
        }
        tabLabel={(tab) => ({ title: tab.id })}
      />
      <LayoutDropZones tabLabel={(tab) => ({ title: tab.id })} />
    </div>
  );
}

const frameOf = (container: HTMLElement, paneId: string) =>
  container.querySelector<HTMLElement>(`[data-layout-pane-id='${paneId}']`)!;
const bodyOf = (container: HTMLElement, paneId: string) =>
  container.querySelector<HTMLElement>(`[data-layout-body-pane-id='${paneId}']`)!;
const rect = (element: Element) => element.getBoundingClientRect();
const newPaneId = (container: HTMLElement, known: string[]) =>
  [...container.querySelectorAll<HTMLElement>("[data-layout-pane-id]")]
    .map((frame) => frame.dataset.layoutPaneId!)
    .find((id) => !known.includes(id))!;

/** The slides of panes; tab slides and colour transitions are not among them. */
const paneSlidesOf = (container: HTMLElement) =>
  container.getAnimations({ subtree: true }).filter((animation) => {
    const target = (animation.effect as KeyframeEffect).target;
    return target?.matches("[data-layout-pane-id], [data-layout-body-pane-id]") ?? false;
  });

function holdSlides(container: HTMLElement, ms = 0): void {
  for (const animation of paneSlidesOf(container)) {
    animation.pause();
    animation.currentTime = ms;
  }
}

function expectNear(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
}

/** Columns wide enough that the strip has to scroll. */
function openWideLayout(names: string[]): Disposable {
  const open = openLayout([names.map((name) => [[name]])]);
  const layout = useLayoutStore.getState().layout;
  for (const column of layout.workspaces[0]!.columns) column.width = 0.4;
  layout.workspaces[0]!.cameraWidth = 1000;
  useLayoutStore.getState().setLayoutFromServer(layout);
  return open;
}

/** Drags a tab by its chip with real pointer events and lets go at `x`, `y`; returns the chip's place. */
async function dragTab(container: HTMLElement, tabId: string, x: number, y: number) {
  const tab = container.querySelector<HTMLElement>(`[data-layout-pane-tab='${tabId}']`)!;
  const from = rect(tab);
  const send = (type: string, target: EventTarget, clientX: number, clientY: number) =>
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 12,
          pointerType: "mouse",
          button: 0,
          clientX,
          clientY,
        }),
      );
    });
  await send("pointerdown", tab, from.left + 10, from.top + 10);
  await send("pointermove", window, from.left + 30, from.top + 14);
  await send("pointermove", window, x, y);
  const chip = rect(document.querySelector("[data-layout-drag-ghost]")!);
  await send("pointerup", window, x, y);
  return chip;
}

/** The pane that shows `tabId`. */
const paneOfTab = (container: HTMLElement, tabId: string) =>
  container
    .querySelector(`[data-layout-pane-tab='${tabId}']`)!
    .closest<HTMLElement>("[data-layout-pane-id]")!;

const pageOf = (tabId: string) => useBrowserSurfaceStore.getState().byTabId[tabId]!;

const split = (side: "left" | "right" | "down") =>
  act(() =>
    useLayoutStore.getState().moveTab("b", { kind: "split", paneId: "w0c0p0", side, exact: true }),
  );

describe("panes that change place", () => {
  it.each(["left", "right", "down"] as const)(
    "bring a pane split %s in from that side, at its final size",
    async (side) => {
      using _layout = openLayout([[[["a", "b"]]]]);
      await using screen = await render(<Harness />, { router: false });
      await split(side);
      const frame = frameOf(screen.container, newPaneId(screen.container, ["w0c0p0"]));
      holdSlides(screen.container);
      const start = rect(frame);
      holdSlides(screen.container, 10_000);
      const end = rect(frame);
      expectNear(start.width, end.width);
      expectNear(start.height, end.height);
      if (side === "left") expect(start.right).toBeLessThanOrEqual(end.left);
      if (side === "right") expect(start.left).toBeGreaterThanOrEqual(end.right);
      if (side === "down") expect(start.top).toBeGreaterThanOrEqual(end.bottom);
    },
  );

  it("slide a pane from its old place and uncover what it gained from its old edge", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const frame = frameOf(screen.container, "w0c1p0");
    const old = rect(frame);
    await act(() => useLayoutStore.getState().closeTab("a"));
    holdSlides(screen.container);
    expectNear(rect(frame).left, old.left);
    const covered = Number.parseFloat(getComputedStyle(frame).clipPath.split(" ")[1]!);
    expectNear(rect(frame).width - covered, old.width);
  });

  it("keep the frame, its tab bar and its content together on the way", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    await act(() => useLayoutStore.getState().closeTab("a"));
    for (const ms of [0, 60, 150]) {
      holdSlides(screen.container, ms);
      const frame = frameOf(screen.container, "w0c1p0");
      const body = bodyOf(screen.container, "w0c1p0");
      expectNear(rect(body).left, rect(frame).left);
      expectNear(rect(body).top, rect(frame).top);
      expectNear(rect(frame.querySelector("[data-layout-tab-bar]")!).left, rect(frame).left);
    }
  });

  it("tells what is placed from a measured rect on each frame of a slide", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const seen: number[] = [];
    const stop = onSlideFrame(() => seen.push(rect(bodyOf(screen.container, "w0c1p0")).left));
    try {
      await act(() => useLayoutStore.getState().closeTab("a"));
      await vi.waitFor(() => expect(paneSlidesOf(screen.container)).toHaveLength(0));
      await vi.waitFor(() => expect(new Set(seen).size).toBeGreaterThan(5));
      expectNear(seen.at(-1)!, rect(bodyOf(screen.container, "w0c1p0")).left);
    } finally {
      stop();
    }
  });

  it("take a body mounted on the way along", async () => {
    using _layout = openLayout([[[["a"]], [["b", "c"]]]]);
    await using screen = await render(<Harness />, { router: false });
    await act(() => useLayoutStore.getState().closeTab("a"));
    holdSlides(screen.container);
    await act(() => useLayoutStore.getState().focusTab("c"));
    // The body of "c" is new: the pane's running slide takes it.
    const body = screen.container.querySelector<HTMLElement>("[data-body='c']")!;
    expect(body.closest("[data-layout-body-pane-id]")!.getAnimations()).not.toHaveLength(0);
  });

  it("keep their content mounted, with what was typed in it", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const draft = screen.container.querySelector<HTMLTextAreaElement>("[data-body='b']")!;
    draft.value = "half typed";
    await act(() => useLayoutStore.getState().closeTab("a"));
    expect(screen.container.querySelector("[data-body='b']")).toBe(draft);
    expect(draft.value).toBe("half typed");
  });

  it("follow a resize drag with no slide", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const handle = screen.container.querySelector<HTMLElement>("[role='separator']")!;
    const at = rect(handle);
    const send = (type: string, x: number) =>
      act(() => {
        handle.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 11,
            pointerType: "mouse",
            button: 0,
            clientX: x,
            clientY: at.top + 200,
          }),
        );
      });
    await send("pointerdown", at.left + 4);
    await send("pointermove", at.left + 124);
    expect(paneSlidesOf(screen.container)).toHaveLength(0);
    await send("pointerup", at.left + 124);
    expect(paneSlidesOf(screen.container)).toHaveLength(0);
  });

  it("are at their final places at once with Animations off", async () => {
    using _layout = openLayout([[[["a", "b"]]]]);
    configureMotion({ off: true });
    await using screen = await render(<Harness />, { router: false });
    await split("right");
    expect(paneSlidesOf(screen.container)).toHaveLength(0);
  });

  it("bring a pane dropped on a pane's edge in from that side", async () => {
    using _layout = openLayout([[[["a", "c"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const target = rect(frameOf(screen.container, "w0c0p0"));
    await dragTab(screen.container, "c", target.right - 40, target.top + 300);
    holdSlides(screen.container);
    const frame = paneOfTab(screen.container, "c");
    const start = rect(frame);
    holdSlides(screen.container, 10_000);
    expect(start.left).toBeGreaterThan(rect(frame).left + 100);
    expectNear(start.width, rect(frame).width);
  });

  it("bring a column dropped at the strip's edge in from that side", async () => {
    using _layout = openLayout([[[["a", "c"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const strip = rect(screen.container.querySelector("[data-layout-strip]")!);
    await dragTab(screen.container, "c", strip.right - 3, strip.top + 300);
    expect(useLayoutStore.getState().layout.workspaces[0]!.columns).toHaveLength(3);
    holdSlides(screen.container);
    const frame = paneOfTab(screen.container, "c");
    const start = rect(frame);
    holdSlides(screen.container, 10_000);
    expect(start.left).toBeGreaterThan(rect(frame).left + 100);
  });

  it("bring a dropped pane in from the drop's side, whatever the focused pane says", async () => {
    using _layout = openLayout([[[["a"]], [["c"]]]]);
    await using screen = await render(<Harness />, { router: false });
    // The focused pane goes with the drag, which leaves only the drop to say which edge it was.
    await act(() => useLayoutStore.getState().focusTab("c"));
    const strip = rect(screen.container.querySelector("[data-layout-strip]")!);
    await dragTab(screen.container, "c", strip.left + 3, strip.top + 300);
    holdSlides(screen.container);
    const frame = paneOfTab(screen.container, "c");
    const start = rect(frame);
    holdSlides(screen.container, 10_000);
    expect(start.left).toBeLessThan(rect(frame).left - 100);
  });

  it("start a tab merged into a pane that moves where its chip was released", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const bar = rect(frameOf(screen.container, "w0c1p0").querySelector("[data-layout-tab-bar]")!);
    const chip = await dragTab(screen.container, "a", bar.left + 200, bar.top + bar.height / 2);
    expect(useLayoutStore.getState().layout.workspaces[0]!.columns).toHaveLength(1);
    const tab = screen.container.querySelector<HTMLElement>("[data-layout-pane-tab='a']")!;
    const animations = screen.container.getAnimations({ subtree: true });
    const hold = (ms: number) => {
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = ms;
      }
    };
    hold(0);
    expectNear(rect(tab).left, chip.left);
    expectNear(rect(tab).top, chip.top);
    // Its pane uncovers leftwards while it travels, and never leaves it behind.
    for (const ms of [20, 60, 100, 150, 220]) {
      hold(ms);
      const at = rect(tab);
      const frame = frameOf(screen.container, "w0c1p0");
      const covered = Number.parseFloat(getComputedStyle(frame).clipPath.split(" ")[1] ?? "0") || 0;
      expect(at.left, `${ms} ms in`).toBeGreaterThanOrEqual(rect(frame).left - 1);
      expect(at.right, `${ms} ms in`).toBeLessThanOrEqual(rect(frame).right - covered + 1);
    }
    hold(10_000);
    expect(rect(tab).left).toBeLessThan(chip.left - 100);
  });

  it("slide the columns of an overflowing strip from where they showed", async () => {
    using _layout = openWideLayout(["a", "b", "c", "d", "e"]);
    await using screen = await render(<Harness />, { router: false });
    const scroller = screen.container.querySelector<HTMLElement>("[data-layout-strip]")!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    const frame = frameOf(screen.container, "w0c2p0");
    const old = rect(frame);
    await act(() => useLayoutStore.getState().closeTab("b"));
    holdSlides(screen.container);
    expectNear(rect(frame).left, old.left);
    // Whatever the column gained is covered at the start.
    const covered = Number.parseFloat(getComputedStyle(frame).clipPath.split(" ")[1] ?? "0");
    expectNear(rect(frame).width - (covered || 0), old.width);
    holdSlides(screen.container, 10_000);
    expect(rect(frame).left).toBeLessThan(old.left - 100);
  });

  // Pressing a close button focuses its pane, and the neighbour that takes over may be off
  // screen; a scroll part of the way along leaves columns cut off at both edges.
  const cases = ["b", "c", "d", "e"].flatMap((closed) =>
    [-2000, 0, 40, 250].map((back) => [closed, back] as const),
  );
  it.each(cases)(
    "start where they showed when %s closes, scrolled %i px back",
    async (closed, back) => {
      // The case before may have left its camera held at its start.
      settleStripCamera();
      using _layout = openWideLayout(["a", "b", "c", "d", "e"]);
      await using screen = await render(<Harness />, { router: false });
      const stage = screen.container.querySelector<HTMLElement>("[data-layout-stage]")!;
      await act(() => useLayoutStore.getState().focusTab(closed));
      await vi.waitFor(() => expect(stage.getAnimations()).toHaveLength(0));
      const scroller = screen.container.querySelector<HTMLElement>("[data-layout-strip]")!;
      scroller.scrollLeft -= back;
      // Told at once, rather than on the next frame the browser draws.
      scroller.dispatchEvent(new Event("scroll"));
      const shown = () =>
        new Map(
          [...screen.container.querySelectorAll<HTMLElement>("[data-layout-pane-id]")].map(
            (frame) => [frame.dataset.layoutPaneId!, rect(frame).left],
          ),
        );
      const before = shown();
      await act(() => useLayoutStore.getState().closeTab(closed));
      holdSlides(screen.container);
      for (const camera of stage.getAnimations()) {
        camera.pause();
        camera.currentTime = 0;
      }
      for (const [id, left] of shown()) expectNear(left, before.get(id)!);
      // Where the strip showed, the stage still paints: its box clips what lies past it. The
      // gutter at its edge is 8 px.
      const paints = Math.min(rect(stage).right, rect(scroller).right);
      for (const frame of screen.container.querySelectorAll("[data-layout-pane-id]")) {
        expect(Math.min(rect(frame).right, rect(scroller).right)).toBeLessThanOrEqual(paints + 8);
      }
    },
  );

  // A close shortens the strip and the browser clamps its scroll under the running camera.
  it.each(["a", "b", "c"].flatMap((closed) => [60, 150, 300].map((at) => [closed, at] as const)))(
    "start where they showed when %s closes %i ms into a scroll",
    async (closed, at) => {
      settleStripCamera();
      using _layout = openWideLayout(["a", "b", "c"]);
      await using screen = await render(<Harness />, { router: false });
      const stage = screen.container.querySelector<HTMLElement>("[data-layout-stage]")!;
      const scroller = screen.container.querySelector<HTMLElement>("[data-layout-strip]")!;
      await act(() => useLayoutStore.getState().focusTab("c"));
      for (const camera of stage.getAnimations()) {
        camera.pause();
        camera.currentTime = at;
      }
      expect(scroller.scrollLeft).toBeGreaterThan(100);
      const shown = () =>
        new Map(
          [...screen.container.querySelectorAll<HTMLElement>("[data-layout-pane-id]")].map(
            (frame) => [frame.dataset.layoutPaneId!, rect(frame).left],
          ),
        );
      const before = shown();
      await act(() => useLayoutStore.getState().closeTab(closed));
      holdSlides(screen.container);
      // A camera still on its way stays where it was; one sent somewhere new is at its start.
      for (const camera of stage.getAnimations()) camera.pause();
      const off = [...shown()].map(([id, left]) => `${id} ${Math.round(left - before.get(id)!)}`);
      expect(
        [...shown()].every(([id, left]) => Math.abs(left - before.get(id)!) <= 1),
        off.join(", "),
      ).toBe(true);
    },
  );

  it("are at their new places at once when the window is resized", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness />, { router: false });
    const before = rect(frameOf(screen.container, "w0c1p0")).width;
    await screen.rerender(<Harness width={800} />);
    await vi.waitFor(() =>
      expect(rect(frameOf(screen.container, "w0c1p0")).width).toBeLessThan(before - 50),
    );
    expect(paneSlidesOf(screen.container)).toHaveLength(0);
  });
});

describe("a browser page in a pane that moves", () => {
  it("is hidden while its pane would paint it outside what shows, and comes back", async () => {
    using _layout = openLayout([[[["a"]], [["b"]]]]);
    await using screen = await render(<Harness page width={400} />, { router: false });
    const slot = () => screen.container.querySelector("[data-browser-surface-slot='b']")!;
    await vi.waitFor(() => expect(pageOf("b").visible).toBe(true));
    // "b" grows into the space "a" leaves and is uncovered from its old left edge.
    await act(() => useLayoutStore.getState().closeTab("a"));
    holdSlides(screen.container);
    await vi.waitFor(() => expect(pageOf("b").visible).toBe(false));
    holdSlides(screen.container, 10_000);
    await vi.waitFor(() => expect(pageOf("b").visible).toBe(true));
    expectNear(pageOf("b").rect!.width, rect(slot()).width);
  });

  it("follows a pane that only moves, frame by frame", async () => {
    using _layout = openWideLayout(["a", "b", "c", "d", "e"]);
    await using screen = await render(<Harness page width={400} />, { router: false });
    const slot = () => screen.container.querySelector("[data-browser-surface-slot='b']")!;
    await vi.waitFor(() => expect(pageOf("b").visible).toBe(true));
    await act(() => useLayoutStore.getState().closeTab("a"));
    for (const ms of [20, 60, 120]) {
      holdSlides(screen.container, ms);
      await vi.waitFor(() => expectNear(pageOf("b").rect!.x, rect(slot()).left));
    }
  });

  it("follows the strip when only the camera moves", async () => {
    settleStripCamera();
    using _layout = openWideLayout(["a", "b", "c", "d", "e"]);
    await using screen = await render(<Harness page />, { router: false });
    const stage = screen.container.querySelector<HTMLElement>("[data-layout-stage]")!;
    const slot = () => screen.container.querySelector("[data-browser-surface-slot='c']")!;
    await act(() => useLayoutStore.getState().focusTab("c"));
    for (const ms of [40, 120, 200]) {
      for (const camera of stage.getAnimations()) {
        camera.pause();
        camera.currentTime = ms;
      }
      await vi.waitFor(() => expectNear(pageOf("c").rect!.x, rect(slot()).left));
    }
  });

  it("ends where its pane does when the strip stops scrolling before the panes do", async () => {
    settleStripCamera();
    using _layout = openWideLayout(["a", "b", "c", "d", "e"]);
    await using screen = await render(<Harness page />, { router: false });
    const stage = screen.container.querySelector<HTMLElement>("[data-layout-stage]")!;
    const slot = (tabId: string) =>
      screen.container.querySelector(`[data-browser-surface-slot='${tabId}']`)!;
    await act(() => useLayoutStore.getState().focusTab("d"));
    await act(() => useLayoutStore.getState().closeTab("a"));
    // A render that changes no pane's place, while they are still on their way.
    await screen.rerender(<Harness page />);
    // The camera comes to rest at once; the panes go on without it.
    for (const camera of stage.getAnimations()) camera.finish();
    await vi.waitFor(() => expect(paneSlidesOf(screen.container)).toHaveLength(0));
    await vi.waitFor(() => {
      expect(pageOf("d").visible).toBe(true);
      for (const tabId of ["b", "c", "d", "e"]) {
        if (pageOf(tabId).visible) expectNear(pageOf(tabId).rect!.x, rect(slot(tabId)).left);
      }
    });
  });
});
