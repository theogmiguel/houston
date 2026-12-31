// @effect-diagnostics nodeBuiltinImport:off globalDate:off - local-only profile marks, inactive unless HOUSTON_STARTUP_PROFILE_DIR is set.
// Local-only startup marks for scripts/profile-startup.mjs. Off unless
// HOUSTON_STARTUP_PROFILE_DIR is set; each mark is one JSON line in that directory and
// nothing leaves the machine. Profiling must never change behaviour or break startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

function resolveTraceDirectory(): string | undefined {
  const directory = process.env.HOUSTON_STARTUP_PROFILE_DIR?.trim();
  return directory !== undefined && directory.length > 0 ? directory : undefined;
}

export const startupTraceEnabled = resolveTraceDirectory() !== undefined;

let lastTraceDirectory: string | undefined;
const seenMarks = new Set<string>();

export function markStartup(name: string, detail?: Record<string, unknown>): void {
  const traceDirectory = resolveTraceDirectory();
  if (traceDirectory === undefined) return;
  const traceFile = NodePath.join(traceDirectory, `desktop-${process.pid}.jsonl`);
  try {
    NodeFS.mkdirSync(traceDirectory, { recursive: true });
    NodeFS.appendFileSync(
      traceFile,
      `${JSON.stringify({
        name,
        at: Date.now(),
        timeOrigin: performance.timeOrigin,
        ...detail,
      })}\n`,
    );
  } catch {
    // Best effort: a failed profile write is not a startup failure.
  }
}

export function markStartupOnce(name: string, detail?: Record<string, unknown>): void {
  const traceDirectory = resolveTraceDirectory();
  if (traceDirectory === undefined) return;
  if (traceDirectory !== lastTraceDirectory) {
    lastTraceDirectory = traceDirectory;
    seenMarks.clear();
  }
  if (seenMarks.has(name)) return;
  seenMarks.add(name);
  markStartup(name, detail);
}

/** Renderer absolute epoch for a `performance` entry relative to that renderer's origin. */
export const rendererEpochFor = (origin: number, startTime: number): number => origin + startTime;
