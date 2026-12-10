// The card a sidebar drag lifts out of the rail. The rail's row stays where it is and closes its
// slot; a copy of the card follows the pointer above everything, so it can leave the rail's
// clipped scroll area. Over the panes the copy fades and the tab-chip ghost takes over. On release
// the copy settles into whichever slot now holds the thread's row.
import {
  MOTION_ROLE_MS,
  MOTION_EASE,
  motionSettings,
  prefersReducedMotion,
} from "../motion/registry";
import { RAIL_ROW_ATTRIBUTE } from "./railDrop";
import {
  SIDEBAR_RAIL_LIFT_CLS,
  SIDEBAR_RAIL_LIFT_FRAME_CLS,
} from "../components/ui/sidebar-sections";

export type LiftMode = "card" | "chip";

interface Lift {
  readonly outer: HTMLElement;
  readonly inner: HTMLElement;
  readonly origin: DOMRect;
  readonly start: { readonly x: number; readonly y: number };
}

let lift: Lift | null = null;
/** A copy that has been released and is still on its way to a slot. */
let settling: { readonly outer: HTMLElement; cancel: () => void } | null = null;

const [X1, Y1, X2, Y2] = MOTION_EASE.standard;
const STANDARD_EASING = `cubic-bezier(${X1}, ${Y1}, ${X2}, ${Y2})`;

/** Finds the element a lift copies and settles onto. */
export type LiftFinder = () => HTMLElement | null;

/** The card of the rail row for the thread with membership key `key`. */
export const threadCardFinder =
  (key: string): LiftFinder =>
  () =>
    document.querySelector<HTMLElement>(
      `[${RAIL_ROW_ATTRIBUTE}="${CSS.escape(key)}"] [data-thread-row]`,
    );

/** The heading row of the workspace `workspaceId`. */
export const workspaceHeadingFinder =
  (workspaceId: string): LiftFinder =>
  () =>
    document.querySelector<HTMLElement>(
      `[data-workspace-key="${CSS.escape(workspaceId)}"] [data-workspace-heading-row]`,
    );

/** Attributes the copy must not carry: other code finds the real row by them. */
const COPY_STRIPPED_ATTRIBUTES = [
  "id",
  "data-thread-key",
  "data-thread-row",
  "data-sidebar-row",
  "data-sidebar-parent",
  "data-search-highlighted",
  "data-workspace-heading",
  "data-workspace-heading-row",
  "data-reorder-side",
  "tabindex",
] as const;

/** True while a copy follows the pointer, so the rail knows the row it came from closes. */
export function isLifted(): boolean {
  return lift !== null;
}

/** The height the lifted element had in the rail, for the gap that opens where it will land. */
export function liftedCardHeight(): number | null {
  return lift === null ? null : lift.origin.height;
}

function place(current: Lift, point: { x: number; y: number }): void {
  const x = current.origin.left + point.x - current.start.x;
  const y = current.origin.top + point.y - current.start.y;
  current.outer.style.transform = `translate(${x}px, ${y}px)`;
}

/** Lifts the element `find` names, if the rail draws it. Returns whether it did. */
export function beginLift(find: LiftFinder, point: { x: number; y: number }): boolean {
  disposeLift();
  settling?.cancel();
  const card = find();
  if (card === null) return false;
  const origin = card.getBoundingClientRect();
  const copy = card.cloneNode(true) as HTMLElement;
  for (const element of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const attribute of COPY_STRIPPED_ATTRIBUTES) element.removeAttribute(attribute);
  }
  copy.setAttribute("inert", "");
  copy.style.pointerEvents = "none";
  const inner = document.createElement("div");
  inner.className = SIDEBAR_RAIL_LIFT_CLS;
  inner.dataset.liftMode = "card";
  inner.append(copy);
  const outer = document.createElement("div");
  outer.setAttribute("aria-hidden", "true");
  outer.dataset.threadDragLift = "";
  outer.className = SIDEBAR_RAIL_LIFT_FRAME_CLS;
  outer.style.width = `${origin.width}px`;
  outer.style.height = `${origin.height}px`;
  outer.append(inner);
  document.body.append(outer);
  lift = { outer, inner, origin, start: point };
  place(lift, point);
  return true;
}

export function moveLift(point: { x: number; y: number }): void {
  if (lift !== null) place(lift, point);
}

/** Card while a rail slot would take the drop; chip once the pointer is anywhere else. */
export function setLiftMode(mode: LiftMode): void {
  if (lift !== null) lift.inner.dataset.liftMode = mode;
}

/** Removes the copy at once, with no settle. */
export function disposeLift(): void {
  lift?.outer.remove();
  lift = null;
}

const frames = (count: number, then: () => void): (() => void) => {
  let id = requestAnimationFrame(function step() {
    if (--count <= 0) then();
    else id = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(id);
};

/**
 * Releases the copy. `land` flies it into the slot the element holds by then, which is its
 * old one after a cancel; `dissolve` fades it where it is, for a drop that does not place the row.
 * Under reduced motion the copy just goes.
 */
export function settleLift(find: LiftFinder, outcome: "land" | "dissolve"): void {
  const released = lift;
  lift = null;
  if (released === null) return;
  const { outer, inner } = released;
  const duration = MOTION_ROLE_MS["list-in"] * motionSettings().slowdown;
  const finish = () => {
    outer.remove();
    if (settling?.outer === outer) settling = null;
  };
  if (prefersReducedMotion()) {
    finish();
    return;
  }
  const dissolve = () => {
    const animation = inner.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: MOTION_ROLE_MS["overlay-out"] * motionSettings().slowdown,
      easing: STANDARD_EASING,
      fill: "forwards",
    });
    animation.onfinish = finish;
    settling = { outer, cancel: () => (animation.cancel(), finish()) };
  };
  if (outcome === "dissolve") {
    dissolve();
    return;
  }
  // The store update behind a drop renders on the next frame; the row is measured after that.
  const cancelFrames = frames(2, () => {
    const row = find();
    if (row === null) {
      dissolve();
      return;
    }
    const destination = row.getBoundingClientRect();
    const previousVisibility = row.style.visibility;
    row.style.visibility = "hidden";
    const from = outer.style.transform;
    const animation = outer.animate(
      [
        { transform: from },
        { transform: `translate(${destination.left}px, ${destination.top}px)` },
      ],
      { duration, easing: STANDARD_EASING, fill: "forwards" },
    );
    const innerAnimation = inner.animate(
      [{ transform: getComputedStyle(inner).transform }, { transform: "none" }],
      { duration, easing: STANDARD_EASING, fill: "forwards" },
    );
    const done = () => {
      row.style.visibility = previousVisibility;
      finish();
    };
    animation.onfinish = done;
    settling = {
      outer,
      cancel: () => {
        animation.cancel();
        innerAnimation.cancel();
        done();
      },
    };
  });
  settling = {
    outer,
    cancel: () => {
      cancelFrames();
      finish();
    },
  };
}
