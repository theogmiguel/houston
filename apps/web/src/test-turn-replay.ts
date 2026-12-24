import { applyOrchestrationV2ProjectionEvent } from "@houston-app/client-runtime/state/orchestration-v2-projection";
import {
  MessageId,
  NodeId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";

import { makeThreadProjectionFixture } from "./test-fixtures";

export const REPLAY_RUN_ID = RunId.make("replay-run");
const THREAD_ID = ThreadId.make("thread-test");
const ROOT_NODE_ID = NodeId.make("replay-root");
const ATTEMPT_ID = RunAttemptId.make("replay-attempt");

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

export const replayTime = (tick: number) =>
  DateTime.makeUnsafe(new Date(Date.UTC(2026, 0, 1) + tick * 1_000).toISOString());

export function replayNode(
  id: string,
  status: OrchestrationV2ExecutionNode["status"],
  parentNodeId: OrchestrationV2ExecutionNode["parentNodeId"] = ROOT_NODE_ID,
): OrchestrationV2ExecutionNode {
  return {
    id: NodeId.make(id),
    threadId: THREAD_ID,
    runId: REPLAY_RUN_ID,
    parentNodeId,
    rootNodeId: ROOT_NODE_ID,
    kind: "tool_call",
    status,
    countsForRun: true,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: replayTime(0),
    completedAt: null,
  };
}

export type ReplayItemKind = "command" | "reasoning" | "edit" | "text" | "read";

/** A command-heavy agent turn, as weights out of 95. */
export function replayItemKind(random: () => number): ReplayItemKind {
  const roll = Math.floor(random() * 95);
  if (roll < 21) return "reasoning";
  if (roll < 32) return "text";
  if (roll < 46) return "edit";
  return roll < 87 ? "command" : "read";
}

export function replayItem(
  index: number,
  kind: ReplayItemKind,
  status: OrchestrationV2TurnItem["status"],
  chunk: number,
  nodeId = `node-${index}`,
): OrchestrationV2TurnItem {
  const base = {
    id: TurnItemId.make(`item-${index}`),
    threadId: THREAD_ID,
    runId: REPLAY_RUN_ID,
    nodeId: NodeId.make(nodeId),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: index,
    status,
    title: null,
    startedAt: replayTime(index),
    completedAt: status === "completed" ? replayTime(index) : null,
    updatedAt: replayTime(index + chunk),
  };
  const text = "Looking at the module before changing it. ".repeat(chunk + 1);
  switch (kind) {
    case "reasoning":
      return { ...base, type: "reasoning", text, streaming: status === "running" };
    case "text":
      return {
        ...base,
        type: "assistant_message",
        messageId: MessageId.make(`message-${index}`),
        text,
        streaming: status === "running",
      };
    case "edit":
      return {
        ...base,
        type: "file_change",
        fileName: `src/file${index % 40}.ts`,
        additions: 12,
        deletions: 8,
      };
    case "command":
      return {
        ...base,
        type: "command_execution",
        input: `rg -n "symbol ${index}" src | head -40`,
        ...(status === "completed" ? { output: "match\n".repeat(20), exitCode: 0 } : {}),
      };
    case "read":
      return {
        ...base,
        type: "dynamic_tool",
        toolName: "Read",
        input: { file_path: `src/file${index % 40}.ts` },
      };
  }
}

export function replayEvent(
  type: OrchestrationV2DomainEvent["type"],
  payload: unknown,
  tick = 0,
): OrchestrationV2DomainEvent {
  return {
    type,
    threadId: THREAD_ID,
    occurredAt: replayTime(tick),
    payload,
  } as OrchestrationV2DomainEvent;
}

export function applyReplayEvent(
  projection: OrchestrationV2ThreadProjection,
  event: OrchestrationV2DomainEvent,
): OrchestrationV2ThreadProjection {
  return applyOrchestrationV2ProjectionEvent(projection, event)!;
}

/** A thread with one running turn: its user message, root node and first attempt. */
export function startReplayTurn(): OrchestrationV2ThreadProjection {
  let projection = makeThreadProjectionFixture();
  projection = applyReplayEvent(
    projection,
    replayEvent("run-attempt.created", {
      id: ATTEMPT_ID,
      runId: REPLAY_RUN_ID,
      attemptOrdinal: 1,
      rootNodeId: ROOT_NODE_ID,
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: "provider-thread",
      providerTurnId: null,
      reason: "initial",
      status: "running",
      startedAt: replayTime(0),
      completedAt: null,
    }),
  );
  projection = applyReplayEvent(
    projection,
    replayEvent("node.updated", replayNode("replay-root", "running", null)),
  );
  return applyReplayEvent(
    projection,
    replayEvent("turn-item.updated", {
      id: TurnItemId.make("item-user"),
      threadId: THREAD_ID,
      runId: REPLAY_RUN_ID,
      nodeId: ROOT_NODE_ID,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: replayTime(0),
      completedAt: replayTime(0),
      updatedAt: replayTime(0),
      type: "user_message",
      messageId: MessageId.make("message-user"),
      text: "Refactor the module.",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    }),
  );
}

/** Item `index` (from 1) as a provider streams it: its node, then the item, then both finished. */
export function replayItemEvents(
  index: number,
  kind: ReplayItemKind,
): OrchestrationV2DomainEvent[] {
  const nodeId = `node-${index}`;
  const chunks = kind === "reasoning" || kind === "text" ? 4 : 0;
  return [
    replayEvent("node.updated", replayNode(nodeId, "running"), index),
    replayEvent("turn-item.updated", replayItem(index, kind, "running", 0), index),
    ...Array.from({ length: chunks }, (_, chunk) =>
      replayEvent("turn-item.updated", replayItem(index, kind, "running", chunk + 1), index),
    ),
    replayEvent("turn-item.updated", replayItem(index, kind, "completed", chunks), index),
    replayEvent("node.updated", replayNode(nodeId, "completed"), index),
  ];
}
