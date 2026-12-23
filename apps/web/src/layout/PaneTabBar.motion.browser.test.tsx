import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../test/render";
import { configureMotion } from "../motion/registry";
import { noteTabDrop } from "../motion/tabDrop";
import { buildLayout } from "./layoutFixtures";
import { createLayoutNewTabContent } from "./layoutActions";
import { useLayoutStore } from "./layoutStore";
import { LayoutPaneTabBar } from "./PaneTabBar";

const PANE = "w0c0p0";

/** Puts one pane of `tabs` in the store for one test. */
function openTabs(tabs: string[]): Disposable {
  const reset = () => {
    useLayoutStore.getState().reset();
    configureMotion({ off: false });
  };
  reset();
  useLayoutStore.getState().setLayoutFromServer(buildLayout([[[tabs]]]));
  return { [Symbol.dispose]: reset };
}

function Bar({
  width = 700,
  titles = {},
}: {
  width?: number;
  titles?: Readonly<Record<string, string>>;
}) {
  const pane = useLayoutStore((state) => state.layout.workspaces[0]!.columns[0]!.panes[0]!);
  return (
    <div style={{ width, position: "relative" }}>
      <LayoutPaneTabBar
        paneId={PANE}
        tabs={pane.tabs}
        activeTabId={pane.activeTabId}
        placement="pane"
        tabLabel={(tab) => ({ title: titles[tab.id] ?? `Thread ${tab.id}` })}
        onAdd={() => {}}
      />
    </div>
  );
}

const itemOf = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(`[data-layout-tab-key="${key}"]`)!;
const leftOf = (container: HTMLElement, key: string) =>
  itemOf(container, key).getBoundingClientRect().left;
const stripOf = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-layout-tab-strip]")!;

/** The slides in flight; colour transitions are not among them. */
const slidesOf = (container: HTMLElement) =>
  container
    .getAnimations({ subtree: true })
    .filter((animation) => !(animation instanceof CSSTransition));

/** Holds every slide `ms` in, so positions can be read. */
function holdSlides(container: HTMLElement, ms = 0): void {
  for (const animation of slidesOf(container)) {
    animation.pause();
    animation.currentTime = ms;
  }
}

const close = (tabId: string) => act(() => useLayoutStore.getState().closeTab(tabId));
const move = (tabId: string, index: number) =>
  act(() => useLayoutStore.getState().moveTab(tabId, { kind: "pane", paneId: PANE, index }));

function expectStartsAt(container: HTMLElement, key: string, left: number): void {
  expect(Math.abs(leftOf(container, key) - left)).toBeLessThanOrEqual(1);
}

