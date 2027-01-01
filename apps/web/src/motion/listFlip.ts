// Slides the rows of a list to their new places when a render moves them. The render puts every
// row in its final place at once; each row that moved then starts at the place it left and plays
// to its own, with a transform only, so the browser composites it and layout runs once.
import { useLayoutEffect, useRef, type RefObject } from "react";

import { observeResize } from "../lib/observeResize";
import { MOTION_EASE, MOTION_ROLE_MS, motionSettings, prefersReducedMotion } from "./registry";
import { cancelSlide, isSliding, playSlide, restingRect, slideOffsetOf } from "./slide";
import { noteDroppedSlide, takeTabDrop } from "./tabDrop";
import { planTabSlides, tabBarChange, type TabPlace, type TabSlide } from "./tabSlidePlan";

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

const isActiveTab = (item: HTMLElement) => item.querySelector("[aria-selected='true']") !== null;

/** The nearest place to `at` where an item of `size` is wholly inside `bounds`. */
function clampTo(
  bounds: DOMRect,
  size: DOMRect,
  at: { readonly left: number; readonly top: number },
): { left: number; top: number } {
  const clamp = (value: number, from: number, to: number) =>
    Math.min(Math.max(value, from), Math.max(from, to));
  return {
    left: clamp(at.left, bounds.left, bounds.right - size.width),
    top: clamp(at.top, bounds.top, bounds.bottom - size.height),
  };
}

/**
 * `useListFlip` sideways, for the tabs of a bar inside a strip that scrolls: the items under
 * `containerRef` that carry `keyAttribute` slide when tabs are opened, closed, moved or renamed.
 */
export function useSidewaysListFlip(
  containerRef: RefObject<HTMLElement | null>,
  keyAttribute: string,
  scrollerRef: RefObject<HTMLElement | null>,
): void {
  const placesRef = useRef<readonly TabPlace[] | null>(null);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- measures the tabs after every commit to start their slide from the old place
  useLayoutEffect(() => {
    const container = containerRef.current;
    const scroller = scrollerRef.current;
    if (container === null || scroller === null) return;
    const items = Array.from(container.querySelectorAll<HTMLElement>(`[${keyAttribute}]`));
    const keyOf = (item: HTMLElement) => item.getAttribute(keyAttribute) ?? "";
    const measure = (): TabPlace[] =>
      items.map((item) => ({
        key: keyOf(item),
        left: item.offsetLeft - container.offsetLeft,
        scroll: scroller.contains(item) ? scroller.scrollLeft : 0,
        width: item.offsetWidth,
        active: isActiveTab(item),
      }));
    const inFlight = new Map(items.map((item) => [keyOf(item), slideOffsetOf(item)]));
    const previous = placesRef.current;
    const drop = takeTabDrop(items.map(keyOf));
    const still = prefersReducedMotion();
    const measured = measure();
    const changed = previous !== null && tabBarChange(previous, measured) !== "none";
    // A render that moved no tab leaves the slides in flight alone.
    if (still || changed || drop !== null) {
      for (const item of items) cancelSlide(item);
      delete scroller.dataset.sliding;
    }
    // Measured again: without the slides' overflow the browser may clamp the scroll.
    const next = measure();
    placesRef.current = next;
    if (still || (!changed && drop === null)) return;
    let slides: TabSlide[] = previous === null ? [] : planTabSlides({ previous, next, inFlight });
    const fits = scroller.scrollWidth <= scroller.clientWidth + 1;
    let droppedFrom: { readonly left: number; readonly top: number } | null = null;
    if (drop !== null) {
      const dropped = items.find((item) => keyOf(item) === drop.tabId);
      if (dropped) {
        const resting = restingRect(dropped);
        slides = slides.filter((slide) => slide.key !== drop.tabId);
        // A bar that scrolls clips what is outside it, so a chip let go there starts at its edge.
        const from = fits ? drop : clampTo(scroller.getBoundingClientRect(), resting, drop);
        slides.push({ key: drop.tabId, x: from.left - resting.left, y: from.top - resting.top });
        droppedFrom = from;
      }
    }
    if (slides.length === 0) return;
    // A strip that fits has nothing to scroll, so it lets a tab come in from past its end.
    if (fits) scroller.dataset.sliding = "";
    const duration = MOTION_ROLE_MS["swap-in"] * motionSettings().slowdown;
    for (const { key, x, y } of slides) {
      const item = items.find((candidate) => keyOf(candidate) === key)!;
      const zIndex = drop?.tabId === key ? 1 : "auto";
      const animation = playSlide(
        item,
        [
          { transform: `translate(${x}px, ${y}px)`, zIndex },
          { transform: "translate(0px, 0px)", zIndex },
        ],
        { duration, easing: STANDARD_EASING },
      );
      animation.onfinish = () => {
        if (!items.some(isSliding)) delete scroller.dataset.sliding;
      };
      if (droppedFrom !== null && drop?.tabId === key) {
        const { left, top } = droppedFrom;
        noteDroppedSlide({ element: item, left, top, onfinish: animation.onfinish });
      }
    }
  });
  // A scroll, or a width that changed without the bar rendering (a rename input, a late font),
  // moves the places the next slide starts from.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- keeps the remembered places current between commits
  useLayoutEffect(() => {
    const container = containerRef.current;
    const scroller = scrollerRef.current;
    if (container === null || scroller === null) return;
    const items = Array.from(container.querySelectorAll<HTMLElement>(`[${keyAttribute}]`));
    const remember = () => {
      placesRef.current = items.map((item) => ({
        key: item.getAttribute(keyAttribute) ?? "",
        left: item.offsetLeft - container.offsetLeft,
        scroll: scroller.contains(item) ? scroller.scrollLeft : 0,
        width: item.offsetWidth,
        active: isActiveTab(item),
      }));
    };
    scroller.addEventListener("scroll", remember, { passive: true });
    const stop = observeResize(items, remember);
    return () => {
      stop();
      scroller.removeEventListener("scroll", remember);
    };
  });
}
