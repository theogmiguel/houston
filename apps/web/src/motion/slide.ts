/**
 * Slides over a finished layout: the element already sits in its new place and is painted from
 * the old one. Whoever measures for a drop or a scroll asks here for the resting place.
 */
import { parseInset } from "./paneSlidePlan";

const sliding = new WeakMap<Element, Animation>();

/** Plays `keyframes` on `element` in place of any slide it has in flight. */
export function playSlide(
  element: HTMLElement,
  keyframes: Keyframe[],
  timing: KeyframeAnimationOptions,
): Animation {
  cancelSlide(element);
  const animation = element.animate(keyframes, timing);
  sliding.set(element, animation);
  return animation;
}

export function cancelSlide(element: Element): void {
  sliding.get(element)?.cancel();
  sliding.delete(element);
}

export function isSliding(element: Element): boolean {
  const state = sliding.get(element)?.playState;
  return state === "running" || state === "paused";
}

/** How far from its resting place `element`'s own slide paints it now, in px. */
export function slideOffsetOf(element: Element): { x: number; y: number } {
  if (!isSliding(element)) return { x: 0, y: 0 };
  const transform = getComputedStyle(element).transform;
  if (transform === "none") return { x: 0, y: 0 };
  const matrix = new DOMMatrix(transform);
  return { x: matrix.m41, y: matrix.m42 };
}

/** `getBoundingClientRect` without the slides of `element` and its ancestors. */
export function restingRect(element: Element): DOMRect {
  const rect = element.getBoundingClientRect();
  let x = 0;
  let y = 0;
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    const offset = slideOffsetOf(node);
    x += offset.x;
    y += offset.y;
  }
  return x === 0 && y === 0 ? rect : new DOMRect(rect.x - x, rect.y - y, rect.width, rect.height);
}

/**
 * Whether a slide now paints part of `element` where its pane or the strip does not show it. What
 * is drawn above the app from a measured rect cannot be clipped with them.
 */
export function spillsFromSlide(element: Element): boolean {
  const box = element.getBoundingClientRect();
  // Past the window's own edge nothing is painted anyway.
  const left = Math.max(box.left, 0);
  const top = Math.max(box.top, 0);
  const right = Math.min(box.right, window.innerWidth);
  const bottom = Math.min(box.bottom, window.innerHeight);
  if (right <= left || bottom <= top) return false;
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (!isSliding(node)) continue;
    const pane = node.getBoundingClientRect();
    const cover = parseInset(getComputedStyle(node).clipPath);
    const strip = node.closest("[data-layout-strip]")?.getBoundingClientRect() ?? pane;
    if (
      left < Math.max(pane.left, strip.left) - 1 ||
      top < Math.max(pane.top, strip.top) - 1 ||
      right > Math.min(pane.right - cover.right, strip.right) + 1 ||
      bottom > Math.min(pane.bottom - cover.bottom, strip.bottom) + 1
    ) {
      return true;
    }
  }
  return false;
}

const frameListeners = new Set<() => void>();
let frame: number | null = null;
let moving: () => boolean = () => false;

/** For what is placed from a measured rect, such as a browser page: runs on each frame of a slide. */
export function onSlideFrame(listener: () => void): () => void {
  frameListeners.add(listener);
  return () => frameListeners.delete(listener);
}

/** Tells the frame listeners now and on each frame until `stillMoving` is false, then once more. */
export function followSlides(stillMoving: () => boolean): void {
  moving = stillMoving;
  const tell = () => {
    for (const listener of frameListeners) listener();
  };
  const next = () => {
    frame = window.requestAnimationFrame(() => {
      frame = null;
      tell();
      if (moving()) next();
    });
  };
  tell();
  if (frame === null) next();
}