describe("tabs that change place", () => {
  it("start where they were and take the sidebar's 160 ms, with the + button", async () => {
    using _layout = openTabs(["a", "b", "c"]);
    await using screen = await render(<Bar />, { router: false });
    const before = { c: leftOf(screen.container, "c"), add: leftOf(screen.container, "+") };
    await close("b");
    const slides = slidesOf(screen.container);
    expect(slides.map((slide) => slide.effect!.getTiming().duration)).toEqual([160, 160]);
    holdSlides(screen.container);
    expectStartsAt(screen.container, "c", before.c);
    expectStartsAt(screen.container, "+", before.add);
  });

  it("draw a new tab over the + button that slides out from under it", async () => {
    using _layout = openTabs(["a"]);
    await using screen = await render(<Bar />, { router: false });
    await act(() => useLayoutStore.getState().openTab(createLayoutNewTabContent(PANE)));
    const added = screen.container.querySelector("[data-layout-tab-slot]:last-of-type")!;
    holdSlides(screen.container);
    const plus = itemOf(screen.container, "+").getBoundingClientRect();
    const hit = document.elementFromPoint(plus.left + plus.width / 2, plus.top + plus.height / 2);
    expect(added.contains(hit)).toBe(true);
  });

  it("start where they were after a reorder", async () => {
    using _layout = openTabs(["a", "b", "c"]);
    await using screen = await render(<Bar />, { router: false });
    const before = ["a", "b", "c"].map((key) => leftOf(screen.container, key));
    await move("c", 0);
    holdSlides(screen.container);
    ["a", "b", "c"].forEach((key, index) => expectStartsAt(screen.container, key, before[index]!));
  });

  it("slide after a title that changes width", async () => {
    using _layout = openTabs(["a", "b"]);
    await using screen = await render(<Bar />, { router: false });
    const before = leftOf(screen.container, "b");
    await screen.rerender(<Bar titles={{ a: "A much longer title" }} />);
    holdSlides(screen.container);
    expectStartsAt(screen.container, "b", before);
  });

  it("continue from where they are on screen when moved again", async () => {
    using _layout = openTabs(["a", "b", "c", "d"]);
    await using screen = await render(<Bar />, { router: false });
    await close("a");
    holdSlides(screen.container, 40);
    const midway = leftOf(screen.container, "d");
    await close("b");
    holdSlides(screen.container);
    expectStartsAt(screen.container, "d", midway);
  });

  it("slides a dropped tab from where its chip was released", async () => {
    using _layout = openTabs(["a", "b", "c"]);
    await using screen = await render(<Bar />, { router: false });
    const chip = { left: 320, top: 60 };
    noteTabDrop("c", chip);
    await move("c", 0);
    holdSlides(screen.container);
    const rect = itemOf(screen.container, "c").getBoundingClientRect();
    expect(Math.abs(rect.left - chip.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(rect.top - chip.top)).toBeLessThanOrEqual(1);
  });

  it.each([
    ["left of", -200],
    ["right of", 900],
  ])("starts a tab dropped %s a bar that scrolls at the bar's visible edge", async (_side, x) => {
    using _layout = openTabs(["a", "b", "c", "d", "e", "f", "g", "h"]);
    await using screen = await render(<Bar width={300} />, { router: false });
    noteTabDrop("c", { left: x, top: 90 });
    await move("c", 1);
    holdSlides(screen.container);
    const tab = itemOf(screen.container, "c").getBoundingClientRect();
    const strip = stripOf(screen.container).getBoundingClientRect();
    expect(tab.left).toBeGreaterThanOrEqual(strip.left - 1);
    expect(tab.right).toBeLessThanOrEqual(strip.right + 1);
    expect(Math.abs(tab.top - strip.top)).toBeLessThanOrEqual(strip.height - tab.height + 1);
  });

  it("are at their final places at once with Animations off", async () => {
    using _layout = openTabs(["a", "b", "c"]);
    configureMotion({ off: true });
    await using screen = await render(<Bar />, { router: false });
    const first = leftOf(screen.container, "a");
    await close("a");
    expect(slidesOf(screen.container)).toHaveLength(0);
    expectStartsAt(screen.container, "b", first);
  });

  it("do not slide when the strip is only scrolled", async () => {
    using _layout = openTabs(["a", "b", "c", "d", "e", "f"]);
    await using screen = await render(<Bar width={300} />, { router: false });
    stripOf(screen.container).scrollLeft = 80;
    await screen.rerender(<Bar width={300} />);
    expect(slidesOf(screen.container)).toHaveLength(0);
  });

  it("reveal the active tab at the scroll it would reach with no slide", async () => {
    const tabs = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const scrollAfter = async (off: boolean) => {
      using _layout = openTabs(tabs);
      configureMotion({ off });
      await using screen = await render(<Bar width={300} />, { router: false });
      await close("b");
      holdSlides(screen.container);
      await act(() => useLayoutStore.getState().focusTab("f"));
      return stripOf(screen.container).scrollLeft;
    };
    const resting = await scrollAfter(true);
    expect(resting).toBeGreaterThan(0);
    expect(Math.abs((await scrollAfter(false)) - resting)).toBeLessThanOrEqual(1);
  });
});
