// The command read narrows nodes, turn items and messages to the rows commands act on. The
// narrowed reads must return exactly the rows of the full reads filtered in JavaScript, on short
// and long threads, child threads and both settled and open nodes.
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  type ModelSelection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layer = Layer.fresh(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
);
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

const SETTLED_LEAF_KINDS = ["tool_call", "assistant_message", "reasoning"] as const;
const SETTLED_LEAF_STATUSES = [
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
] as const;
const ACTIVE_RUN_STATUSES = ["preparing", "queued", "starting", "running", "waiting"] as const;

type Store = ProjectionStore.ProjectionStoreV2["Service"];

const createThread = (
  store: Store,
  now: DateTime.Utc,
  threadId: ThreadId,
  lineage: {
    readonly parentThreadId: ThreadId | null;
    readonly relationshipToParent: "subagent" | null;
    readonly rootThreadId: ThreadId;
  } = { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
) =>
  store.apply({
    id: EventId.make(`event:${threadId}:created`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("project:command-read"),
      title: `Thread ${threadId}`,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage,
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });

const createRun = (
  store: Store,
  now: DateTime.Utc,
  threadId: ThreadId,
  ordinal: number,
  status: (typeof ACTIVE_RUN_STATUSES)[number] | "completed" | "failed" | "cancelled",
) => {
  const runId = RunId.make(`run:${threadId}:${ordinal}`);
  const rootNodeId = NodeId.make(`node:${threadId}:${ordinal}:root`);
  return store
    .apply({
      id: EventId.make(`event:${runId}:created`),
      type: "run.created",
      threadId,
      runId,
      nodeId: rootNodeId,
      driver,
      providerInstanceId,
      occurredAt: now,
      payload: {
        id: runId,
        threadId,
        ordinal,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make(`message:${threadId}:${ordinal}`),
        rootNodeId,
        activeAttemptId: null,
        status,
        requestedAt: now,
        startedAt: now,
        completedAt: ACTIVE_RUN_STATUSES.some((active) => active === status) ? null : now,
        checkpointId: null,
        contextHandoffId: null,
      },
    })
    .pipe(Effect.as({ runId, rootNodeId }));
};

const addNode = (
  store: Store,
  now: DateTime.Utc,
  threadId: ThreadId,
  runId: RunId,
  rootNodeId: NodeId,
  ordinal: number,
  kind: "tool_call" | "assistant_message" | "reasoning" | "subagent" | "root_turn",
  status:
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "rolled_back"
    | "running"
    | "pending",
) => {
  const id = NodeId.make(`node:${threadId}:${ordinal}:${kind}:${status}`);
  return store.apply({
    id: EventId.make(`event:${id}`),
    type: "node.updated",
    threadId,
    runId,
    nodeId: id,
    driver,
    occurredAt: now,
    payload: {
      id,
      threadId,
      runId,
      rootNodeId,
      parentNodeId: kind === "root_turn" ? null : rootNodeId,
      kind,
      status,
      countsForRun: kind === "root_turn",
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: status === "running" || status === "pending" ? null : now,
    },
  });
};

const itemBase = (
  now: DateTime.Utc,
  threadId: ThreadId,
  runId: RunId,
  rootNodeId: NodeId,
  ordinal: number,
) => ({
  id: TurnItemId.make(`item:${threadId}:${ordinal}`),
  threadId,
  runId,
  nodeId: rootNodeId,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});

const addItem = (
  store: Store,
  now: DateTime.Utc,
  threadId: ThreadId,
  runId: RunId,
  rootNodeId: NodeId,
  ordinal: number,
  type: OrchestrationV2TurnItem["type"],
) => {
  const base = itemBase(now, threadId, runId, rootNodeId, ordinal);
  const item: OrchestrationV2TurnItem =
    type === "user_message"
      ? {
          ...base,
          type,
          status: "completed",
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`message:${threadId}:${ordinal}`),
          inputIntent: "turn_start",
          text: `Turn ${ordinal}`,
          attachments: [],
        }
      : type === "error"
        ? {
            ...base,
            type,
            status: "failed",
            failure: { class: "unknown", message: "Failed.", code: null, retryable: null },
          }
        : type === "command_execution"
          ? {
              ...base,
              type,
              status: "completed",
              input: "ls",
              output: "ok",
              exitCode: 0,
            }
          : type === "assistant_message"
            ? {
                ...base,
                type,
                status: "completed",
                messageId: MessageId.make(`message:${threadId}:${ordinal}`),
                text: "done",
                streaming: false,
              }
            : type === "reasoning"
              ? { ...base, type, status: "completed", text: "because", streaming: false }
              : type === "subagent"
                ? {
                    ...base,
                    type,
                    status: "completed",
                    origin: "app_owned",
                    driver,
                    providerInstanceId,
                    subagentId: NodeId.make(`node:${threadId}:${ordinal}:task`),
                    childThreadId: ThreadId.make(`thread:${threadId}:child`),
                    prompt: "look",
                    result: "found",
                  }
                : {
                    ...base,
                    type: "system_notice",
                    status: "completed",
                    message: "note",
                  };
  return store.apply({
    id: EventId.make(`event:${base.id}`),
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver,
    occurredAt: now,
    payload: item,
  });
};

/** The nodes the full read keeps, filtered the way the command read's SQL filters them. */
const keptNodes = <
  Node extends { readonly kind: string; readonly status: string; readonly runId: RunId | null },
>(
  nodes: ReadonlyArray<Node>,
  runs: ReadonlyArray<{ readonly id: RunId; readonly status: string }>,
) => {
  const activeRunIds = new Set(
    runs
      .filter((run) => ACTIVE_RUN_STATUSES.some((active) => active === run.status))
      .map((run) => run.id),
  );
  return nodes.filter(
    (node) =>
      !(
        SETTLED_LEAF_KINDS.some((kind) => kind === node.kind) &&
        SETTLED_LEAF_STATUSES.some((status) => status === node.status) &&
        node.runId !== null &&
        !activeRunIds.has(node.runId)
      ),
  );
};

const nodeFixtures = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const build = Effect.fn("nodeFixtures.build")(function* (
    threadId: ThreadId,
    runs: number,
    lineage?: Parameters<typeof createThread>[3],
  ) {
    yield* createThread(store, now, threadId, lineage);
    const statuses = ["completed", "running", "queued", "waiting"] as const;
    const kinds = ["tool_call", "assistant_message", "reasoning", "subagent", "root_turn"] as const;
    const nodeStatuses = [
      "completed",
      "interrupted",
      "failed",
      "cancelled",
      "rolled_back",
      "running",
      "pending",
    ] as const;
    for (let ordinal = 1; ordinal <= runs; ordinal += 1) {
      const run = yield* createRun(
        store,
        now,
        threadId,
        ordinal,
        statuses[(ordinal - 1) % statuses.length]!,
      );
      for (let index = 0; index < 8; index += 1) {
        yield* addNode(
          store,
          now,
          threadId,
          run.runId,
          run.rootNodeId,
          ordinal * 10 + index,
          kinds[(ordinal + index) % kinds.length]!,
          nodeStatuses[(ordinal * 3 + index) % nodeStatuses.length]!,
        );
      }
    }
  });
  yield* build(ThreadId.make("thread:short"), 1);
  yield* build(ThreadId.make("thread:long"), 40);
  yield* build(ThreadId.make("thread:child"), 10, {
    parentThreadId: ThreadId.make("thread:long"),
    relationshipToParent: "subagent",
    rootThreadId: ThreadId.make("thread:long"),
  });
});

