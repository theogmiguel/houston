/**
 * Renderer-side probe for `scripts/measure-terminal-latency.ts`. The harness evaluates
 * the optional globals into the loaded page over CDP; in a normal run they are absent
 * and every call here is a single falsy check. Nothing is exposed without them.
 */

export type TerminalLatencyStage = "keydown-encode" | "onData" | "write" | "render-frame";

export interface TerminalLatencySurfaceHandle {
  readonly canvas: HTMLCanvasElement;
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly padding: number;
  readonly originY: number;
  readonly visible: boolean;
  readonly cursor: () => {
    readonly x: number;
    readonly y: number;
    readonly visible: boolean;
  };
  /** Assigned by `registerLatencySurface`; the probe tags its stamps with it. */
  latencySurfaceId?: number;
}

export interface LatencySurfaceRegistration {
  readonly surfaceId: number;
  readonly dispose: () => void;
}

declare global {
  // The harness's injected globals live on globalThis, not on Window.
  // eslint-disable-next-line no-var
  var __houstonTerminalLatencyProbe:
    | ((stage: TerminalLatencyStage, seq: number, epochMs: number, surfaceId?: number) => void)
    | undefined;
  /** Created by the harness's sink script; surfaces register only into it. */
  // eslint-disable-next-line no-var
  var __houstonTerminalLatencySurfaceSink: TerminalLatencySurfaceHandle[] | undefined;
}

let nextSurfaceId = 1;

/**
 * A stamp carries the surface that produced it: in the loaded scenario the load splits
 * write and render too, and their sequence numbers are unrelated to the measured
 * surface's, so the harness could not otherwise tell them apart.
 */
export function stampLatency(stage: TerminalLatencyStage, seq: number, surfaceId?: number): void {
  globalThis.__houstonTerminalLatencyProbe?.(
    stage,
    seq,
    performance.timeOrigin + performance.now(),
    surfaceId,
  );
}

/** Registers a surface for the recorder; a no-op registration without the sink. */
export function registerLatencySurface(
  surface: TerminalLatencySurfaceHandle,
): LatencySurfaceRegistration {
  const sink = globalThis.__houstonTerminalLatencySurfaceSink;
  if (sink === undefined) return { surfaceId: 0, dispose: () => {} };
  const surfaceId = nextSurfaceId;
  nextSurfaceId += 1;
  surface.latencySurfaceId = surfaceId;
  sink.push(surface);
  return {
    surfaceId,
    dispose: () => {
      const index = sink.indexOf(surface);
      if (index !== -1) sink.splice(index, 1);
    },
  };
}
