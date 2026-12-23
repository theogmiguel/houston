import { describe, expect, it } from "vite-plus/test";

import {
  boundOverviewTransform,
  overviewExitScrollLeft,
  overviewSlotStyle,
  overviewZoomedIn,
  overviewZoomedOut,
  overviewRowShift,
  OVERVIEW_COLUMN_GAP,
  OVERVIEW_LABEL_ROOM,
  OVERVIEW_NAME_LINE,
  overviewRowTop,
  OVERVIEW_ROW_GAP,
  selectOverviewStage,
  selectOverviewStartPaneIds,
} from "./overviewStage";
import {
  focusLayoutWorkspaceStep,
  isBlankLayoutWorkspace,
  type LayoutState,
  type LayoutTabContent,
  type LayoutWorkspace,
} from "./layoutModel";

const viewport = { width: 1000, whenNoRoom: "shrink-then-scroll" } as const;
const settings: LayoutTabContent = { kind: "tasks" };

function workspace(id: string, withPane: boolean): LayoutWorkspace {
  return {
    id,
    name: null,
    focusedPaneId: withPane ? `pane-${id}` : null,
    cameraWidth: null,
    columns: withPane
      ? [
          {
            id: `column-${id}`,
            width: 1,
            panes: [
              {
                id: `pane-${id}`,
                size: 1,
                activeTabId: `tab-${id}`,
                tabs: [{ id: `tab-${id}`, content: settings }],
              },
            ],
          },
        ]
      : [],
  };
}

function stack(focusedWorkspaceId: string): LayoutState {
  return {
    workspaces: [workspace("a", true), workspace("b", true), workspace("trailing", false)],
    focusedWorkspaceId,
  };
}

const stageOf = (layout: LayoutState) => selectOverviewStage(layout, viewport, viewport.width);

const box = { left: 100, top: 50, width: 1000, height: 600 };
const windowSize = { width: 1280, height: 800 };

describe("overviewRowShift", () => {
  it("measures how far the map moved when a new workspace opens above it, and back", () => {
    const onFirst = stack("a");
    const onNewAbove = focusLayoutWorkspaceStep(onFirst, -1);
    const backOnFirst = focusLayoutWorkspaceStep(onNewAbove, 1);
    const line = box.height + stageOf(onFirst).gap;
    expect(isBlankLayoutWorkspace(stageOf(onNewAbove).focusedRow.workspace)).toBe(true);
    expect(overviewRowShift(stageOf(onFirst), stageOf(onNewAbove), box).y).toBeCloseTo(line);
    expect(overviewRowShift(stageOf(onNewAbove), stageOf(backOnFirst), box).y).toBeCloseTo(-line);
  });

  it("leaves the map in place when the empty workspace below it shows or hides", () => {
    const onLast = stack("b");
    const onNewBelow = focusLayoutWorkspaceStep(onLast, 1);
    expect(stageOf(onNewBelow).focusedRow.workspace.id).toBe("trailing");
    expect(overviewRowShift(stageOf(onLast), stageOf(onNewBelow), box)).toEqual({ x: 0, y: 0 });
    expect(overviewRowShift(stageOf(onNewBelow), stageOf(onLast), box)).toEqual({ x: 0, y: 0 });
  });
});

describe("selectOverviewStage", () => {
  it("lists every workspace with something in it, plus the empty one only while focused", () => {
    expect(stageOf(stack("a")).rows.map((row) => row.workspace.id)).toEqual(["a", "b"]);
    expect(stageOf(stack("trailing")).rows.map((row) => row.workspace.id)).toEqual([
      "a",
      "b",
      "trailing",
    ]);
  });

  it("scales rows from the window's width, not the strip's", () => {
    const narrowStrip = { ...viewport, width: 500 };
    const stage = selectOverviewStage(stack("a"), narrowStrip, 1000);
    expect(stage.scale).toBeCloseTo(0.3625 * 2);
    expect(stage.gap * stage.scale).toBeCloseTo(OVERVIEW_ROW_GAP);
  });
});

