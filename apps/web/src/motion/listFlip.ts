// Slides the rows of a list to their new places when a render moves them. The render puts every
// row in its final place at once; each row that moved then starts at the place it left and plays
// to its own, with a transform only, so the browser composites it and layout runs once.
import { useLayoutEffect, type RefObject } from "react";

import { MOTION_EASE, MOTION_ROLE_MS, motionSettings, prefersReducedMotion } from "./registry";

/** A move under this many pixels is rounding, not a row changing places. */
const MIN_MOVE_PX = 1;

const [X1, Y1, X2, Y2] = MOTION_EASE.standard;
const STANDARD_EASING = `cubic-bezier(${X1}, ${Y1}, ${X2}, ${Y2})`;

/**
 * Where a row's slide starts, relative to its new layout place: the place it was drawn at (its old
 * layout place plus any slide still in flight) minus the place it now has.
 */
export function flipStartOffset(input: {
  readonly previousTop: number;
  readonly currentTop: number;
  readonly inFlightOffset: number;
}): number {
  return input.previousTop + input.inFlightOffset - input.currentTop;
}

function inFlightOffsetOf(element: HTMLElement): number {
  const running = element.getAnimations();
  if (running.length === 0) return 0;
  const transform = getComputedStyle(element).transform;
  for (const animation of running) animation.cancel();
  return transform === "none" ? 0 : new DOMMatrix(transform).m42;
}

/**
 * Animates the children of `containerRef` that carry `keyAttribute` whenever a render changes
 * their place in the list. Under reduced motion, or with the Animations setting off, the rows
 * simply change places.
 */
export function useListFlip(
  containerRef: RefObject<HTMLElement | null>,
  keyAttribute: string,
): void {
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- measures the rows after every commit to start their slide from the old place
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(`[${keyAttribute}]`));
    const memory = memoryOf(container);
    const reduced = prefersReducedMotion();
    const next = new Map<string, number>();
    // Read every in-flight offset before any layout read below can resolve it again.
    const inFlight = reduced ? [] : rows.map(inFlightOffsetOf);
    const moves: Array<{ element: HTMLElement; from: number }> = [];
    rows.forEach((element, index) => {
      const key = element.getAttribute(keyAttribute) ?? "";
      const top = element.offsetTop;
      next.set(key, top);
      const previousTop = memory.get(key);
      if (reduced || previousTop === undefined) return;
      const from = flipStartOffset({
        previousTop,
        currentTop: top,
        inFlightOffset: inFlight[index] ?? 0,
      });
      if (Math.abs(from) >= MIN_MOVE_PX) moves.push({ element, from });
    });
    memory.clear();
    for (const [key, top] of next) memory.set(key, top);
    const duration = MOTION_ROLE_MS["swap-in"] * motionSettings().slowdown;
    for (const { element, from } of moves) {
      element.animate([{ transform: `translateY(${from}px)` }, { transform: "translateY(0)" }], {
        duration,
        easing: STANDARD_EASING,
      });
    }
  });
}

const memories = new WeakMap<HTMLElement, Map<string, number>>();

function memoryOf(container: HTMLElement): Map<string, number> {
  const existing = memories.get(container);
  if (existing !== undefined) return existing;
  const created = new Map<string, number>();
  memories.set(container, created);
  return created;
}
