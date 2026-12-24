import {
  MessageId,
  NodeId,
  PlanId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  computeStableMessagesTimelineRows,
  deriveMessagesTimelineRows,
  deriveMessagesTimelineRowsWithState,
  type MessagesTimelineRow,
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
  replayItemKind,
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

const OTHER_ANSWERS = ["message-early-5", "message-early-11"].map((id) => MessageId.make(id));
const REQUESTS = [0, 1, 2, 3].map((index) => RuntimeRequestId.make(`request-${index}`));

/** What a provider sends inside one open turn: mostly calls, and now and then anything else. */
function openTurnItem(random: Random, index: number): OrchestrationV2TurnItem {
  const roll = random();
  if (roll < 0.1) return randomItem(random, index, index);
  const kind = pick(random, ["command", "command", "edit", "read", "reasoning", "text"] as const);
  const item = {
    ...replayItem(
      index,
      kind,
      pick(random, ["running", "running", "completed", "completed", "completed", "failed"]),
      0,
      pick(random, ["node-a", "node-a", "node-b"]),
    ),
    // Some of the calls carry a name and take a line of their own.
    title: random() < 0.25 ? `Check part ${index}` : null,
    runId: random() < 0.01 ? pick(random, [...RUNS, null]) : REPLAY_RUN_ID,
  } as OrchestrationV2TurnItem;
  if (roll < 0.86) return item;
  const {
    type: _type,
    input: _input,
    ...base
  } = item.type === "command_execution"
    ? item
    : (replayItem(index, "command", item.status, 0, "node-a") as Extract<
        OrchestrationV2TurnItem,
        { type: "command_execution" }
      >);
  const user = {
    ...base,
    type: "user_message",
    status: "completed",
    messageId: MessageId.make(`message-${index}`),
    text: random() < 0.1 ? "/compact" : "Also cover the other case.",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
  } as const;
  const task = `task-${index % 3}`;
  return pick(random, [
    { ...user, inputIntent: "steer" },
    { ...user, inputIntent: "steer" },
    { ...user, inputIntent: "turn_start" },
    {
      ...base,
      type: "approval_request",
      requestId: pick(random, REQUESTS),
      requestKind: "command",
      prompt: "Allow it?",
    },
    {
      ...base,
      type: "subagent",
      subagentId: task,
      origin: "app_owned",
      prompt: "Look",
      result: null,
    },
    {
      ...base,
      type: "dynamic_tool",
      toolName: "delegate_task",
      input: {},
      output: { taskId: task },
    },
    { ...base, type: "thread_created", targetThreadId: ThreadId.make(`thread-${index}`) },
    {
      ...base,
      type: "notification",
      summary: "Houston restarted and resumed this turn",
      source: { kind: "system" },
    },
    { ...base, type: "run_interrupt_result", message: "Stopped" },
  ]) as unknown as OrchestrationV2TurnItem;
}

/** Two finished turns, then the open one. */
function startOpenTurn(random: Random): OrchestrationV2ThreadProjection {
  const projection = startReplayTurn();
  const [prompt] = projection.visibleTurnItems;
  const early = [RUNS[1]!, RUNS[2]!].flatMap((runId, turn) =>
    Array.from({ length: 6 }, (_, offset) => {
      const index = turn * 6 + offset;
      const id = `early-${index}-${turn}`;
      const item: OrchestrationV2TurnItem =
        offset === 0
          ? { ...prompt!.item }
          : replayItem(
              index,
              offset > 3 ? "text" : pick(random, ["command", "edit"]),
              "completed",
              0,
            );
      return {
        ...prompt!,
        sourceItemId: id,
        item: {
          ...item,
          id,
          runId,
          ordinal: index - 100,
          ...("messageId" in item ? { messageId: MessageId.make(`message-early-${index}`) } : {}),
        },
      } as unknown as (typeof projection.visibleTurnItems)[number];
    }),
  );
  return { ...projection, visibleTurnItems: [...early, ...projection.visibleTurnItems] };
}

function toggled<T>(values: ReadonlySet<T> | undefined, value: T): ReadonlySet<T> {
  const next = new Set(values);
  if (!next.delete(value)) next.add(value);
  return next;
}

/** One thing a person, a search or the server changes around the entries. */
function changeView(
  view: Thread["view"],
  rows: ReadonlyArray<MessagesTimelineRow>,
  random: Random,
): Thread["view"] {
  const groupIds = rows.flatMap((row) => (row.kind === "work-toggle" ? [row.groupId] : []));
  const checkpoint = (runId: RunId, turn: number) => ({
    runId,
    checkpointTurnCount: turn,
    checkpointRef: `checkpoint-${turn}`,
    status: "ready",
    files: [],
    assistantMessageId: OTHER_ANSWERS[turn - 1],
  });
  const changes: ReadonlyArray<() => Partial<Thread["view"]>> = [
    () => ({
      expandedWorkGroupIds: toggled(
        view.expandedWorkGroupIds,
        pick(random, [...groupIds, "work-group:live"]),
      ),
    }),
    () => ({
      expandedWorkGroupIds: toggled(
        view.expandedWorkGroupIds,
        groupIds.at(-1) ?? "work-group:live",
      ),
    }),
    () => ({ expandedRunIds: toggled(view.expandedRunIds, pick(random, RUNS)) }),
    () => ({
      expandedAttemptIds: toggled(view.expandedAttemptIds, RunAttemptId.make("replay-attempt")),
    }),
    () => ({
      pendingApprovalRequestIds: toggled(view.pendingApprovalRequestIds, pick(random, REQUESTS)),
    }),
    () => ({
      toolCallVisibility: pick(random, ["showAll", "showAll", "hideSuccessful", "hideAll", "zen"]),
    }),
    () => ({ revealedMessageId: random() < 0.5 ? null : pick(random, OTHER_ANSWERS) }),
    () => ({
      turnDiffSummaries: [checkpoint(RUNS[1]!, 1), checkpoint(RUNS[2]!, 2)].slice(
        Math.floor(random() * 3),
      ) as unknown as MessagesTimelineRowsInput["turnDiffSummaries"],
      threadStartCheckpointReady: random() < 0.5,
      availableRevertTurnCounts: random() < 0.5 ? undefined : new Set([0, 1]),
    }),
    () => ({
      worktreeSetup:
        random() < 0.4
          ? null
          : ({
              phase: pick(random, ["running", "done", "failed"]),
              startedAt: "2026-01-01T00:00:00.000Z",
              stages: random() < 0.5 ? [{ id: "agent", status: "done" }] : [],
            } as unknown as NonNullable<MessagesTimelineRowsInput["worktreeSetup"]>),
    }),
    () => ({ runlessWorkActive: random() < 0.3 }),
    () => ({ latestRun: { ...view.latestRun!, turnEnded: random() < 0.3 } }),
    () => {
      const runId = random() < 0.85 ? REPLAY_RUN_ID : pick(random, RUNS);
      const running = random() < 0.8;
      return {
        latestRun: {
          runId,
          status: running ? "running" : pick(random, ["completed", "interrupted", "failed"]),
          startedAt: "2026-01-01T00:00:00.000Z",
          completedAt: running ? null : "2026-01-01T00:10:00.000Z",
        },
        runningRunId: running ? runId : null,
        isWorking: running,
      };
    },
  ];
  return { ...view, ...pick(random, changes)() };
}

function openTurnStep(
  thread: Thread,
  olderRows: { current: OrchestrationV2ThreadProjection["visibleTurnItems"] },
  rows: ReadonlyArray<MessagesTimelineRow>,
  random: Random,
): void {
  const roll = random();
  const { projection } = thread;
  if (roll < 0.45) {
    thread.items += 1;
    thread.projection = applyReplayEvent(
      projection,
      replayEvent("turn-item.updated", openTurnItem(random, thread.items)),
    );
  } else if (roll < 0.65) {
    thread.projection = replaceRow(projection, random, (item) =>
      item.status !== "running"
        ? null
        : { ...item, status: random() < 0.9 ? "completed" : "failed", completedAt: replayTime(1) },
    );
  } else if (roll < 0.75) {
    thread.projection = replaceRow(projection, random, (item) =>
      item.type === "assistant_message" || item.type === "reasoning"
        ? { ...item, text: `${item.text} more` }
        : null,
    );
  } else if (roll < 0.8) {
    // The oldest page leaves, or comes back.
    const visible = projection.visibleTurnItems;
    const count = Math.floor(random() * 6);
    const page = olderRows.current;
    olderRows.current = page.length > 0 ? [] : visible.slice(0, count);
    thread.projection = {
      ...projection,
      visibleTurnItems: page.length > 0 ? [...page, ...visible] : visible.slice(count),
    };
  } else if (roll < 0.9) {
    thread.view = changeView(thread.view, rows, random);
  } else {
    step(thread, random);
    // `step` replaces the whole view; the open turn goes on.
    if (random() < 0.8) {
      thread.view = {
        ...thread.view,
        isWorking: true,
        runningRunId: REPLAY_RUN_ID,
        toolCallVisibility: "showAll",
      };
    }
  }
}

/** Message ids are unique, and a run has one prompt, so it has one `/compact` at most. */
function repeatsAnId({ visibleTurnItems }: OrchestrationV2ThreadProjection): boolean {
  const ids = visibleTurnItems.flatMap(({ item }) =>
    item.type === "user_message" && item.text === "/compact"
      ? [item.messageId, item.runId]
      : "messageId" in item
        ? [item.messageId]
        : [],
  );
  return new Set(ids).size < ids.length;
}

const replayItemOf = (
  index: number,
  kind: Parameters<typeof replayItem>[1],
  runId: RunId = REPLAY_RUN_ID,
  nodeId = "node-a",
): OrchestrationV2TurnItem => ({ ...replayItem(index, kind, "completed", 0, nodeId), runId });

const prompt = (index: number, runId: RunId): OrchestrationV2TurnItem =>
  ({
    ...startReplayTurn().visibleTurnItems[0]!.item,
    id: TurnItemId.make(`item-${index}`),
    messageId: MessageId.make(`message-${index}`),
    runId,
    ordinal: index,
  }) as OrchestrationV2TurnItem;

const subagentOf = (
  index: number,
  status: "running" | "completed",
  nodeId: string,
): OrchestrationV2TurnItem =>
  ({
    ...replayItem(index, "command", status, 0, nodeId),
    type: "subagent",
    subagentId: `subagent-${index}`,
    origin: "provider_native",
    prompt: "Look",
    result: null,
  }) as unknown as OrchestrationV2TurnItem;

describe("rows of an open turn against a full derivation", () => {
  const openView: Thread["view"] = {
    isWorking: true,
    latestRun: {
      runId: REPLAY_RUN_ID,
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
    },
    runningRunId: REPLAY_RUN_ID,
    activeTurnStartedAt: "2026-01-01T00:00:00.000Z",
    turnDiffSummaries: [],
    supportsConversationRollback: true,
  };

  const SEEDS = Array.from({ length: 40 }, (_, seed) => seed + 1);
  let updatesThatKeptRows = 0;

  it.each(SEEDS)("matches after every change, seed %i", (seed) => {
    const random = seededRandom(seed * 104_729);
    const thread: Thread = {
      projection: startOpenTurn(random),
      optimisticMessages: [],
      anchoredMessages: [],
      attachmentUrlById: new Map(),
      view: openView,
      items: 0,
    };
    const olderRows = { current: [] };
    let entries: TimelineEntriesProjection | null = null;
    let rows: ReturnType<typeof deriveMessagesTimelineRowsWithState> | null = null;
    let stable = computeStableMessagesTimelineRows([], { byId: new Map(), result: [] });
    let compared = stable;
    for (let count = 0; count < 200; count += 1) {
      const { projection } = thread;
      openTurnStep(thread, olderRows, rows?.rows ?? [], random);
      if (repeatsAnId(thread.projection)) thread.projection = projection;
      entries = deriveTimelineEntriesFromVisibleTurnItemsWithState(
        inputOf(thread.projection, {
          optimisticMessages: thread.optimisticMessages,
          anchoredMessages: thread.anchoredMessages,
          attachmentUrlById: thread.attachmentUrlById,
        }),
        entries,
      );
      const before = new Set(rows?.rows);
      const input = { ...thread.view, timelineEntries: entries.entries };
      rows = deriveMessagesTimelineRowsWithState(input, rows);
      if (rows.rows.some((row) => before.has(row)) && rows.rows.some((row) => !before.has(row))) {
        updatesThatKeptRows += 1;
      }
      stable = computeStableMessagesTimelineRows(rows.rows, stable);
      const full = deriveMessagesTimelineRows(input);
      expect(rows.rows, `rows at step ${count}`).toStrictEqual(full);
      // Without `source` every row is compared with the one kept before it.
      compared = computeStableMessagesTimelineRows(full, {
        byId: compared.byId,
        result: compared.result,
      });
      expect(stable.result, `stable rows at step ${count}`).toStrictEqual(compared.result);
    }
  });

  it("kept rows in many of those changes, so they did not only compare full derivations", () => {
    expect(updatesThatKeptRows).toBeGreaterThan(1_000);
  });

  // Orders the random turns above rarely reach; each needs a check of its own to stay correct.
  describe.each<{
    name: string;
    items: ReadonlyArray<OrchestrationV2TurnItem>;
    then: OrchestrationV2TurnItem;
    view?: Partial<Thread["view"]>;
  }>([
    {
      name: "an answer of the open run from before its own prompt",
      items: [
        prompt(1, RUNS[1]!),
        replayItemOf(2, "command", RUNS[1]!),
        replayItemOf(3, "text"),
        prompt(4, REPLAY_RUN_ID),
        replayItemOf(5, "command"),
      ],
      then: replayItemOf(6, "text"),
    },
    {
      name: "late work of a superseded attempt whose answer looked complete",
      items: [
        prompt(1, REPLAY_RUN_ID),
        replayItemOf(2, "command", REPLAY_RUN_ID, "node-old"),
        replayItemOf(3, "text", REPLAY_RUN_ID, "node-old"),
        replayItemOf(4, "command"),
      ],
      then: replayItemOf(5, "command", REPLAY_RUN_ID, "node-old"),
    },
    {
      name: "late work of a superseded attempt after a subagent that is still running",
      items: [
        prompt(1, REPLAY_RUN_ID),
        subagentOf(2, "completed", "node-old"),
        replayItemOf(3, "command"),
        subagentOf(4, "running", "node-a"),
        replayItemOf(5, "command"),
        replayItemOf(6, "command", REPLAY_RUN_ID, "node-old"),
      ],
      then: replayItemOf(7, "command"),
    },
    {
      name: "answers of two finished runs in turns",
      items: [
        prompt(1, RUNS[1]!),
        replayItemOf(2, "text", RUNS[1]!),
        replayItemOf(3, "text", RUNS[2]!, "node-other"),
        replayItemOf(4, "text", RUNS[1]!),
        prompt(5, REPLAY_RUN_ID),
        replayItemOf(6, "text"),
      ],
      then: replayItemOf(7, "command"),
    },
    {
      name: "a second final answer in zen",
      items: [
        prompt(1, REPLAY_RUN_ID),
        replayItemOf(2, "text"),
        { ...replayItemOf(3, "command"), status: "failed" },
      ],
      then: replayItemOf(4, "text"),
      view: {
        toolCallVisibility: "zen",
        latestRun: { ...openView.latestRun!, turnEnded: true },
      },
    },
  ])("$name", ({ items, then, view }) => {
    it("matches a full derivation", () => {
      const start = startReplayTurn();
      const [attempt] = start.attempts;
      const superseded = (id: string, rootNodeId: string, runId: RunId) => ({
        ...attempt!,
        id: RunAttemptId.make(id),
        rootNodeId: NodeId.make(rootNodeId),
        runId,
        status: "superseded" as const,
        completedAt: replayTime(100),
      });
      const before: OrchestrationV2ThreadProjection = {
        ...start,
        visibleTurnItems: [],
        attempts: [
          attempt!,
          superseded("old-attempt", "node-old", REPLAY_RUN_ID),
          superseded("other-attempt", "node-other", RUNS[2]!),
        ],
      };
      const add = (projection: OrchestrationV2ThreadProjection, item: OrchestrationV2TurnItem) =>
        applyReplayEvent(projection, replayEvent("turn-item.updated", item));
      const running = items.reduce(add, before);
      const entries = deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(running));
      const rows = deriveMessagesTimelineRowsWithState({
        ...openView,
        ...view,
        timelineEntries: entries.entries,
      });
      const input = {
        ...openView,
        ...view,
        timelineEntries: deriveTimelineEntriesFromVisibleTurnItemsWithState(
          inputOf(add(running, then)),
          entries,
        ).entries,
      };
      expect(deriveMessagesTimelineRowsWithState(input, rows).rows).toStrictEqual(
        deriveMessagesTimelineRows(input),
      );
    });
  });

  it("drops a removed row when two of the rows before it shared an id", () => {
    const entries = deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(startReplayTurn()));
    const [row] = deriveMessagesTimelineRows({ ...openView, timelineEntries: entries.entries });
    const twice = [row!, { ...row! }];
    const before = computeStableMessagesTimelineRows(twice, { byId: new Map(), result: [] });
    expect(computeStableMessagesTimelineRows([twice[0]!], before).result).toHaveLength(1);
  });

  it("builds only the last rows for a new call, however long the turn is", () => {
    const random = seededRandom(7);
    let projection = startReplayTurn();
    const apply = (index: number, kind: Parameters<typeof replayItemEvents>[1]) => {
      for (const event of replayItemEvents(index, kind)) {
        projection = applyReplayEvent(projection, event);
      }
    };
    for (let index = 1; index <= 1_250; index += 1) apply(index, replayItemKind(random));
    let entries = deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(projection));
    let rows = deriveMessagesTimelineRowsWithState({
      ...openView,
      timelineEntries: entries.entries,
    });
    expect(rows.rows.length).toBeGreaterThan(400);
    for (const event of replayItemEvents(1_251, "command")) {
      projection = applyReplayEvent(projection, event);
      entries = deriveTimelineEntriesFromVisibleTurnItemsWithState(inputOf(projection), entries);
      const before = new Set(rows.rows);
      rows = deriveMessagesTimelineRowsWithState(
        { ...openView, timelineEntries: entries.entries },
        rows,
      );
      expect(rows.rows.filter((row) => !before.has(row)).length).toBeLessThan(10);
    }
  });
});
