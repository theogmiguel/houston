#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

interface ReplayEntry {
  readonly type: "emit_inbound" | "expect_outbound" | "runtime_exit";
  readonly label?: string;
  readonly frame?: unknown;
  readonly status?: "success" | "error" | "cancelled";
  readonly error?: unknown;
}

interface ReplayTranscript {
  readonly scenario: string;
  readonly entries: ReadonlyArray<ReplayEntry>;
}

interface LogicalFrame {
  readonly kind: "notification" | "request" | "response";
  readonly method: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface JsonRpcMessage {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
  readonly headers?: ReadonlyArray<unknown>;
}

const encodedTranscript = process.env.HOUSTON_ACP_REPLAY_TRANSCRIPT;
const transcriptPath = process.env.HOUSTON_ACP_REPLAY_TRANSCRIPT_PATH;
const statusPath = process.env.HOUSTON_ACP_REPLAY_STATUS_PATH;
const replayWorkspace = process.env.HOUSTON_ACP_REPLAY_WORKSPACE ?? process.cwd();

if ((encodedTranscript === undefined && transcriptPath === undefined) || statusPath === undefined) {
  process.stderr.write("ACP replay requires transcript and status environment variables.\n");
  process.exit(2);
}

const replayStatusPath = statusPath;
const transcript = JSON.parse(
  transcriptPath === undefined
    ? Buffer.from(encodedTranscript ?? "", "base64").toString("utf8")
    : NodeFS.readFileSync(transcriptPath, "utf8"),
) as ReplayTranscript;
function sleepSyncMillis(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/**
 * A recording can span processes: a `runtime_exit` mid-transcript marks where
 * one agent process ended, and a respawned replay agent continues from the
 * cursor the previous one left in the status file. Wait for that publish
 * instead of restarting from zero, which wedges the parent on unmatched frames.
 */
function resumedCursor(): number {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    let raw: string;
    try {
      raw = NodeFS.readFileSync(statusPath ?? "", "utf8");
    } catch (cause) {
      // No status file yet is a first process. Any other read failure is a
      // replacement in flight on Windows; retry until the writer publishes.
      if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") return 0;
      sleepSyncMillis(20);
      continue;
    }
    try {
      const previous = JSON.parse(raw) as {
        readonly cursor?: unknown;
        readonly failure?: unknown;
      };
      if (previous.failure !== undefined) return 0;
      const resumeAt = typeof previous.cursor === "number" ? previous.cursor : 0;
      if (transcript.entries[resumeAt - 1]?.type === "runtime_exit") return resumeAt;
      // The previous process is still replaying toward its recorded exit.
      sleepSyncMillis(20);
    } catch {
      sleepSyncMillis(20);
    }
  }
  return 0;
}
let cursor = resumedCursor();
let stopped = false;
let nextAgentRequestId = 1;
// Several requests of one method can be open at once (a prompt steer is a second
// session/prompt while the first runs), so responses pair first-in-first-out per method.
const pendingClientRequestIds = new Map<string, Array<string | number>>();
const pendingAgentRequestMethods = new Map<string, string>();

// The test reads status while this agent may still be running; rename makes each
// write atomic so a reader never sees a truncated file. On Windows a rename over
// an open file fails until it closes, so retry briefly instead of dying mid-batch.
const TRANSIENT_STATUS_ERROR_CODES = new Set(["EPERM", "EACCES", "EBUSY", "EEXIST"]);
function writeStatus(failure?: unknown): void {
  const temporaryStatusPath = `${replayStatusPath}.${process.pid}.tmp`;
  const contents = JSON.stringify({
    scenario: transcript.scenario,
    cursor,
    total: transcript.entries.length,
    ...(failure === undefined ? {} : { failure }),
  });
  for (let attempt = 0; ; attempt += 1) {
    try {
      NodeFS.writeFileSync(temporaryStatusPath, contents, "utf8");
      NodeFS.renameSync(temporaryStatusPath, replayStatusPath);
      return;
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException)?.code;
      if (code === undefined || !TRANSIENT_STATUS_ERROR_CODES.has(code) || attempt >= 100) {
        throw cause;
      }
      sleepSyncMillis(20);
    }
  }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function expandExpectedString(value: string): string {
  return value.replaceAll("<workspace>", () => replayWorkspace);
}

function matchesExpected(expected: unknown, actual: unknown): boolean {
  if (expected === "<any>") return true;
  if (typeof expected === "string" && typeof actual === "string") {
    const expanded = expandExpectedString(expected);
    if (!expanded.includes("<any>")) return expanded === actual;
    const parts = expanded.split("<any>");
    let offset = 0;
    for (const part of parts) {
      const index = actual.indexOf(part, offset);
      if (index === -1) return false;
      offset = index + part.length;
    }
    return true;
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((entry, index) => matchesExpected(entry, actual[index]))
    );
  }
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return false;
    const expectedRecord = expected as Record<string, unknown>;
    const actualRecord = actual as Record<string, unknown>;
    const expectedKeys = Object.keys(expectedRecord).toSorted();
    const actualKeys = Object.keys(actualRecord).toSorted();
    return (
      stableStringify(expectedKeys) === stableStringify(actualKeys) &&
      expectedKeys.every((key) => matchesExpected(expectedRecord[key], actualRecord[key]))
    );
  }
  return Object.is(expected, actual);
}

