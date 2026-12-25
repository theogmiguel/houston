/**
 * The overview's stage: every workspace laid out at full size, one row per workspace in one or
 * more columns, in units of the strip's own box. The zoom only transforms it, so everything here is arithmetic over the
 * layout and the window's size.
 */
import type { CSSProperties } from "react";

import {
  isBlankLayoutWorkspace,
  selectLayoutPaneSlots,
  selectWindowStartPaneId,
  type LayoutPaneSlot,
  type LayoutState,
  type LayoutViewport,
  type LayoutWorkspace,
} from "./layoutModel";

/** The largest share of the window a window-wide pane takes zoomed out. */
const OVERVIEW_SCALE = 0.3625;
/** Widest share of the window a zoomed-out row may take, so its edges stay on screen. */
const OVERVIEW_MAX_ROW_SHARE = 0.92;
/** On-screen px under a pane for its label: two title lines and a note. */
export const OVERVIEW_LABEL_ROOM = 64;
/** On-screen px of the name line above a row, with its air. */
export const OVERVIEW_NAME_LINE = 28;
/** On-screen px between workspace rows: one row's labels and the next one's name. */
export const OVERVIEW_ROW_GAP = OVERVIEW_LABEL_ROOM + OVERVIEW_NAME_LINE;
/** On-screen px between columns of workspaces, so two maps do not read as one row. */
export const OVERVIEW_COLUMN_GAP = 40;
/** Below this a pane is under 140px tall on a 1000px window and cannot be told from another. */
const OVERVIEW_MIN_SCALE = 0.14;
/** Narrower than this a second column would leave titles no room. */
const OVERVIEW_NARROW_WIDTH = 720;
/** A third column only reads from this width, where each still gets about 800px. */
const OVERVIEW_WIDE_WIDTH = 2400;
/** On-screen px the window controls and the key footer keep from the rows. */
const OVERVIEW_CHROME_HEIGHT = 112;

export interface OverviewRow {
  workspace: LayoutWorkspace;
  /** Order in the map: down a column, then on to the next one. */
  index: number;
  stripWidth: number;
  /** The row's cell: its column, and its line from the top. */
  column: number;
  line: number;
  /** The row's left edge on the stage, as a share of the strip's width. */
  left: number;
  /** Panes stacked under the first, at most, in this row. */
  depth: number;
  /** Stacked panes the lines above this one make room for. */
  depthAbove: number;
  slots: LayoutPaneSlot[];
}

export interface OverviewStageLayout {
  rows: OverviewRow[];
  focusedRow: OverviewRow;
  scale: number;
  /** Unscaled px between lines, so the row gap shows at its on-screen size. */
  gap: number;
  /** Unscaled px a pane moves down for each pane stacked above it, clearing that pane's label. */
  spread: number;
}

export interface StageTransform {
  x: number;
  y: number;
  scale: number;
  /** Stacked panes sit as the strip has them: the pose the zoom starts and lands on. */
  folded?: boolean;
}

/** The part of a `DOMRect` the stage math reads. */
export interface StageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface WindowSize {
  width: number;
  height: number;
}

/** Where the strip was scrolled, which workspace it showed, and how far a switch had carried it. */
export interface OverviewEntry {
  scrollLeft: number;
  workspaceId: string;
  rowOffset: number;
}

/** An empty workspace only shows while it is the focused one. */
export function overviewWorkspaces(layout: LayoutState): LayoutWorkspace[] {
  return layout.workspaces.filter(
    (workspace) => !isBlankLayoutWorkspace(workspace) || workspace.id === layout.focusedWorkspaceId,
  );
}

/** Panes above `slot` in its column of the row. */
export function overviewSlotDepth(slots: readonly LayoutPaneSlot[], slot: LayoutPaneSlot): number {
  return slots.filter(
    (other) => other.rect.left === slot.rect.left && other.rect.top < slot.rect.top,
  ).length;
}

