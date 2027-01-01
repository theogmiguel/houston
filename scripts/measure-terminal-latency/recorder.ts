/**
 * Page-side sources injected by the harness over CDP. They are plain strings so the
 * renderer never imports harness code. The sink is evaluated into the already-loaded
 * page before the drawer creates a surface, the probe hook (only with `--segments`) with
 * it, and the recorder after the page has loaded - a reload would drop all three.
 */

/** Always installed before the drawer opens: the sink the Ghostty surface registers into. */
export function surfaceSinkSource(): string {
  return `globalThis.__houstonTerminalLatencySurfaceSink = [];`;
}

/** Installed before the drawer opens only with --segments: the optional probe hook. */
export function probeHookSource(): string {
  return `(() => {
  globalThis.__houstonTerminalLatencyStamps = [];
  globalThis.__houstonTerminalLatencyProbe = (stage, seq, epochMs, surfaceId) => {
    globalThis.__houstonTerminalLatencyStamps.push({ source: "renderer", stage, seq, epochMs, surfaceId });
  };
})();`;
}

/**
 * The two-cell pixel diff exactly as the recorder runs it. `recorderSource` embeds this
 * string and the unit test evaluates it, so the test covers the injected code rather than
 * a second copy of it.
 */
export const pixelDiffSource = `const same = (left, right) => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
};
const bothChanged = (before, after) =>
  before.length >= 2 && after.length >= 2 && !same(before[0], after[0]) && !same(before[1], after[1]);`;

/**
 * Installed after load: `arm` baselines the cursor cell and its right neighbour, each
 * frame reads only those rectangles until both changed (paint is that frame's stamp).
 * The read runs in a message task posted from the rAF callback: the surface registers
 * its own callback later, so a read inside ours would see the previous frame.
 */
export function recorderSource(): string {
  return `(() => {
  const arms = new Map();
  const frameIntervals = [];
  const frameReadCosts = [];
  let running = false;
  let lastFrame = null;
  let nullRun = null;
  let pendingFrame = null;

  const surfaces = () => globalThis.__houstonTerminalLatencySurfaceSink || [];

  const rect = (surface, column, row) => {
    const dpr = window.devicePixelRatio || 1;
    return {
      x: Math.floor((surface.padding + column * surface.cellWidth) * dpr),
      y: Math.floor((surface.originY + row * surface.cellHeight) * dpr),
      w: Math.max(1, Math.ceil(surface.cellWidth * dpr)),
      h: Math.max(1, Math.ceil(surface.cellHeight * dpr)),
    };
  };

  const readPair = (surface, cursor) => {
    const context = surface.canvas.getContext("2d");
    if (!context) throw new Error("no 2d context on the terminal canvas");
    const read = (column) => {
      const box = rect(surface, column, cursor.y);
      return context.getImageData(box.x, box.y, box.w, box.h).data;
    };
    return [read(cursor.x), read(cursor.x + 1)];
  };

${pixelDiffSource}

  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    const timestamp = pendingFrame;
    pendingFrame = null;
    if (timestamp === null) return;
    const started = performance.now();
    for (const arm of arms.values()) {
      if (arm.paint !== null) continue;
      const surface = surfaces()[arm.index];
      if (!surface) continue;
      const current = readPair(surface, arm.cursor);
      arm.frames.push(timestamp);
      if (bothChanged(arm.baseline, current)) {
        arm.paint = timestamp;
        // The frame stamp is the frame's begin time; when this task ran is the upper bound.
        arm.paintRead = performance.now();
      }
    }
    frameReadCosts.push(performance.now() - started);
    if (nullRun !== null) {
      nullRun.seen += 1;
      if (nullRun.seen >= nullRun.frames) {
        const done = nullRun;
        nullRun = null;
        done.resolve({
          frames: done.seen,
          readMs: frameReadCosts.slice(-done.seen).reduce((a, b) => a + b, 0) / done.seen,
        });
      }
    }
    if (arms.size > 0 || nullRun !== null) requestAnimationFrame(tick);
    else {
      running = false;
      lastFrame = null;
    }
  };

  const tick = (timestamp) => {
    if (lastFrame !== null) frameIntervals.push(timestamp - lastFrame);
    lastFrame = timestamp;
    pendingFrame = timestamp;
    channel.port2.postMessage(0);
  };

  const start = () => {
    if (running) return;
    running = true;
    requestAnimationFrame(tick);
  };

  document.addEventListener(
    "keydown",
    (event) => {
      for (const arm of arms.values()) if (arm.keydown === null) arm.keydown = event.timeStamp;
    },
    true,
  );

  const api = {
    arm(index, seq) {
      const surface = surfaces()[index];
      if (!surface) throw new Error("no terminal surface at index " + index);
      const cursor = surface.cursor();
      arms.set(seq, {
        seq,
        index,
        cursor,
        baseline: readPair(surface, cursor),
        paint: null,
        paintRead: null,
        keydown: null,
        frames: [],
      });
      start();
    },
    take(seq) {
      const arm = arms.get(seq);
      if (!arm || arm.paint === null) return null;
      arms.delete(seq);
      const intervals = arm.frames.slice(1).map((stamp, index) => stamp - arm.frames[index]);
      const meanFrame = intervals.length
        ? intervals.reduce((a, b) => a + b, 0) / intervals.length
        : null;
      return {
        seq,
        cursor: arm.cursor,
        keydownMs: arm.keydown,
        paintMs: arm.paint,
        paintReadMs: arm.paintRead,
        totalMs: arm.keydown === null ? null : arm.paint - arm.keydown,
        frames: arm.frames.length,
        meanFrameMs: meanFrame,
      };
    },
    cancel(seq) {
      arms.delete(seq);
    },
    steady(index, windowMs) {
      return new Promise((resolve) => {
        const surface = surfaces()[index];
        if (!surface) {
          resolve(false);
          return;
        }
        const cursor = surface.cursor();
        const first = readPair(surface, cursor);
        const started = performance.now();
        const check = () => {
          const current = readPair(surface, cursor);
          // Steady means the cursor cell never changed over a window longer than a blink
          // period: one frame apart would pass for a blinking cursor almost every time.
          if (!same(first[0], current[0])) {
            resolve(false);
            return;
          }
          if (performance.now() - started >= (windowMs || 1200)) {
            resolve(true);
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
    },
    nullRun(frames) {
      return new Promise((resolve) => {
        nullRun = { frames, seen: 0, resolve };
        start();
      });
    },
    stats() {
      const mean = (values) =>
        values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
      return {
        frames: frameIntervals.length,
        meanFrameIntervalMs: mean(frameIntervals),
        meanReadMs: mean(frameReadCosts),
      };
    },
  };
  globalThis.__houstonTerminalLatencyRecorder = api;
})();`;
}