function stopWithFailure(detail: string, actual?: unknown): void {
  if (stopped) return;
  stopped = true;
  const entry = transcript.entries[cursor];
  const failure = {
    detail,
    cursor,
    expected: entry,
    ...(actual === undefined ? {} : { actual }),
  };
  try {
    writeStatus(failure);
  } catch {
    // The parent reads the failure from stderr/exit below even if the status
    // publish itself could not complete.
  }
  // Exit explicitly: pausing stdin can leave this process alive holding its
  // stdio pipes open, which wedges the parent until the test timeout instead
  // of failing at the mismatch.
  process.stderr.write(`ACP replay mismatch: ${JSON.stringify(failure)}\n`, () => process.exit(1));
}

function send(message: JsonRpcMessage): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function pendingClientRequestId(method: string): string | number | undefined {
  const ids = pendingClientRequestIds.get(method);
  const id = ids?.shift();
  if (ids !== undefined && ids.length === 0) pendingClientRequestIds.delete(method);
  return id;
}

function logicalIncoming(message: JsonRpcMessage): LogicalFrame | undefined {
  if (typeof message.method === "string") {
    return {
      kind:
        message.id === undefined || message.id === null || message.id === ""
          ? "notification"
          : "request",
      method: message.method,
      ...(message.params === undefined ? {} : { params: message.params }),
    };
  }
  if (message.id === undefined || message.id === null) return undefined;
  const method = pendingAgentRequestMethods.get(String(message.id));
  if (method === undefined) return undefined;
  return {
    kind: "response",
    method,
    ...(message.result === undefined ? {} : { result: message.result }),
    ...(message.error === undefined ? {} : { error: message.error }),
  };
}

function materializeInbound(value: unknown): unknown {
  if (typeof value === "string") return expandExpectedString(value);
  if (Array.isArray(value)) return value.map(materializeInbound);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, materializeInbound(entry)]),
  );
}

function inboundMessage(recorded: LogicalFrame): JsonRpcMessage | undefined {
  const frame = materializeInbound(recorded) as LogicalFrame;
  switch (frame.kind) {
    case "notification":
      return {
        jsonrpc: "2.0",
        method: frame.method,
        ...(frame.params === undefined ? {} : { params: frame.params }),
      };
    case "request": {
      const id = nextAgentRequestId;
      nextAgentRequestId += 1;
      pendingAgentRequestMethods.set(String(id), frame.method);
      return {
        jsonrpc: "2.0",
        id,
        method: frame.method,
        ...(frame.params === undefined ? {} : { params: frame.params }),
        headers: [],
      };
    }
    case "response": {
      const id = pendingClientRequestId(frame.method);
      if (id === undefined) {
        stopWithFailure(`No pending client request for ${frame.method}`, frame);
        return undefined;
      }
      return {
        jsonrpc: "2.0",
        id,
        ...(frame.result === undefined ? {} : { result: frame.result }),
        ...(frame.error === undefined ? {} : { error: frame.error }),
      };
    }
  }
}