/**
 * `windowWidth` and `windowHeight` are the window's px size; `viewport.width` the strip's, the
 * unit rows are laid out in. Workspaces take the number of columns that shows them largest,
 * and once not all of them fit at the readable minimum, the one that shows the most.
 */
export function selectOverviewStage(
  layout: LayoutState,
  viewport: LayoutViewport,
  windowWidth: number,
  windowHeight = Number.POSITIVE_INFINITY,
): OverviewStageLayout {
  const measured = overviewWorkspaces(layout).map((workspace, index) => {
    // A blank workspace shows as an empty row, with no pane for its launcher.
    const { slots, stripWidth } = selectLayoutPaneSlots(
      isBlankLayoutWorkspace(workspace) ? { ...workspace, columns: [] } : workspace,
      viewport,
    );
    const depth = Math.max(0, ...slots.map((slot) => overviewSlotDepth(slots, slot)));
    return { workspace, index, slots, stripWidth, depth };
  });
  const stripPx = viewport.width > 0 ? viewport.width : windowWidth;
  const toWindow = windowWidth / stripPx;
  const share = Math.min(OVERVIEW_MAX_ROW_SHARE, (windowWidth - OVERVIEW_COLUMN_GAP) / windowWidth);
  const maxColumns =
    windowWidth < OVERVIEW_NARROW_WIDTH ? 1 : windowWidth < OVERVIEW_WIDE_WIDTH ? 2 : 3;

  const arrange = (columns: number) => {
    const perColumn = Math.max(1, Math.ceil(measured.length / columns));
    const cells = measured.map((row, index) => ({
      ...row,
      column: Math.floor(index / perColumn),
      line: index % perColumn,
    }));
    const widths = Array.from({ length: (cells.at(-1)?.column ?? 0) + 1 }, (_, column) =>
      Math.max(1, ...cells.filter((row) => row.column === column).map((row) => row.stripWidth)),
    );
    const lineDepths = Array.from({ length: Math.min(perColumn, cells.length) }, (_, line) =>
      Math.max(0, ...cells.filter((row) => row.line === line).map((row) => row.depth)),
    );
    const totalWidth = widths.reduce((sum, width) => sum + width, 0);
    const widthBound =
      (share * windowWidth - (widths.length - 1) * OVERVIEW_COLUMN_GAP) / (totalWidth * stripPx);
    const largest = Math.min(OVERVIEW_SCALE * toWindow, widthBound);
    const labels =
      lineDepths.length * OVERVIEW_ROW_GAP +
      lineDepths.reduce((sum, depth) => sum + depth, 0) * OVERVIEW_LABEL_ROOM;
    // A row is about as tall as the window, so this is the scale at which all of them fit.
    const fitting = Number.isFinite(windowHeight)
      ? (windowHeight - OVERVIEW_CHROME_HEIGHT - labels) / (lineDepths.length * windowHeight)
      : largest;
    const scale = Math.min(largest, Math.max(fitting, OVERVIEW_MIN_SCALE * toWindow));
    return { cells, widths, lineDepths, scale, fits: fitting >= scale };
  };

  let best = arrange(1);
  for (let columns = 2; columns <= maxColumns; columns += 1) {
    const next = arrange(columns);
    const larger = next.scale > best.scale + 1e-9;
    if (larger || (!best.fits && next.scale > best.scale - 1e-9)) best = next;
  }
  const { cells, widths, lineDepths, scale } = best;
  const columnGap = OVERVIEW_COLUMN_GAP / scale / stripPx;
  const total = widths.reduce((sum, width) => sum + width, 0) + (widths.length - 1) * columnGap;
  const lefts = widths.map(
    (_, column) =>
      (1 - total) / 2 + widths.slice(0, column).reduce((sum, width) => sum + width + columnGap, 0),
  );
  const rows: OverviewRow[] = cells.map((row) => ({
    ...row,
    left: lefts[row.column]!,
    depthAbove: lineDepths.slice(0, row.line).reduce((sum, depth) => sum + depth, 0),
  }));
  const focusedRow = rows.find((row) => row.workspace.id === layout.focusedWorkspaceId) ?? rows[0]!;
  return {
    rows,
    focusedRow,
    scale,
    gap: OVERVIEW_ROW_GAP / scale,
    spread: OVERVIEW_LABEL_ROOM / scale,
  };
}

