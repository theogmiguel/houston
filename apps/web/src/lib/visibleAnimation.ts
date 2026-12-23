import { prefersReducedMotion, subscribeReducedMotion } from "../motion/registry";

interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
}

const animations = new Map<Element, ObservedAnimation>();
let observer: IntersectionObserver | null = null;
let stopWatchingReducedMotion: (() => void) | null = null;

// Stepped spinners share display frames only when their steps fall on the same instants, so
// each one counts from the timeline's origin instead of from when it mounted or resumed.
function alignSpin(element: Element) {
  for (const animation of element.getAnimations()) {
    if ((animation as CSSAnimation).animationName !== "spin") continue;
    // Setting the start time of a paused animation would resume it.
    if (animation.playState === "running") animation.startTime = 0;
  }
}

// A reordered node restarts its CSS animations without crossing the viewport edge.
function alignRestartedSpin(event: Event) {
  alignSpin(event.currentTarget as Element);
}

function updateAnimation(animation: ObservedAnimation) {
  const running =
    animation.intersecting && document.visibilityState === "visible" && !prefersReducedMotion();
  animation.element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
  animation.element.style.setProperty(
    "--visible-animation-will-change",
    running ? "transform" : "auto",
  );
  if (running) alignSpin(animation.element);
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
}

export function observeVisibleAnimation(element: HTMLElement | SVGElement | null) {
  if (element === null) return;
  element.style.setProperty("--visible-animation-state", "paused");
  element.style.setProperty("--visible-animation-will-change", "auto");
  if (typeof IntersectionObserver === "undefined") return;

  if (observer === null) {
    stopWatchingReducedMotion = subscribeReducedMotion(updateAnimations);
    document.addEventListener("visibilitychange", updateAnimations);
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer) return;
      for (const entry of entries) {
        const animation = animations.get(entry.target);
        if (!animation) continue;
        animation.intersecting = entry.isIntersecting;
        updateAnimation(animation);
      }
    });
  }

  const animation = { element, intersecting: false };
  animations.set(element, animation);
  observer.observe(element);
  element.addEventListener("animationstart", alignRestartedSpin);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    observer?.unobserve(element);
    element.removeEventListener("animationstart", alignRestartedSpin);
    element.style.setProperty("--visible-animation-state", "paused");
    element.style.setProperty("--visible-animation-will-change", "auto");
    if (animations.size === 0) {
      observer?.disconnect();
      observer = null;
      stopWatchingReducedMotion?.();
      stopWatchingReducedMotion = null;
      document.removeEventListener("visibilitychange", updateAnimations);
    }
  };
}
