import {
  MessageId,
  NodeId,
  PlanId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveMessagesTimelineRows,
  deriveMessagesTimelineRowsWithState,
  type MessagesTimelineRowsInput,
} from "./components/chat/MessagesTimeline.logic";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
} from "./session-logic";
import {
  applyReplayEvent,
  REPLAY_RUN_ID,
  replayEvent,
  replayItem,
  replayItemEvents,
  replayNode,
  replayTime,
  seededRandom,
  startReplayTurn,
} from "./test-turn-replay";
import type { ChatMessage } from "./types";

const inputOf = (
  projection: OrchestrationV2ThreadProjection,
  extra: Partial<TimelineEntriesInput> = {},
): TimelineEntriesInput => ({
  visibleTurnItems: projection.visibleTurnItems,
  optimisticMessages: [],
  attempts: projection.attempts,
  nodes: projection.nodes,
  plans: projection.plans,
  ...extra,
});

/** A full derivation that can reuse nothing: every row is a new object. */
const deriveFromScratch = (input: TimelineEntriesInput) =>
  deriveTimelineEntriesFromVisibleTurnItems({
    ...input,
    visibleTurnItems: input.visibleTurnItems.map((row) => ({ ...row })),
  });

const newEntries = (before: TimelineEntriesProjection, after: TimelineEntriesProjection) => {
  const seen = new Set(before.entries);
  return after.entries.filter((entry) => !seen.has(entry)).map((entry) => entry.id);
};

describe("timeline entry reuse", () => {
  function longTurn(items: number) {
    let projection = startReplayTurn();
    for (let index = 1; index <= items; index += 1) {
      for (const event of replayItemEvents(index, index % 3 === 0 ? "edit" : "command")) {
        projection = applyReplayEvent(projection, event);
      }
    }
    return {
      projection,
      state: deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(projection)),
    };
  }

  it("builds one entry for an appended item, however long the turn is", () => {
    let { projection, state } = longTurn(50);
    const built: string[][] = [];
    for (const event of replayItemEvents(51, "command")) {
      projection = applyReplayEvent(projection, event);
      const next = deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(projection), state);
      built.push(newEntries(state, next));
      state = next;
    }
    // Node running, item running, item completed, node completed.
    expect(built).toEqual([[], ["item-51"], ["item-51"], []]);
  });

  it("keeps the same array when a node update moves no entry", () => {
    const { projection, state } = longTurn(5);
    const next = applyReplayEvent(
      projection,
      replayEvent("node.updated", replayNode("node-3", "failed")),
    );
    expect(next.nodes).not.toBe(projection.nodes);
    expect(deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(next), state).entries).toBe(
      state.entries,
    );
  });

  it("rebuilds an entry whose attempt changed", () => {
    const { projection, state } = longTurn(3);
    const next = applyReplayEvent(
      projection,
      replayEvent("run-attempt.updated", { ...projection.attempts[0]!, status: "superseded" }),
    );
    const derived = deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(next), state);
    expect(derived.entries.map((entry) => entry.attempt?.status)).toEqual(
      derived.entries.map(() => "superseded"),
    );
    expect(derived.entries).toStrictEqual(deriveFromScratch(inputOf(next)));
  });
});

const RUNS = [REPLAY_RUN_ID, RunId.make("run-b"), RunId.make("run-c")];
const ITEM_TYPES = [
  "command",
  "edit",
  "read",
  "reasoning",
  "text",
  "user",
  "plan",
  "notification",
  "question",
  "answer-message",
  "error",
  "subagent",
  "todo",
  "compaction",
  "notice",
] as const;

type Random = () => number;
const pick = <T>(random: Random, values: ReadonlyArray<T>): T =>
  values[Math.floor(random() * values.length)]!;