/** The row's top edge on the stage, for a strip box `height` tall. */
export function overviewRowTop(
  stage: Pick<OverviewStageLayout, "gap" | "spread">,
  row: Pick<OverviewRow, "line" | "depthAbove">,
  height: number,
): number {
  return row.line * (height + stage.gap) + row.depthAbove * stage.spread;
}

/** The same edge as a CSS length, where a percentage is of the strip box's height. */
export function overviewRowTopCss(
  stage: Pick<OverviewStageLayout, "gap" | "spread">,
  row: Pick<OverviewRow, "line" | "depthAbove">,
): string {
  return `calc(${row.line * 100}% + ${row.line * stage.gap + row.depthAbove * stage.spread}px)`;
}

/** How far the rows both stages hold have moved, as when a new workspace opens above the map. */
export function overviewRowShift(
  previous: OverviewStageLayout | null,
  next: OverviewStageLayout,
  box: Pick<StageBox, "width" | "height">,
): { x: number; y: number } {
  for (const row of next.rows) {
    const before = previous?.rows.find((candidate) => candidate.workspace.id === row.workspace.id);
    if (!previous || !before) continue;
    return {
      x: (row.left - before.left) * box.width,
      y: overviewRowTop(next, row, box.height) - overviewRowTop(previous, before, box.height),
    };
  }
  return { x: 0, y: 0 };
}

export function overviewRowBox(stage: OverviewStageLayout, row: OverviewRow): CSSProperties {
  return {
    left: `${row.left * 100}%`,
    top: overviewRowTopCss(stage, row),
    width: `${row.stripWidth * 100}%`,
    height: "100%",
  };
}

/** A pane's box on the stage; `edge` is the half gap on each side with a neighbor. */
export function overviewSlotStyle(
  stage: OverviewStageLayout,
  row: OverviewRow,
  slot: LayoutPaneSlot,
  edge: string,
): CSSProperties {
  const side = (has: boolean) => (has ? edge : "0px");
  const left = row.left + slot.rect.left * row.stripWidth;
  const top = (row.line + slot.rect.top) * 100;
  const offset = row.line * stage.gap + row.depthAbove * stage.spread;
  return {
    left: `calc(${left * 100}% + ${side(slot.hasLeft)})`,
    top: `calc(${top}% + ${offset}px + ${side(slot.hasAbove)})`,
    width: `calc(${slot.rect.width * row.stripWidth * 100}% - ${side(slot.hasLeft)} - ${side(slot.hasRight)})`,
    height: `calc(${slot.rect.height * 100}% - ${side(slot.hasAbove)} - ${side(slot.hasBelow)})`,
  };
}

/**
 * Where the strip will scroll when the overview zooms into `row`: where it
 * was if that workspace was on screen, moved just enough to show its
 * focused pane.
 */
export function overviewExitScrollLeft(
  row: OverviewRow,
  width: number,
  entry: OverviewEntry,
): number {
  const stripPx = row.stripWidth * width;
  let scroll = row.workspace.id === entry.workspaceId ? entry.scrollLeft : 0;
  const slot = row.slots.find((candidate) => candidate.paneId === row.workspace.focusedPaneId);
  if (slot) {
    const left = slot.rect.left * stripPx;
    const right = left + slot.rect.width * stripPx;
    if (left < scroll) scroll = left;
    else if (right > scroll + width) scroll = Math.min(left, right - width);
  }
  return Math.max(0, Math.min(stripPx - width, scroll));
}

