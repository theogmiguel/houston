import { useSyncExternalStore, type CSSProperties } from "react";

import { isDesktopHost } from "../env";
import { isMacPlatform } from "../lib/utils";

const MACOS_TRAFFIC_LIGHTS_LEFT_INSET = "var(--desktop-window-controls-inset, 90px)";

// Cache the synchronous fullscreen IPC read until subscription.
let windowFullscreenSnapshot: boolean | null = null;

function macosHostBridge() {
  if (!isDesktopHost || !isMacPlatform(navigator.platform)) return null;
  return window.hostBridge ?? null;
}

function subscribeToWindowFullscreen(onChange: () => void): () => void {
  const bridge = macosHostBridge();
  if (
    typeof bridge?.getWindowFullscreenState !== "function" ||
    typeof bridge.onWindowFullscreenStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowFullscreenStateChange((fullscreen) => {
    windowFullscreenSnapshot = fullscreen;
    onChange();
  });
  // The window may have changed state between the first render and this subscription.
  windowFullscreenSnapshot = bridge.getWindowFullscreenState();
  return () => {
    unsubscribe();
    windowFullscreenSnapshot = null;
  };
}

function readWindowFullscreen(): boolean {
  if (windowFullscreenSnapshot === null) {
    const getWindowFullscreenState = macosHostBridge()?.getWindowFullscreenState;
    windowFullscreenSnapshot =
      typeof getWindowFullscreenState === "function" ? getWindowFullscreenState() : false;
  }
  return windowFullscreenSnapshot;
}

/** The traffic lights leave with the window in full screen. */
function useShowsMacWindowControls(): boolean {
  const isFullscreen = useSyncExternalStore(subscribeToWindowFullscreen, readWindowFullscreen);
  return macosHostBridge() !== null && !isFullscreen;
}

/** Tells the sidebar's controls where the macOS traffic lights end. */
export function useMacWindowControlsInsetStyle(): CSSProperties {
  return (
    useShowsMacWindowControls()
      ? { "--workspace-controls-left": MACOS_TRAFFIC_LIGHTS_LEFT_INSET }
      : {}
  ) as CSSProperties;
}

/** Keeps the header of a full-window page, which has no sidebar beside it, clear of the lights. */
export function useMacWindowHeaderStyle(): CSSProperties | undefined {
  return useShowsMacWindowControls() ? { paddingLeft: MACOS_TRAFFIC_LIGHTS_LEFT_INSET } : undefined;
}
