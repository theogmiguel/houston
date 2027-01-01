/** Which pane a drop made a new one beside, and on which side, for that pane to slide in from. */
import type { PaneSide } from "./paneSlidePlan";

/** A drop the next render did not use is forgotten. */
const LIFETIME_MS = 1000;

export interface PaneDrop {
  /** Null for a drop on the strip's edge. */
  readonly anchorId: string | null;
  readonly side: PaneSide;
}

let drop: (PaneDrop & { at: number }) | null = null;

export function notePaneDrop(next: PaneDrop): void {
  drop = { ...next, at: performance.now() };
}

export function forgetPaneDrop(): void {
  drop = null;
}

export function takePaneDrop(): PaneDrop | null {
  const taken = drop;
  drop = null;
  return taken !== null && performance.now() - taken.at <= LIFETIME_MS ? taken : null;
}