export function selectOverviewStartPaneIds(
  stage: OverviewStageLayout,
  width: number,
  entry: OverviewEntry,
): ReadonlySet<string> {
  const startPaneIds = new Set<string>();
  for (const row of stage.rows) {
    const stripPx = row.stripWidth * width;
    const startPaneId = selectWindowStartPaneId(
      row.slots,
      overviewExitScrollLeft(row, width, entry),
      stripPx,
    );
    for (const slot of row.slots) {
      if (startPaneId === null ? !slot.hasLeft && !slot.hasAbove : slot.paneId === startPaneId) {
        startPaneIds.add(slot.paneId);
      }
    }
  }
  return startPaneIds;
}

/** The stage as the window shows it outside the overview: `row` scrolled to `scroll`. */
export function overviewZoomedIn(
  stage: OverviewStageLayout,
  row: OverviewRow,
  scroll: number,
  box: StageBox,
): StageTransform {
  return {
    x: -(row.left * box.width + scroll),
    y: -overviewRowTop(stage, row, box.height),
    scale: 1,
    folded: true,
  };
}

/** The stage's edges around every row, name lines and labels included, at `scale`. */
function mapBounds(stage: OverviewStageLayout, box: StageBox, scale: number) {
  const left = Math.min(...stage.rows.map((row) => row.left));
  const right = Math.max(...stage.rows.map((row) => row.left + row.stripWidth));
  return {
    left: left * box.width,
    right: right * box.width,
    top: -OVERVIEW_NAME_LINE / scale,
    bottom:
      Math.max(
        ...stage.rows.map(
          (row) => overviewRowTop(stage, row, box.height) + box.height + row.depth * stage.spread,
        ),
      ) + labelRoom(scale),
  };
}

/**
 * The stage zoomed out: the whole map centered in the window when it fits, else the focused row.
 * A closer zoom centers the focused pane.
 */
export function overviewZoomedOut(
  stage: OverviewStageLayout,
  box: StageBox,
  window: WindowSize,
  scale = stage.scale,
): StageTransform {
  const row = stage.focusedRow;
  const fitted = scale === stage.scale;
  const slot = fitted
    ? null
    : row.slots.find((candidate) => candidate.paneId === row.workspace.focusedPaneId);
  const bounds = mapBounds(stage, box, scale);
  const centerX = slot
    ? (row.left + (slot.rect.left + slot.rect.width / 2) * row.stripWidth) * box.width
    : (bounds.left + bounds.right) / 2;
  const mapFits =
    fitted && (bounds.bottom - bounds.top) * scale <= window.height - OVERVIEW_CHROME_HEIGHT;
  const centerY = mapFits
    ? (bounds.top + bounds.bottom) / 2
    : overviewRowTop(stage, row, box.height) +
      (slot
        ? (slot.rect.top + slot.rect.height / 2) * box.height +
          overviewSlotDepth(row.slots, slot) * stage.spread
        : box.height / 2);
  return {
    x: window.width / 2 - box.left - scale * centerX,
    y: window.height / 2 - box.top - scale * centerY,
    scale,
  };
}

/** Stage px the label under the last row takes. */
function labelRoom(scale: number): number {
  return OVERVIEW_LABEL_ROOM / scale;
}

/** Reach either end of the real rows without panning the entire stage out of view. */
export function boundOverviewTransform(
  stage: OverviewStageLayout,
  box: StageBox,
  transform: StageTransform,
  footerHeight: number,
  window: WindowSize,
): StageTransform {
  const map = mapBounds(stage, box, transform.scale);
  const bound = (value: number, start: number, end: number, origin: number, extent: number) => {
    const near = OVERVIEW_ROW_GAP - origin - transform.scale * start;
    const far =
      Math.max(OVERVIEW_ROW_GAP, extent - OVERVIEW_ROW_GAP) - origin - transform.scale * end;
    return Math.max(Math.min(near, far), Math.min(Math.max(near, far), value));
  };
  return {
    ...transform,
    x: bound(transform.x, map.left, map.right, box.left, window.width),
    y: bound(transform.y, map.top, map.bottom, box.top, window.height - footerHeight),
  };
}
