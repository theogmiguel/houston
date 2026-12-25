import { describe, expect, it } from "vite-plus/test";

import { buildLayout } from "./layoutFixtures";
import {
  closeLayoutTabs,
  moveLayoutTabs,
  selectFocusedWorkspace,
  type LayoutState,
} from "./layoutModel";

/** Columns of panes as tab ids, each pane's active tab starred. */
const shapeOf = (state: LayoutState) =>
  selectFocusedWorkspace(state).columns.map((column) =>
    column.panes.map((pane) =>
      pane.tabs.map((tab) => (tab.id === pane.activeTabId ? `${tab.id}*` : tab.id)),
    ),
  );

describe("closeLayoutTabs", () => {
  it("closes the group in one update and keeps the active slot", () => {
    const layout = buildLayout([[[["a", "b", "c", "d"]]]]);
    expect(shapeOf(closeLayoutTabs(layout, ["a", "b"]))).toEqual([[["c*", "d"]]]);
  });

  it("keeps an active tab outside the group", () => {
    const layout = buildLayout([[[["a", "b", "c"]]]]);
    expect(shapeOf(closeLayoutTabs(layout, ["b", "c"]))).toEqual([[["a*"]]]);
  });

  it("drops a pane whose every tab closes and focuses its neighbor", () => {
    const layout = buildLayout([[[["a", "b"]], [["c"]]]]);
    const closed = closeLayoutTabs(layout, ["a", "b"]);
    expect(shapeOf(closed)).toEqual([[["c*"]]]);
    expect(selectFocusedWorkspace(closed).focusedPaneId).toBe("w0c1p0");
  });

  it("leaves a launcher when the group is the window's last tabs", () => {
    const layout = buildLayout([[[["a", "b"]]]]);
    const [column] = shapeOf(closeLayoutTabs(layout, ["a", "b"]));
    expect(column).toHaveLength(1);
    expect(column![0]).toHaveLength(1);
    expect(column![0]![0]).not.toMatch(/^[ab]/);
  });

  it("ignores ids outside the first named tab's pane", () => {
    const layout = buildLayout([[[["a", "b"]], [["c", "d"]]]]);
    expect(shapeOf(closeLayoutTabs(layout, ["a", "b", "c"]))).toEqual([[["c*", "d"]]]);
  });

  it("returns the layout untouched for no ids or unknown ids", () => {
    const layout = buildLayout([[[["a", "b"]]]]);
    expect(closeLayoutTabs(layout, [])).toBe(layout);
    expect(closeLayoutTabs(layout, ["gone"])).toBe(layout);
  });
});

describe("moveLayoutTabs", () => {
  it("reorders the group together within its pane", () => {
    const layout = buildLayout([[[["a", "b", "c", "d"]]]]);
    const moved = moveLayoutTabs(layout, ["b", "d"], { kind: "pane", paneId: "w0c0p0", index: 0 });
    expect(shapeOf(moved)).toEqual([[["b*", "d", "a", "c"]]]);
  });

  it("is a no-op reorder when the group already sits there", () => {
    const layout = buildLayout([[[["a", "b", "c"]]]]);
    const moved = moveLayoutTabs(layout, ["a", "b"], { kind: "pane", paneId: "w0c0p0", index: 0 });
    expect(shapeOf(moved)).toEqual(shapeOf(layout));
  });

  it("moves the group into another pane at an index", () => {
    const layout = buildLayout([[[["a", "b", "c"]], [["x", "y"]]]]);
    const moved = moveLayoutTabs(layout, ["a", "c"], { kind: "pane", paneId: "w0c1p0", index: 1 });
    expect(shapeOf(moved)).toEqual([[["b*"]], [["x", "a*", "c", "y"]]]);
  });

  it("drops the source pane when the whole group leaves it", () => {
    const layout = buildLayout([[[["a", "b"]], [["x"]]]]);
    const moved = moveLayoutTabs(layout, ["a", "b"], { kind: "pane", paneId: "w0c1p0" });
    expect(shapeOf(moved)).toEqual([[["x", "a*", "b"]]]);
  });

  it("moves the group into one new column", () => {
    const layout = buildLayout([[[["a", "b", "c"]]]]);
    const moved = moveLayoutTabs(layout, ["b", "c"], {
      kind: "column",
      workspaceId: "w0",
      index: 1,
    });
    expect(shapeOf(moved)).toEqual([[["a*"]], [["b*", "c"]]]);
  });

  it("splits the group into one new pane beside the source", () => {
    const layout = buildLayout([[[["a", "b", "c"]]]]);
    const moved = moveLayoutTabs(layout, ["b", "c"], {
      kind: "split",
      paneId: "w0c0p0",
      side: "down",
    });
    expect(shapeOf(moved)).toEqual([[["a*"], ["b*", "c"]]]);
  });

  it("refuses to split a pane with all of its own tabs", () => {
    const layout = buildLayout([[[["a", "b"]]]]);
    expect(
      moveLayoutTabs(layout, ["a", "b"], { kind: "split", paneId: "w0c0p0", side: "right" }),
    ).toBe(layout);
  });

  it("moves a lone requested tab as a single move", () => {
    const layout = buildLayout([[[["a", "b"]], [["x"]]]]);
    const moved = moveLayoutTabs(layout, ["a"], { kind: "pane", paneId: "w0c1p0" });
    expect(shapeOf(moved)).toEqual([[["b*"]], [["x", "a*"]]]);
  });
});
