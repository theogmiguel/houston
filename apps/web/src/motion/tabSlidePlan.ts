/** Where each tab of a bar slides from. Pure, so the rules are testable without a browser. */

/** A tab, or the `+` button, as the last render left it. */
export interface TabPlace {
  readonly key: string;
  /** Resting left in the bar's content, before the strip's scroll. */
  readonly left: number;
  /** The strip's scroll, or 0 for what does not scroll. */
  readonly scroll: number;
  readonly width: number;
  readonly active: boolean;
}

export interface TabSlide {
  readonly key: string;
  /** Start offsets from the new resting place, in px. */
  readonly x: number;
  readonly y: number;
}

/** A move under this many pixels is rounding, not a tab changing places. */
const MIN_MOVE_PX = 1;

/**
 * `order`: tabs were opened, closed or moved. `widths`: a title changed size. `none`: whatever
 * moved, a scroll or a resize did it, and nothing slides.
 */
export function tabBarChange(
  previous: readonly TabPlace[],
  next: readonly TabPlace[],
): "order" | "widths" | "none" {
  if (previous.length !== next.length) return "order";
  if (next.some((place, index) => place.key !== previous[index]!.key)) return "order";
  // Becoming active or inactive changes a tab's width by a hair; sliding after it reads as a wobble.
  const renamed = next.some((place, index) => {
    const old = previous[index]!;
    return place.active === old.active && Math.abs(place.width - old.width) >= MIN_MOVE_PX;
  });
  return renamed ? "widths" : "none";
}

/**
 * A tab starts where it was on screen, including a slide still in flight. A title change ignores
 * the scroll, which jumps to reveal the active tab as it does without a slide.
 */
export function planTabSlides(input: {
  readonly previous: readonly TabPlace[];
  readonly next: readonly TabPlace[];
  readonly inFlight: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
}): TabSlide[] {
  const { previous, next, inFlight } = input;
  const change = tabBarChange(previous, next);
  const before = new Map(previous.map((place) => [place.key, place]));
  const slides: TabSlide[] = [];
  for (const place of next) {
    const old = before.get(place.key);
    if (old === undefined) continue;
    const flying = inFlight.get(place.key) ?? { x: 0, y: 0 };
    const scrolled = change === "order" ? old.scroll - place.scroll : 0;
    const x = old.left + flying.x - place.left - scrolled;
    const y = flying.y;
    if (Math.abs(x) >= MIN_MOVE_PX || Math.abs(y) >= MIN_MOVE_PX) {
      slides.push({ key: place.key, x, y });
    }
  }
  return slides;
}
