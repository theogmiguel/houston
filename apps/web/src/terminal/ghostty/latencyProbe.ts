/**
 * Renderer-side probe for `scripts/measure-terminal-latency.ts`. The harness installs
 * the optional globals over CDP before the page loads; in a normal run they are absent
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
}

declare global {
  // The harness's injected globals live on globalThis, not on Window.
  // eslint-disable-next-line no-var
  var __houstonTerminalLatencyProbe:
    | ((stage: TerminalLatencyStage, seq: number, epochMs: number) => void)
    | undefined;
  /** Created by the harness's pre-load script; surfaces register only into it. */
  // eslint-disable-next-line no-var
  var __houstonTerminalLatencySurfaceSink: TerminalLatencySurfaceHandle[] | undefined;
}

export function stampLatency(stage: TerminalLatencyStage, seq: number): void {
  globalThis.__houstonTerminalLatencyProbe?.(
    stage,
    seq,
    performance.timeOrigin + performance.now(),
  );
}

/** Registers a surface for the recorder; a no-op (and a no-op disposer) without the sink. */
export function registerLatencySurface(surface: TerminalLatencySurfaceHandle): () => void {
  const sink = globalThis.__houstonTerminalLatencySurfaceSink;
  if (sink === undefined) return () => {};
  sink.push(surface);
  return () => {
    const index = sink.indexOf(surface);
    if (index !== -1) sink.splice(index, 1);
  };
}
