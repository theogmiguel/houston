/** Where a dragged tab's chip was let go, for the bar that takes the tab to slide it from. */

/** A release the next render did not use is forgotten. */
const LIFETIME_MS = 1000;

let drop: { tabId: string; left: number; top: number; at: number } | null = null;

export function noteTabDrop(tabId: string, chip: { left: number; top: number }): void {
  drop = { tabId, left: chip.left, top: chip.top, at: performance.now() };
}

export function forgetTabDrop(): void {
  drop = null;
}

/** The chip's place for the first of `tabIds` that was just dropped, once. */
export function takeTabDrop(
  tabIds: readonly string[],
): { tabId: string; left: number; top: number } | null {
  const taken = drop;
  if (taken === null || !tabIds.includes(taken.tabId)) return null;
  drop = null;
  return performance.now() - taken.at <= LIFETIME_MS ? taken : null;
}

/** A dropped tab's slide as its bar started it, in case its pane is about to move under it. */
interface DroppedSlide {
  readonly element: HTMLElement;
  /** Where on screen the tab starts from. */
  readonly left: number;
  readonly top: number;
  readonly onfinish: Animation["onfinish"];
}

let dropped: DroppedSlide | null = null;

export function noteDroppedSlide(slide: DroppedSlide): void {
  dropped = slide;
}

export function takeDroppedSlide(): DroppedSlide | null {
  const taken = dropped;
  dropped = null;
  return taken;
}
