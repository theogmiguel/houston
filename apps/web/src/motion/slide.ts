/**
 * Slides over a finished layout: the element already sits in its new place and is painted from
 * the old one. Whoever measures for a drop or a scroll asks here for the resting place.
 */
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