describe("fitting the window", () => {
  const many = (count: number): LayoutState => ({
    workspaces: Array.from({ length: count }, (_, index) => workspace(`w${index}`, true)),
    focusedWorkspaceId: "w0",
  });
  const height = 960;
  const fitted = (count: number, width = 1600) =>
    selectOverviewStage(many(count), { ...viewport, width }, width, height);

  it("shrinks the rows until every workspace is on screen", () => {
    const stage = fitted(4);
    expect(stage.scale).toBeLessThan(0.3625);
    const lines = Math.max(...stage.rows.map((row) => row.line)) + 1;
    const used = lines * (height + stage.gap) * stage.scale;
    expect(used).toBeLessThanOrEqual(height);
  });

  it("stops at the readable minimum, and the map scrolls from there", () => {
    expect(fitted(12).scale).toBe(fitted(30).scale);
    expect(fitted(30).scale * height * 30).toBeGreaterThan(height);
  });
});

const many = (count: number, focused = "w0"): LayoutState => ({
  workspaces: Array.from({ length: count }, (_, index) => workspace(`w${index}`, true)),
  focusedWorkspaceId: focused,
});
const wide = { width: 1320, whenNoRoom: "shrink-then-scroll" } as const;
const screen = { width: 1600, height: 960 };
const wideBox = { left: 280, top: 0, width: 1320, height: 960 };
const columnsOf = (count: number, width = 1600, height = 960) =>
  selectOverviewStage(many(count), { ...wide, width: width - 280 }, width, height).rows.map(
    (row) => row.column,
  );

