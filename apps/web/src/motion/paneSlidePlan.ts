/** Where each pane slides from. Pure, so the rules are testable without a browser. */

export type PaneSide = "left" | "right" | "up" | "down";

/** A pane's resting rect in the stage, in px. */
export interface PanePlace {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** How far from its resting rect a pane starts: shifted, and with its new area still covered. */
export interface PaneStart {
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly bottom: number;
}

interface PaneSlide extends PaneStart {
  readonly id: string;
  /** A new pane, which may cross its neighbours on the way in. */
  readonly entering: boolean;
}

/** The gutter between panes, which a new pane also crosses. */
const PANE_GAP_PX = 8;
/** A move under this many pixels is rounding, not a pane changing places. */
const MIN_MOVE_PX = 1;
const AT_REST: PaneStart = { x: 0, y: 0, right: 0, bottom: 0 };

/** The side of `anchor` that `pane` was created on. */
function sideOf(pane: PanePlace, anchor: PanePlace | undefined): PaneSide {
  if (anchor === undefined) return "right";
  const shared =
    Math.min(pane.left + pane.width, anchor.left + anchor.width) - Math.max(pane.left, anchor.left);
  if (shared > pane.width / 2) return pane.top < anchor.top ? "up" : "down";
  return pane.left < anchor.left ? "left" : "right";
}

/** A new pane starts just outside its place; what the camera already carries it is not repeated. */
function entryStart(pane: PanePlace, side: PaneSide, cameraTravel: number): PaneStart {
  const across = pane.width + PANE_GAP_PX;
  const down = pane.height + PANE_GAP_PX;
  switch (side) {
    case "left":
      return { ...AT_REST, x: -Math.max(0, across + Math.min(0, cameraTravel)) };
    case "right":
      return { ...AT_REST, x: Math.max(0, across - Math.max(0, cameraTravel)) };
    case "up":
      return { ...AT_REST, y: -down };
    case "down":
      return { ...AT_REST, y: down };
  }
}

export function planPaneSlides(input: {
  readonly previous: readonly PanePlace[];
  readonly next: readonly PanePlace[];
  /** Where the camera showed before this change, and where it shows on the first frame after. */
  readonly cameraBefore: number;
  readonly cameraNow: number;
  /** How far the camera has yet to go; positive moves the panes leftwards. */
  readonly cameraTravel: number;
  /** Slides still in flight, as their distance from rest now. */
  readonly inFlight: ReadonlyMap<string, PaneStart>;
  /** The pane a new one was made beside, and the side when the drop said it. */
  readonly anchorId: string | null;
  readonly side: PaneSide | null;
}): PaneSlide[] {
  const { previous, next, cameraBefore, cameraNow, inFlight, anchorId } = input;
  if (previous.length === 0) return [];
  const before = new Map(previous.map((pane) => [pane.id, pane]));
  const anchor = next.find((pane) => pane.id === anchorId);
  const slides: PaneSlide[] = [];
  for (const pane of next) {
    const old = before.get(pane.id);
    let start: PaneStart;
    if (old === undefined) {
      start = entryStart(pane, input.side ?? sideOf(pane, anchor), input.cameraTravel);
    } else {
      const flying = inFlight.get(pane.id) ?? AT_REST;
      start = {
        x: old.left + flying.x - cameraBefore - (pane.left - cameraNow),
        y: old.top + flying.y - pane.top,
        right: Math.max(0, pane.width - (old.width - flying.right)),
        bottom: Math.max(0, pane.height - (old.height - flying.bottom)),
      };
    }
    if (Object.values(start).some((value) => Math.abs(value) >= MIN_MOVE_PX)) {
      slides.push({ id: pane.id, entering: old === undefined, ...start });
    }
  }
  return slides;
}

const INSET = /^inset\(([^)]*)\)/;
const SPACES = /\s+/;

/** The right and bottom cover of a computed `clip-path: inset(...)`; 0 when there is none. */
export function parseInset(clipPath: string): { right: number; bottom: number } {
  const match = INSET.exec(clipPath);
  if (!match) return { right: 0, bottom: 0 };
  // One to four lengths, filled in as margin's shorthand is.
  const [top = 0, right = top, bottom = top] = match[1]!
    .trim()
    .split(SPACES)
    .map(Number.parseFloat);
  return { right, bottom };
}
