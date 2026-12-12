// @effect-diagnostics nodeBuiltinImport:off globalDate:off - local-only profile marks, inactive unless HOUSTON_STARTUP_PROFILE_DIR is set.
// Local-only startup marks for scripts/profile-startup.mjs. Off unless
// HOUSTON_STARTUP_PROFILE_DIR is set; each mark is one JSON line in that directory and
// nothing leaves the machine. Profiling must never change behaviour or break startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const directory = process.env.HOUSTON_STARTUP_PROFILE_DIR?.trim();

export const startupTraceEnabled = directory !== undefined && directory.length > 0;
const traceFile =
  directory === undefined ? undefined : NodePath.join(directory, `desktop-${process.pid}.jsonl`);

export function markStartup(name: string, detail?: Record<string, unknown>): void {
  if (directory === undefined || traceFile === undefined) return;
  try {
    NodeFS.mkdirSync(directory, { recursive: true });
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

/** Renderer absolute epoch for a `performance` entry relative to that renderer's origin. */
export const rendererEpochFor = (origin: number, startTime: number): number => origin + startTime;