function randomItem(random: Random, index: number, ordinal: number): OrchestrationV2TurnItem {
  const status = pick(random, ["running", "running", "completed", "completed", "failed"] as const);
  // Some nodes exist, some arrive later, so an item's attempt can resolve after the item.
  const nodeId = pick(random, ["node-a", "node-b", "node-c", "node-late", "replay-root"]);
  const runId = random() < 0.7 ? REPLAY_RUN_ID : pick(random, RUNS);
  const at = (kind: Parameters<typeof replayItem>[1]) => ({
    ...replayItem(index, kind, status, 0, nodeId),
    runId,
    ordinal,
  });
  const base = () => {
    const {
      type: _type,
      input: _input,
      output: _output,
      exitCode: _exitCode,
      ...rest
    } = at("command") as Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
    return rest;
  };
  const type = pick(random, ITEM_TYPES);
  switch (type) {
    case "command":
    case "edit":
    case "read":
    case "reasoning":
    case "text":
      return at(type);
    case "user": {
      const intent = pick(random, ["turn_start", "steer", "queued_turn"] as const);
      return {
        ...base(),
        type: "user_message",
        status: intent === "queued_turn" && random() < 0.5 ? "pending" : "completed",
        messageId: MessageId.make(`message-${index}`),
        text: random() < 0.15 ? "/compact" : "Do the next step.",
        attachments:
          random() < 0.4
            ? [
                {
                  type: "image",
                  id: `attachment-${index % 4}`,
                  name: "shot.png",
                  mimeType: "image/png",
                  sizeBytes: 10,
                },
              ]
            : [],
        inputIntent: intent,
        createdBy: "user",
        creationSource: "web",
      } as OrchestrationV2TurnItem;
    }
    case "answer-message":
      return {
        ...base(),
        type: "user_message",
        messageId: MessageId.make(`async-answer:request-${Math.floor(random() * 4)}`),
        text: "Yes",
        attachments: [],
        inputIntent: "steer",
        createdBy: "user",
        creationSource: "web",
      } as OrchestrationV2TurnItem;
    case "plan":
      return {
        ...base(),
        type: "proposed_plan",
        planId: PlanId.make(`plan-${index % 3}`),
        markdown: "# Plan",
        streaming: status === "running",
      };
    case "notification":
      return {
        ...base(),
        type: "notification",
        summary: "Background work finished",
        source: { kind: "command" },
      } as unknown as OrchestrationV2TurnItem;
    case "question":
      return {
        ...base(),
        type: "user_input_request",
        requestId: RuntimeRequestId.make(`request-${Math.floor(random() * 4)}`),
        questions: [],
      };
    case "error":
      return {
        ...base(),
        type: "error",
        failure: { class: "provider_error", message: "The provider failed." },
        ...(random() < 0.6 ? { retry: { attempt: 1, maxAttempts: 3, retryDelayMs: 500 } } : {}),
      } as unknown as OrchestrationV2TurnItem;
    case "subagent":
      return {
        ...base(),
        type: "subagent",
        subagentId: NodeId.make(`subagent-${index}`),
        origin: "app_owned",
        prompt: "Look around",
        result: null,
      } as unknown as OrchestrationV2TurnItem;
    case "todo":
      return {
        ...base(),
        type: "todo_list",
        planId: PlanId.make(`plan-${index % 3}`),
        steps: [{ id: "step", text: "Read", status: "running" }],
      } as unknown as OrchestrationV2TurnItem;
    case "compaction":
      return { ...base(), type: "compaction" } as unknown as OrchestrationV2TurnItem;
    case "notice":
      return { ...base(), type: "system_notice", message: "Restarted" } as OrchestrationV2TurnItem;
  }
}

function clientMessage(index: number, random: Random): ChatMessage {
  const createdAt = new Date(Date.UTC(2026, 0, 1) + Math.floor(random() * 300) * 1_000);
  return {
    id: MessageId.make(random() < 0.3 ? `message-${index}` : `client-${index}`),
    role: "user",
    text: "Queued text",
    runId: null,
    streaming: false,
    createdAt: createdAt.toISOString(),
    updatedAt: createdAt.toISOString(),
    ...(random() < 0.3 ? { inputIntent: "queued_turn" as const } : {}),
  };
}

function replaceRow(
  projection: OrchestrationV2ThreadProjection,
  random: Random,
  change: (item: OrchestrationV2TurnItem) => OrchestrationV2TurnItem | null,
): OrchestrationV2ThreadProjection {
  // Mostly the newest rows, as a provider streams, but any row can change.
  const count = projection.visibleTurnItems.length;
  if (count === 0) return projection;
  const offset = Math.floor(random() * (random() < 0.7 ? Math.min(3, count) : count));
  const item = projection.visibleTurnItems[count - 1 - offset]!.item;
  const next = change(item);
  return next === null
    ? projection
    : applyReplayEvent(projection, replayEvent("turn-item.updated", next));
}

interface Thread {
  projection: OrchestrationV2ThreadProjection;
  optimisticMessages: ReadonlyArray<ChatMessage>;
  anchoredMessages: ReadonlyArray<ChatMessage>;
  attachmentUrlById: ReadonlyMap<string, string>;
  view: Omit<MessagesTimelineRowsInput, "timelineEntries">;
  items: number;
}