const itemFixtures = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const build = Effect.fn("itemFixtures.build")(function* (threadId: ThreadId, runs: number) {
    yield* createThread(store, now, threadId);
    const types = [
      "user_message",
      "error",
      "command_execution",
      "assistant_message",
      "reasoning",
      "subagent",
    ] as const;
    for (let ordinal = 1; ordinal <= runs; ordinal += 1) {
      const run = yield* createRun(store, now, threadId, ordinal, "completed");
      for (let index = 0; index < 6; index += 1) {
        yield* addItem(
          store,
          now,
          threadId,
          run.runId,
          run.rootNodeId,
          ordinal * 10 + index,
          types[(ordinal + index) % types.length]!,
        );
      }
    }
  });
  yield* build(ThreadId.make("thread:items-short"), 1);
  yield* build(ThreadId.make("thread:items-long"), 40);
});

describe("the command read returns exactly the rows the full read keeps", () => {
  it.effect("nodes: settled leaves are dropped except those of active runs", () =>
    Effect.gen(function* () {
      yield* nodeFixtures;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      for (const threadId of [
        ThreadId.make("thread:short"),
        ThreadId.make("thread:long"),
        ThreadId.make("thread:child"),
      ]) {
        const full = yield* store.getThreadRecords(threadId, ["runs", "nodes"]);
        const narrowed = yield* store.getThreadRecords(threadId, ["nodes"], {
          omitSettledLeafNodes: true,
        });
        assert.deepEqual(narrowed.nodes, keptNodes(full.nodes, full.runs), threadId);
        assert.isBelow(narrowed.nodes.length, full.nodes.length, threadId);
        assert.isAbove(narrowed.nodes.length, 0, threadId);
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("turn items: only the requested conversation types are read", () =>
    Effect.gen(function* () {
      yield* itemFixtures;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      for (const threadId of [
        ThreadId.make("thread:items-short"),
        ThreadId.make("thread:items-long"),
      ]) {
        const full = yield* store.getThreadRecords(threadId, ["turnItems"]);
        const narrowed = yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["user_message", "error"],
        });
        assert.deepEqual(
          narrowed.turnItems,
          full.turnItems.filter((item) => item.type === "user_message" || item.type === "error"),
          threadId,
        );
        assert.isBelow(narrowed.turnItems.length, full.turnItems.length, threadId);
      }
    }).pipe(Effect.provide(layer)),
  );
});
