/**
 * Slides the strip's panes to their new places when a render moves them. A pane takes its final
 * size at once; it is shifted back to where it was, and what it gained starts covered. Its frame
 * and its body are separate elements that move together, on the camera's own spring.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

import { observeResize } from "../lib/observeResize";
import { MotionAnimation, steppedKeyframes, toDevicePixel } from "./animation";
import { takePaneDrop } from "./paneDrop";
import { parseInset, planPaneSlides, type PanePlace, type PaneStart } from "./paneSlidePlan";
import { prefersReducedMotion } from "./registry";
import {
  cancelSlide,
  followSlides,
  isSliding,
  playSlide,
  restingRect,
  slideOffsetOf,
} from "./slide";
import { stripCameraMove, stripCameraPosition } from "./stripCamera";
import { takeDroppedSlide } from "./tabDrop";

interface Seen {
  view: string;
  shape: string;
  places: readonly PanePlace[];
  scrollLeft: number;
  cameraMove: object | null;
  height: number;
  focusedPaneId: string | null;
  dragging: boolean;
}

interface Flight {
  readonly keyframes: Keyframe[];
  readonly duration: number;
  readonly animation: Animation;
}

const paneIdOf = (element: HTMLElement) =>
  element.dataset.layoutPaneId ?? element.dataset.layoutBodyPaneId ?? "";

function elementsOf(stage: HTMLElement): HTMLElement[] {
  return Array.from(
    stage.querySelectorAll<HTMLElement>("[data-layout-pane-id], [data-layout-body-pane-id]"),
  );
}

function placesOf(elements: readonly HTMLElement[]): PanePlace[] {
  return elements
    .filter((element) => element.dataset.layoutPaneId !== undefined)
    .map((element) => ({
      id: paneIdOf(element),
      left: element.offsetLeft,
      top: element.offsetTop,
      width: element.offsetWidth,
      height: element.offsetHeight,
    }));
}

function keyframeAt(start: PaneStart, entering: boolean, progress: number): Keyframe {
  const rest = 1 - progress;
  const at = (value: number) => toDevicePixel(value * rest);
  const covers = start.right > 0 || start.bottom > 0;
  return {
    transform: `translate(${at(start.x)}px, ${at(start.y)}px)`,
    ...(covers
      ? {
          clipPath: `inset(0px ${Math.max(0, at(start.right))}px ${Math.max(0, at(start.bottom))}px 0px)`,
        }
      : {}),
    ...(entering ? { zIndex: 1 } : {}),
  };
}

export function usePaneSlide(
  stageRef: RefObject<HTMLElement | null>,
  scrollerRef: RefObject<HTMLElement | null>,
  input: {
    /** What is being looked at; a change of it shows a new picture rather than moving panes. */
    view: string;
    /** The panes and their shares of the strip; only a change of it moves panes. */
    shape: string;
    focusedPaneId: string | null;
    /** A resize drag is previewing: panes follow the pointer. */
    dragging: boolean;
    /** Narrow, hidden, or the overview or a workspace switch has the stage. */
    off: boolean;
    /** Set when this commit started the camera from rest. */
    cameraFromRestRef: RefObject<boolean>;
  },
): void {
  const { cameraFromRestRef } = input;
  const seenRef = useRef<Seen | null>(null);
  const flightsRef = useRef(new Map<string, Flight>());

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- measures the panes after every commit to start their slide from the old place
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const scroller = scrollerRef.current;
    if (stage === null || scroller === null) return;
    const flights = flightsRef.current;
    // The bars, which are children of the strip, have started theirs by now.
    const droppedTab = takeDroppedSlide();
    const cameraFromRest = cameraFromRestRef.current;
    cameraFromRestRef.current = false;
    const elements = elementsOf(stage);
    const stop = () => {
      for (const element of elements) cancelSlide(element);
      flights.clear();
    };
    if (input.off) {
      stop();
      seenRef.current = null;
      return;
    }
    const seen = seenRef.current;
    const places = placesOf(elements);
    const now: Seen = {
      view: input.view,
      shape: input.shape,
      places,
      scrollLeft: scroller.scrollLeft,
      cameraMove: stripCameraMove(scroller),
      height: stage.offsetHeight,
      focusedPaneId: input.focusedPaneId,
      dragging: input.dragging,
    };
    seenRef.current = now;
    const camera = stripCameraPosition(scroller);
    const cameraMoving = () => stripCameraPosition(scroller) !== scroller.scrollLeft;
    const still =
      prefersReducedMotion() ||
      input.dragging ||
      seen === null ||
      // The release of a resize drag can still snap the size it previewed.
      seen.dragging ||
      seen.view !== now.view ||
      seen.height !== now.height;
    if (still) {
      stop();
      return;
    }
    if (seen.shape === now.shape) {
      // A body mounted mid-slide, as on a tab switch, joins its pane.
      for (const element of elements) {
        const flight = flights.get(paneIdOf(element));
        const state = flight?.animation.playState;
        if (!flight || (state !== "running" && state !== "paused") || isSliding(element)) continue;
        const joined = playSlide(element, flight.keyframes, { duration: flight.duration });
        const { startTime, currentTime } = flight.animation;
        if (startTime !== null) joined.startTime = startTime;
        else if (currentTime !== null) joined.currentTime = currentTime;
      }
      // The camera can settle before the panes do, so both are watched.
      if (cameraMoving()) followSlides(() => cameraMoving() || elements.some(isSliding));
      return;
    }
    const inFlight = new Map<string, PaneStart>();
    for (const element of elements) {
      if (element.dataset.layoutPaneId === undefined || !isSliding(element)) continue;
      inFlight.set(paneIdOf(element), {
        ...slideOffsetOf(element),
        ...parseInset(getComputedStyle(element).clipPath),
      });
    }
    stop();
    const drop = takePaneDrop();
    // Where the stage is drawn, which is not where the camera says it is once a change that
    // shortens the strip has clamped the scroll under a move still running.
    const cameraNow =
      stage.offsetLeft -
      (stage.getBoundingClientRect().left -
        scroller.getBoundingClientRect().left -
        scroller.clientLeft);
    const travel = now.scrollLeft - cameraNow;
    // Sent somewhere new by this commit, the camera starts from where it says it was. Otherwise
    // the stage is painted as it was, and only the scroll under it can have moved.
    const sent = now.cameraMove !== null && now.cameraMove !== seen.cameraMove;
    const slides = planPaneSlides({
      previous: seen.places,
      next: places,
      cameraBefore: !sent
        ? cameraNow + seen.scrollLeft - now.scrollLeft
        : cameraFromRest
          ? seen.scrollLeft
          : camera,
      cameraNow,
      cameraTravel: travel,
      inFlight,
      anchorId: drop?.anchorId ?? seen.focusedPaneId,
      side: drop?.side ?? null,
    });
    const motion = MotionAnimation.start("horizontal-view-movement", 0, 1);
    for (const slide of slides) {
      const { keyframes, durationMs } = steppedKeyframes(motion, (progress) =>
        keyframeAt(slide, slide.entering, progress),
      );
      if (durationMs <= 0) continue;
      for (const element of elements) {
        if (paneIdOf(element) !== slide.id) continue;
        const animation = playSlide(element, keyframes, { duration: durationMs });
        if (!flights.has(slide.id)) {
          flights.set(slide.id, { keyframes, duration: durationMs, animation });
        }
      }
    }
    // A dropped tab in a moving pane rides the pane's spring: it starts where it was let go, and
    // the pane, which may still be uncovering, never leaves it behind.
    const carrier = droppedTab?.element.closest<HTMLElement>("[data-layout-pane-id]");
    const carried = carrier ? slides.find((slide) => slide.id === paneIdOf(carrier)) : undefined;
    if (droppedTab && carried && isSliding(droppedTab.element)) {
      const resting = restingRect(droppedTab.element);
      const start = {
        x: droppedTab.left - resting.left - carried.x,
        y: droppedTab.top - resting.top - carried.y,
        right: 0,
        bottom: 0,
      };
      const { keyframes, durationMs } = steppedKeyframes(motion, (progress) =>
        keyframeAt(start, true, progress),
      );
      playSlide(droppedTab.element, keyframes, { duration: durationMs }).onfinish =
        droppedTab.onfinish;
    }
    if (flights.size > 0 || cameraMoving()) {
      followSlides(() => cameraMoving() || elements.some(isSliding));
    }
  });

  // A scroll, or a window that only changed height, moves the places the next slide starts from.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- keeps the remembered places current between commits
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const scroller = scrollerRef.current;
    if (stage === null || scroller === null) return;
    const rememberScroll = () => {
      if (seenRef.current) seenRef.current.scrollLeft = scroller.scrollLeft;
    };
    const stopObserving = observeResize(stage, () => {
      const seen = seenRef.current;
      if (seen === null) return;
      seen.height = stage.offsetHeight;
      seen.places = placesOf(elementsOf(stage));
    });
    scroller.addEventListener("scroll", rememberScroll, { passive: true });
    return () => {
      stopObserving();
      scroller.removeEventListener("scroll", rememberScroll);
    };
  }, [scrollerRef, stageRef]);
}
