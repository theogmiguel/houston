// @effect-diagnostics nodeBuiltinImport:off -- Synchronous file append keeps the opt-in probe outside the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Optional server stamps for `scripts/measure-terminal-latency.ts`: with
 * `HOUSTON_TERMINAL_LATENCY_PROBE_DIR` set (read once at start) JSONL stamps are appended
 * there; unset, both methods are no-ops and no file is opened.
 */
export interface TerminalLatencyProbe {
  readonly writeAccepted: (threadId: string, terminalId: string, bytes: number) => void;
  readonly outputChunk: (threadId: string, terminalId: string, bytes: number) => void;
}

export interface TerminalLatencyProbeOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** Epoch milliseconds; both processes compare `performance.timeOrigin + performance.now()`. */
  readonly now?: () => number;
  readonly append?: (file: string, line: string) => void;
}

interface Stamp {
  readonly source: "server";
  readonly stage: "write-accepted" | "output-chunk";
  readonly seq: number;
  readonly epochMs: number;
  readonly threadId: string;
  readonly terminalId: string;
  readonly bytes: number;
}

const INERT: TerminalLatencyProbe = {
  writeAccepted: () => {},
  outputChunk: () => {},
};

const sessionKey = (threadId: string, terminalId: string) => `${threadId}\u0000${terminalId}`;

export function makeTerminalLatencyProbe(
  options: TerminalLatencyProbeOptions = {},
): TerminalLatencyProbe {
  // Read once at start: a later change to the environment must not move the file.
  const directory = (options.env ?? process.env).HOUSTON_TERMINAL_LATENCY_PROBE_DIR;
  if (directory === undefined || directory.length === 0) return INERT;

  const file = NodePath.join(directory, `server-${process.pid}.jsonl`);
  const now = options.now ?? (() => performance.timeOrigin + performance.now());
  const append =
    options.append ??
    ((target: string, line: string) => NodeFS.appendFileSync(target, line, { flag: "a" }));
  let sequence = 0;
  // Only the first output chunk after a write is the echoed response to it.
  const awaitingOutput = new Set<string>();

  const stamp = (stage: Stamp["stage"], threadId: string, terminalId: string, bytes: number) => {
    sequence += 1;
    const record: Stamp = {
      source: "server",
      stage,
      seq: sequence,
      epochMs: now(),
      threadId,
      terminalId,
      bytes,
    };
    append(file, `${JSON.stringify(record)}\n`);
  };

  return {
    writeAccepted: (threadId, terminalId, bytes) => {
      awaitingOutput.add(sessionKey(threadId, terminalId));
      stamp("write-accepted", threadId, terminalId, bytes);
    },
    outputChunk: (threadId, terminalId, bytes) => {
      const key = sessionKey(threadId, terminalId);
      if (!awaitingOutput.delete(key)) return;
      stamp("output-chunk", threadId, terminalId, bytes);
    },
  };
}