// Houston may kill the agent after its last reply. Record the batch, including trailing
// runtime exits, before publishing any frames.
function flushInbound(): void {
  const messages: Array<JsonRpcMessage> = [];
  // A recorded runtime exit ends this process; later frames belong to the next
  // one. Exit once the batch is written rather than lingering for the parent
  // to kill this process, which is slow and unreliable on Windows and can
  // stall the respawn behind it.
  let processEnded = false;
  while (!stopped) {
    const entry = transcript.entries[cursor];
    if (entry === undefined || entry.type === "expect_outbound") break;
    if (entry.type === "runtime_exit") {
      if (entry.status !== "success" && entry.status !== "cancelled") {
        stopWithFailure(`Recorded runtime exit was ${entry.status ?? "unknown"}`, entry.error);
        break;
      }
      cursor += 1;
      processEnded = true;
      // Frames after a mid-transcript exit belong to the next process.
      if (cursor < transcript.entries.length) break;
      continue;
    }
    const frame = entry.frame as LogicalFrame;
    if (
      typeof frame !== "object" ||
      frame === null ||
      !["notification", "request", "response"].includes(frame.kind) ||
      typeof frame.method !== "string"
    ) {
      stopWithFailure("Invalid emit_inbound logical ACP frame", entry.frame);
      break;
    }
    const message = inboundMessage(frame);
    if (message === undefined) break;
    messages.push(message);
    cursor += 1;
  }
  if (!stopped) writeStatus();
  if (!processEnded || stopped) {
    messages.forEach(send);
    return;
  }
  // Flush every frame before exiting so process.exit cannot truncate a pipe
  // write the parent is about to read.
  let pending = messages.length;
  if (pending === 0) {
    process.exit(0);
    return;
  }
  for (const message of messages) {
    process.stdout.write(`${JSON.stringify(message)}\n`, () => {
      pending -= 1;
      if (pending === 0) process.exit(0);
    });
  }
}

function handleMessage(message: JsonRpcMessage): void {
  if (stopped) return;
  const actual = logicalIncoming(message);
  if (actual === undefined) {
    stopWithFailure("Could not identify outbound ACP frame", message);
    return;
  }
  const entry = transcript.entries[cursor];
  if (entry?.type !== "expect_outbound" || !matchesExpected(entry.frame, actual)) {
    stopWithFailure("Unexpected outbound ACP frame", actual);
    if (actual.kind === "request" && message.id !== undefined && message.id !== null) {
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: "ACP replay frame mismatch" },
      });
    }
    return;
  }
  if (actual.kind === "request" && message.id !== undefined && message.id !== null) {
    const pending = pendingClientRequestIds.get(actual.method) ?? [];
    pending.push(message.id);
    pendingClientRequestIds.set(actual.method, pending);
  } else if (actual.kind === "response" && message.id !== undefined && message.id !== null) {
    pendingAgentRequestMethods.delete(String(message.id));
  }
  cursor += 1;
  flushInbound();
}

flushInbound();

const input = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (stopped || line.trim().length === 0) return;
  try {
    handleMessage(JSON.parse(line) as JsonRpcMessage);
  } catch (cause) {
    stopWithFailure("Failed to decode outbound ACP JSON-RPC", String(cause));
  }
});

input.on("close", () => {
  const processEnded = transcript.entries[cursor - 1]?.type === "runtime_exit";
  if (!stopped && cursor !== transcript.entries.length && !processEnded) {
    stopWithFailure("ACP replay input closed before transcript completion");
  }
});