function step(thread: Thread, random: Random): void {
  const roll = Math.floor(random() * 100);
  const { projection } = thread;
  if (roll < 30) {
    thread.items += 1;
    // An ordinal inside the list inserts mid-way and renumbers the rows after it.
    const ordinal = random() < 0.1 ? Math.floor(random() * thread.items) + 0.5 : thread.items;
    thread.projection = applyReplayEvent(
      projection,
      replayEvent("turn-item.updated", randomItem(random, thread.items, ordinal)),
    );
  } else if (roll < 42) {
    thread.projection = replaceRow(projection, random, (item) => ({
      ...item,
      status: pick(random, ["running", "completed", "failed", "cancelled", "interrupted"] as const),
      updatedAt: replayTime(thread.items + 1),
    }));
  } else if (roll < 52) {
    thread.projection = replaceRow(projection, random, (item) =>
      item.type === "assistant_message" || item.type === "reasoning"
        ? { ...item, text: `${item.text} more`, updatedAt: replayTime(thread.items + 2) }
        : null,
    );
  } else if (roll < 56) {
    // A retried request: the streamed block is cancelled empty, or the error retries.
    thread.projection = replaceRow(projection, random, (item) =>
      item.type === "assistant_message"
        ? { ...item, status: "cancelled", text: "", streaming: false }
        : item.type === "error" && item.retry !== undefined
          ? { ...item, retry: { ...item.retry, attempt: item.retry.attempt + 1 } }
          : item.type === "user_input_request"
            ? {
                ...item,
                questionAnswer: {
                  requestId: item.requestId,
                  answers: {},
                  attachmentsByQuestionId: {},
                },
              }
            : null,
    );
  } else if (roll < 61) {
    // Rollback drops a suffix, or one row from the middle.
    const rows = projection.visibleTurnItems;
    const cut = Math.floor(random() * rows.length);
    thread.projection = {
      ...projection,
      visibleTurnItems:
        random() < 0.6 ? rows.slice(0, cut) : rows.filter((_, index) => index !== cut),
    };
  } else if (roll < 71) {
    const node = pick(random, ["node-a", "node-b", "node-c", "node-late"]);
    const parent = NodeId.make(pick(random, ["replay-root", "retry-root", "node-a"]));
    thread.projection = applyReplayEvent(
      projection,
      replayEvent("node.updated", {
        ...replayNode(node, pick(random, ["running", "completed", "failed"] as const), parent),
        rootNodeId: NodeId.make(pick(random, ["replay-root", "replay-root", "retry-root"])),
      }),
    );
  } else if (roll < 76) {
    const attempt = projection.attempts[0]!;
    thread.projection = applyReplayEvent(
      projection,
      replayEvent("run-attempt.updated", {
        ...attempt,
        ...(random() < 0.5
          ? {
              id: RunAttemptId.make("retry-attempt"),
              rootNodeId: NodeId.make("retry-root"),
              runId: pick(random, RUNS),
            }
          : {}),
        status: pick(random, ["running", "completed", "superseded", "failed"] as const),
      }),
    );
  } else if (roll < 79) {
    thread.projection = applyReplayEvent(
      projection,
      replayEvent("plan.updated", {
        id: PlanId.make(`plan-${Math.floor(random() * 3)}`),
        kind: "proposed_plan",
        status: pick(random, ["active", "completed", "superseded"] as const),
      }),
    );
  } else if (roll < 84) {
    thread.optimisticMessages =
      random() < 0.5
        ? [...thread.optimisticMessages, clientMessage(thread.items + 1, random)]
        : thread.optimisticMessages.slice(1);
  } else if (roll < 88) {
    thread.anchoredMessages =
      random() < 0.5
        ? [...thread.anchoredMessages, clientMessage(thread.items + 100, random)]
        : thread.anchoredMessages.slice(1);
  } else if (roll < 91) {
    thread.attachmentUrlById = new Map(
      random() < 0.5 ? [[`attachment-${Math.floor(random() * 4)}`, `blob:${thread.items}`]] : [],
    );
  } else {
    const running = random() < 0.6;
    const runId = random() < 0.7 ? REPLAY_RUN_ID : pick(random, RUNS);
    thread.view = {
      ...thread.view,
      latestRun: {
        runId,
        status: running ? "running" : pick(random, ["completed", "interrupted", "failed"] as const),
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: running ? null : "2026-01-01T00:10:00.000Z",
      },
      runningRunId: running ? runId : null,
      isWorking: running,
      expandedRunIds: new Set(RUNS.filter(() => random() < 0.3)),
      expandedAttemptIds: new Set(random() < 0.3 ? [RunAttemptId.make("replay-attempt")] : []),
      toolCallVisibility: pick(random, ["showAll", "showAll", "hideAll", "zen"] as const),
    };
  }
}

describe("incremental timeline against a full derivation", () => {
  it.each(Array.from({ length: 30 }, (_, seed) => seed + 1))(
    "matches after every change, seed %i",
    (seed) => {
      const random = seededRandom(seed * 7919);
      const thread: Thread = {
        projection: startReplayTurn(),
        optimisticMessages: [],
        anchoredMessages: [],
        attachmentUrlById: new Map(),
        view: { isWorking: true, turnDiffSummaries: [], supportsConversationRollback: true },
        items: 0,
      };
      let entries: TimelineEntriesProjection | null = null;
      let rows: ReturnType<typeof deriveMessagesTimelineRowsWithState> | null = null;
      for (let count = 0; count < 250; count += 1) {
        step(thread, random);
        const input = inputOf(thread.projection, {
          optimisticMessages: thread.optimisticMessages,
          anchoredMessages: thread.anchoredMessages,
          attachmentUrlById: thread.attachmentUrlById,
        });
        entries = deriveTimelineEntriesFromVisibleTurnItemsWithState(input, entries);
        rows = deriveMessagesTimelineRowsWithState(
          { ...thread.view, timelineEntries: entries.entries },
          rows,
        );
        const fresh = deriveFromScratch(input);
        expect(entries.entries, `entries at step ${count}`).toStrictEqual(fresh);
        expect(rows.rows, `rows at step ${count}`).toStrictEqual(
          deriveMessagesTimelineRows({ ...thread.view, timelineEntries: fresh }),
        );
      }
    },
  );
});