describe("columns", () => {
  it("takes a second column when that shows the workspaces larger, filling down first", () => {
    const stage = selectOverviewStage(many(4), wide, screen.width, screen.height);
    expect(stage.rows.map((row) => [row.column, row.line])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
    const single = selectOverviewStage(many(4), { ...wide, width: 700 }, 700, screen.height);
    expect(stage.scale).toBeGreaterThan(single.scale);
    const [left, , right] = stage.rows;
    expect((right!.left - (left!.left + left!.stripWidth)) * wide.width * stage.scale).toBeCloseTo(
      OVERVIEW_COLUMN_GAP,
    );
  });

  it("stays in one column when a second would show them no larger", () => {
    expect(columnsOf(1)).toEqual([0]);
    expect(columnsOf(2)).toEqual([0, 1]);
    expect(new Set(columnsOf(4, 700))).toEqual(new Set([0]));
  });

  it("spreads over the most columns once the workspaces no longer all fit", () => {
    expect(columnsOf(12)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
    expect(new Set(columnsOf(30))).toEqual(new Set([0, 1]));
  });

  it("only takes a third column on a very wide window", () => {
    expect(Math.max(...columnsOf(9, 2000, 1200))).toBeLessThan(2);
    expect(Math.max(...columnsOf(9, 3440, 1440))).toBe(2);
  });

  it("zooms in on a row of the second column exactly where the strip is", () => {
    const stage = selectOverviewStage(many(4, "w3"), wide, screen.width, screen.height);
    const row = stage.focusedRow;
    expect([row.column, row.line]).toEqual([1, 1]);
    const transform = overviewZoomedIn(stage, row, 0, wideBox);
    expect(transform).toMatchObject({ scale: 1, folded: true });
    expect(transform.x + row.left * wideBox.width).toBeCloseTo(0);
    expect(transform.y + overviewRowTop(stage, row, wideBox.height)).toBeCloseTo(0);
  });

  it("centers both columns when zoomed out, and keeps either within reach", () => {
    const stage = selectOverviewStage(many(4, "w3"), wide, screen.width, screen.height);
    const transform = overviewZoomedOut(stage, wideBox, screen);
    const onScreen = (share: number) =>
      wideBox.left + transform.x + transform.scale * share * wideBox.width;
    const first = stage.rows[0]!;
    const last = stage.rows[3]!;
    expect((onScreen(first.left) + onScreen(last.left + last.stripWidth)) / 2).toBeCloseTo(
      screen.width / 2,
    );
    expect(boundOverviewTransform(stage, wideBox, transform, 0, screen)).toMatchObject({
      x: transform.x,
      y: transform.y,
    });
  });
});

describe("stacked panes", () => {
  const stackedPanes = (): LayoutState => {
    const top = workspace("a", true);
    const column = top.columns[0]!;
    const pane = column.panes[0]!;
    return {
      workspaces: [
        {
          ...top,
          columns: [
            {
              ...column,
              panes: [
                { ...pane, size: 0.5 },
                { ...pane, id: "under", size: 0.5 },
              ],
            },
          ],
        },
        workspace("b", true),
      ],
      focusedWorkspaceId: "b",
    };
  };

  it("parts them by a label's room and moves the lines below down by it", () => {
    const stage = stageOf(stackedPanes());
    const [first, second] = stage.rows;
    expect([first!.depth, second!.depth, second!.depthAbove]).toEqual([1, 0, 1]);
    expect(stage.spread * stage.scale).toBeCloseTo(OVERVIEW_LABEL_ROOM);
    expect(overviewRowTop(stage, second!, 600)).toBeCloseTo(600 + stage.gap + stage.spread);
    expect(overviewZoomedIn(stage, second!, 0, box).y).toBeCloseTo(
      -(600 + stage.gap + stage.spread),
    );
  });
});

describe("stage transforms", () => {
  it("zooms in on a row by moving its top-left to the strip's", () => {
    const stage = stageOf(stack("b"));
    const row = stage.rows[1]!;
    const transform = overviewZoomedIn(stage, row, 0, box);
    expect(transform.scale).toBe(1);
    expect(transform.y).toBe(-(box.height + stage.gap));
    expect(transform.x).toBeCloseTo(-((1 - row.stripWidth) / 2) * box.width);
  });

  it("centers the whole stack, with its name lines, when every row fits", () => {
    const stage = stageOf(stack("a"));
    const transform = overviewZoomedOut(stage, box, windowSize);
    expect(transform.scale).toBe(stage.scale);
    const left = transform.x + box.left;
    const right = left + transform.scale * box.width;
    expect((left + right) / 2).toBeCloseTo(windowSize.width / 2);
    const top = transform.y + box.top - OVERVIEW_NAME_LINE;
    const bottom =
      transform.y + box.top + transform.scale * (box.height * 2 + stage.gap) + OVERVIEW_LABEL_ROOM;
    expect((top + bottom) / 2).toBeCloseTo(windowSize.height / 2);
  });

  it("centers the focused row when the stack is taller than the window", () => {
    const stage = stageOf(stack("b"));
    const short = { width: 1280, height: 300 };
    const transform = overviewZoomedOut(stage, box, short);
    const rowCenter = transform.y + box.top + transform.scale * (box.height * 1.5 + stage.gap);
    expect(rowCenter).toBeCloseTo(short.height / 2);
  });

  it("keeps the stage within reach of its first and last rows", () => {
    const stage = stageOf(stack("a"));
    const far = { x: 1e6, y: -1e6, scale: stage.scale };
    const bounded = boundOverviewTransform(stage, box, far, 0, windowSize);
    expect(Math.abs(bounded.x)).toBeLessThan(windowSize.width * 2);
    expect(Math.abs(bounded.y)).toBeLessThan(windowSize.height * 4);
  });
});

describe("exit scroll", () => {
  it("starts at the left for a workspace the strip did not show", () => {
    const row = stageOf(stack("a")).rows[0]!;
    const entry = { scrollLeft: 400, workspaceId: "other", rowOffset: 0 };
    expect(overviewExitScrollLeft(row, 1000, entry)).toBe(0);
  });

  it("never scrolls past a strip that fits the window", () => {
    const row = stageOf(stack("a")).rows[0]!;
    const entry = { scrollLeft: 400, workspaceId: "a", rowOffset: 0 };
    expect(overviewExitScrollLeft(row, 1000, entry)).toBe(0);
  });

  it("names the first pane of every row as where the window starts when nothing scrolled", () => {
    const stage = stageOf(stack("a"));
    const entry = { scrollLeft: 0, workspaceId: "a", rowOffset: 0 };
    expect([...selectOverviewStartPaneIds(stage, 1000, entry)].toSorted()).toEqual([
      "pane-a",
      "pane-b",
    ]);
  });
});

describe("overviewSlotStyle", () => {
  it("insets a pane by the edge only on the sides that have a neighbor", () => {
    const stage = stageOf(stack("a"));
    const row = stage.rows[0]!;
    const slot = {
      ...row.slots[0]!,
      hasLeft: true,
      hasRight: false,
      hasAbove: false,
      hasBelow: false,
    };
    const style = overviewSlotStyle(stage, row, slot, "4px");
    expect(style.left).toContain("+ 4px");
    expect(style.width).toContain("- 4px - 0px");
    expect(style.top).toContain("+ 0px");
  });
});
