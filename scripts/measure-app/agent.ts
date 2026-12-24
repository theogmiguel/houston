#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off -- Standalone Node script.
/**
 * A local ACP agent that streams the fixed reply at the fixed delta rate, so the streaming
 * gates run the real adapter, ingestion and renderer with no account and no network.
 * Usage (spawned by the server): node agent.ts <marks-directory>.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import {
  buildReply,
  buildToolTurn,
  chunkReply,
  DELTAS_PER_SECOND,
  ITEMS_PER_SECOND,
  parseStreamDirective,
  parseToolsDirective,
  REPLY_END_MARK,
  type TurnItem,
} from "./scenario.ts";

const MODEL = { modelId: "scripted", name: "Scripted" };

interface Message {
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: {
    readonly sessionId?: string;
    readonly prompt?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  };
}

const marksDir = process.argv[2];
const cancelled = new Set<string>();

const send = (message: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId: string, value: object) =>
  send({ method: "session/update", params: { sessionId, update: value } });
const textUpdate = (sessionId: string, text: string) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The harness times its sample window from these files; renamed so it never reads half of one. */
function mark(sessionId: string, value: object): void {
  if (marksDir === undefined) return;
  const file = NodePath.join(marksDir, `stream-${sessionId}.json`);
  NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(value));
  NodeFS.renameSync(`${file}.tmp`, file);
}

async function stream(sessionId: string, replies: number): Promise<void> {
  const chunks = chunkReply(buildReply());
  const startedAt = Date.now();
  const stats = { startedAt, deltas: 0, bytes: 0, maxLateMs: 0 };
  mark(sessionId, stats);
  for (let reply = 0; reply < replies; reply += 1) {
    // A tool call closes the text segment, so a long run adds messages instead of growing one.
    if (reply > 0) {
      const toolCallId = `${sessionId}-${reply}`;
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        kind: "read",
        title: `Step ${reply}`,
        status: "completed",
      });
    }
    for (const chunk of chunks) {
      // An absolute schedule: a late timer does not push every later delta back.
      const due = startedAt + (stats.deltas * 1000) / DELTAS_PER_SECOND;
      const wait = due - Date.now();
      if (wait > 0) await sleep(wait);
      if (cancelled.has(sessionId)) return;
      stats.maxLateMs = Math.max(stats.maxLateMs, Date.now() - due);
      textUpdate(sessionId, chunk);
      stats.deltas += 1;
      stats.bytes += chunk.length;
    }
  }
  mark(sessionId, { ...stats, endedAt: Date.now() });
}

/** Text arrives in small chunks; a tool starts, runs for a moment and reports its result. */
async function sendItem(sessionId: string, item: TurnItem, toolCallId: string): Promise<void> {
  if (item.kind === "thought" || item.kind === "message") {
    const sessionUpdate = item.kind === "thought" ? "agent_thought_chunk" : "agent_message_chunk";
    for (const text of chunkReply(item.text, 60)) {
      update(sessionId, { sessionUpdate, content: { type: "text", text } });
      await sleep(10);
    }
    return;
  }
  const started =
    item.kind === "command"
      ? { kind: "execute", title: item.command, rawInput: { command: item.command } }
      : { kind: "edit", title: `Edit ${item.path}`, locations: [{ path: item.path }] };
  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    status: "in_progress",
    ...started,
  });
  await sleep(60);
  update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: "completed",
    content: [
      item.kind === "command"
        ? { type: "content", content: { type: "text", text: item.output } }
        : { type: "diff", path: item.path, oldText: item.oldText, newText: item.newText },
    ],
  });
}

async function toolTurn(sessionId: string, count: number): Promise<void> {
  const startedAt = Date.now();
  const stats = { startedAt, items: 0, maxLateMs: 0 };
  mark(sessionId, stats);
  for (const item of buildToolTurn(count)) {
    const due = startedAt + (stats.items * 1000) / ITEMS_PER_SECOND;
    const wait = due - Date.now();
    if (wait > 0) await sleep(wait);
    if (cancelled.has(sessionId)) return;
    stats.maxLateMs = Math.max(stats.maxLateMs, Date.now() - due);
    await sendItem(sessionId, item, `${sessionId}-${stats.items}`);
    stats.items += 1;
  }
  textUpdate(sessionId, `${REPLY_END_MARK}\n`);
  mark(sessionId, { ...stats, endedAt: Date.now() });
}

async function handle(message: Message): Promise<object> {
  const sessionId = message.params?.sessionId ?? "";
  switch (message.method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true } },
        authMethods: [],
        agentInfo: { name: "houston-perf-scripted", version: "1" },
      };
    case "session/new":
    case "session/load":
      return {
        ...(message.method === "session/new" ? { sessionId: NodeCrypto.randomUUID() } : {}),
        models: { currentModelId: MODEL.modelId, availableModels: [MODEL] },
      };
    case "session/prompt": {
      cancelled.delete(sessionId);
      const text = (message.params?.prompt ?? []).map((block) => block.text ?? "").join("\n");
      const replies = parseStreamDirective(text);
      const items = parseToolsDirective(text);
      if (items !== undefined) await toolTurn(sessionId, items);
      else if (replies !== undefined) await stream(sessionId, replies);
      else textUpdate(sessionId, "Ready.\n");
      return { stopReason: cancelled.has(sessionId) ? "cancelled" : "end_turn" };
    }
    case "session/set_model":
    case "session/set_mode":
    case "session/close":
    case "authenticate":
      return {};
    default:
      throw new Error(`Method not found: ${message.method}`);
  }
}

const input = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (line.trim().length === 0) return;
  const message = JSON.parse(line) as Message;
  if (message.method === "session/cancel") cancelled.add(message.params?.sessionId ?? "");
  if (message.method === undefined || message.id === undefined || message.id === null) return;
  const { id } = message;
  handle(message).then(
    (result) => send({ id, result }),
    (error: Error) => send({ id, error: { code: -32601, message: error.message } }),
  );
});
// The server closing the pipe ends the agent, so none outlives the run.
input.on("close", () => process.exit(0));
