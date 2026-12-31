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

let lastTraceDirectory: string | undefined;
const seenMarks = new Set<string>();

function hasRecordedServerMark(traceDirectory: string, name: string): boolean {
  let entries: Array<string>;
  try {
    entries = NodeFS.readdirSync(traceDirectory);
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.startsWith("server-") || !entry.endsWith(".jsonl")) continue;
    let content: string;
    try {
      content = NodeFS.readFileSync(NodePath.join(traceDirectory, entry), "utf8");
    } catch {
      continue;
    }
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      try {
        const parsed = JSON.parse(trimmed) as { readonly name?: unknown } | null;
        if (typeof parsed === "object" && parsed !== null && parsed.name === name) return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

export function markServerStartupOnce(name: string, detail?: Record<string, unknown>): void {
  const traceDirectory = resolveTraceDirectory();
  if (traceDirectory === undefined) return;
  if (traceDirectory !== lastTraceDirectory) {
    lastTraceDirectory = traceDirectory;
    seenMarks.clear();
  }
  if (seenMarks.has(name)) return;
  seenMarks.add(name);
  if (hasRecordedServerMark(traceDirectory, name)) return;
  const traceFile = NodePath.join(traceDirectory, `server-${process.pid}.jsonl`);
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
