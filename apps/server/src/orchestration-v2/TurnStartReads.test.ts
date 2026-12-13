import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  NodeId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  OrchestrationV2Subagent,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as TurnStartReads from "./TurnStartReads.ts";

const layerDatabase = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(["sqlite"] as const)(
  "loads startup state without obsolete transcript payloads in %s",
  (storage) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:completion-reads");
      const runId = RunId.make("run:completion-reads");
      const messageId = MessageId.make("message:completion-reads");
      const instanceId = ProviderInstanceId.make("codex");
      const thread: OrchestrationV2AppThread = {
        id: threadId,
        projectId: ProjectId.make("project:completion-reads"),
        title: "Completion controls",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const run: OrchestrationV2Run = {
        id: runId,
        threadId,
        ordinal: 2,
        providerInstanceId: instanceId,
        modelSelection: thread.modelSelection,
        providerThreadId: null,
        userMessageId: messageId,
        rootNodeId: NodeId.make("startup:root"),
        activeAttemptId: null,
        status: "queued",
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const putThread = (value: OrchestrationV2AppThread) =>
        store.apply({
          id: EventId.make(`event:thread:${value.id}`),
          type: "thread.created",
          threadId: value.id,
          occurredAt: now,
          payload: value,
        });
      const putRun = (value: OrchestrationV2Run) =>
        store.apply({
          id: EventId.make(`event:run:${value.id}:${value.status}`),
          type: "run.updated",
          threadId,
          runId: value.id,
          occurredAt: now,
          payload: value,
        });
      yield* putThread(thread);
      yield* putRun(run);
      const scopeId = CheckpointScopeId.make("startup:shared-scope");
      yield* store.apply({
        id: EventId.make("startup:root-event"),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: run.rootNodeId!,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: run.rootNodeId!,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: scopeId,
          startedAt: null,
          completedAt: null,
        },
      });
      yield* store.apply({
        id: EventId.make("startup:scope-event"),
        type: "checkpoint-scope.created",
        threadId,
        occurredAt: now,
        payload: {
          id: scopeId,
          threadId,
          runId: RunId.make("run:old"),
          nodeId: NodeId.make("startup:earlier-root"),
          parentScopeId: null,
          providerThreadId: null,
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/repo/worktree",
          createdAt: now,
        },
      });
      const message = {
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "user" as const,
        text: "Continue",
        attachments: [],
        streaming: false,
        createdBy: "agent" as const,
        creationSource: "server" as const,
        createdAt: now,
        updatedAt: now,
        delegatedCompletion: { parentRunId: RunId.make("parent-run"), generation: 1, taskIds: [] },
      };
      yield* store.apply({
        id: EventId.make("event:input"),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: message,
      });
      const oldRunId = RunId.make("run:old");
      yield* putRun({ ...run, id: oldRunId, ordinal: 1, status: "completed" });
      const item = {
        id: TurnItemId.make("item:history"),
        threadId,
        runId: oldRunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed" as const,
        title: "old command",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "command_execution" as const,
        input: "echo history",
        output: "historical result",
      };
      yield* store.apply({
        id: EventId.make("item-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: item,
      });
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
          VALUES ('obsolete-history', ${threadId}, NULL, NULL, 'assistant', 0,
            ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            type, status, ordinal, updated_at, payload_json)
          VALUES ('obsolete-tool', ${threadId}, ${oldRunId}, NULL, NULL, NULL,
            'tool_call', 'completed', 2, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
      }
      const selected = yield* store.getThreadRecords(threadId, ["runs", "messages"], {
        runIds: [runId],
        messageIds: [messageId],
      });
      assert.deepEqual(Object.keys(selected).sort(), ["messages", "runs", "thread"]);
      assert.deepEqual(
        selected.runs.map((r) => r.id),
        [runId],
      );
      assert.deepEqual(
        selected.messages.map((m) => m.id),
        [messageId],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], { messageIds: [] })).messages,
        [],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunId: oldRunId,
        })).turnItems,
        [item],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunId: runId,
        })).turnItems,
        [],
      );
      assert.equal(yield* store.getNextTurnItemOrdinal(threadId), storage === "sqlite" ? 3 : 2);
      assert.equal(yield* store.getMessageCount(threadId), storage === "sqlite" ? 2 : 1);
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], {
          messageRunIds: [runId],
        })).messages.map((message) => message.id),
        [messageId],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], { messageRunIds: [] })).messages,
        [],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunIds: [oldRunId],
        })).turnItems,
        [item],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: [] })).turnItems,
        [],
      );
      assert.deepEqual(yield* store.getThreadAttachmentIds(threadId), []);
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = json_object('text', ${"x".repeat(512_000)}, 'attachments', json_array(json_object('id', 'attachment:old'))) WHERE message_id = 'obsolete-history'`;
        assert.deepEqual(yield* store.getThreadAttachmentIds(threadId), ["attachment:old"]);
      }
      const page = yield* store.getTimelinePage(threadId, { view: "activity", limit: 1 });
      assert.deepEqual(
        page.items.map((row) => row.item),
        [item],
      );
      assert.equal(page.hasMore, storage === "sqlite");
      assert.equal(page.totalItems, storage === "sqlite" ? 2 : 1);
      assert.deepEqual(
        (yield* store.getTimelinePage(threadId, { view: "messages", limit: 1 })).items,
        [],
      );
      const context = yield* store.getTurnStartContext(threadId, runId);
      assert.equal(context.thread.id, threadId);
      assert.deepEqual(
        context.checkpointScopes.map((scope) => scope.id),
        [scopeId],
      );
      assert.equal(context.messages.find((m) => m.id === messageId)?.text, "Continue");
      assert.isTrue(context.hasConversation);
      assert.deepEqual(context.turnItems, []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId), [item]);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [oldRunId]), [item]);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [runId]), []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, []), []);
      const resultId = TurnItemId.make("interrupt-result");
      assert.isTrue(yield* store.hasUnpairedRunInterruptRequest(threadId, item.id, resultId));
      assert.isFalse(yield* store.hasUnpairedRunInterruptRequest(threadId, resultId, item.id));
      assert.isFalse(
        yield* store.hasUnpairedRunInterruptRequest(
          ThreadId.make("other-thread"),
          item.id,
          resultId,
        ),
      );
      yield* store.apply({
        id: EventId.make("interrupt-result-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: { ...item, id: resultId },
      });
      assert.isFalse(yield* store.hasUnpairedRunInterruptRequest(threadId, item.id, resultId));
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        const original = yield* sql<{ payload_json: string }>`SELECT payload_json
          FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${item.id}`;
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json = 'invalid JSON' WHERE turn_item_id = ${item.id}`;
        assert.isTrue(
          yield* store.hasUnpairedRunInterruptRequest(
            threadId,
            item.id,
            TurnItemId.make("absent-result"),
          ),
        );
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json = ${original[0]!.payload_json} WHERE turn_item_id = ${item.id}`;
      }
      for (const text of ["/compact", " \t/COMPACT\n", "\u00a0/compact\u3000"]) {
        yield* store.apply({
          id: EventId.make("compact-input"),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...message, text },
        });
        assert.isFalse((yield* store.getTurnStartContext(threadId, runId)).hasConversation);
      }
      const marker = {
        ...message,
        id: MessageId.make("old-compact"),
        runId: oldRunId,
        text: "\t/COMPACT\n",
      };
      yield* store.apply({
        id: EventId.make("old-compact-input"),
        type: "message.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: marker,
      });
      assert.include(
        (yield* store.getTurnStartContext(threadId, runId)).messages.map((m) => m.id),
        marker.id,
      );
      const other = ThreadId.make("other");
      yield* putThread({ ...thread, id: other });
      assert.deepEqual((yield* store.getTurnStartContext(other, runId)).messages, []);
      assert.deepEqual(yield* store.getTurnStartHistory(other, [oldRunId]), []);
      assert.isFalse((yield* store.getTurnStartContext(other, runId)).hasConversation);
      assert.instanceOf(
        yield* store.getTurnStartContext(ThreadId.make("missing"), runId).pipe(Effect.flip),
        ProjectionStore.ProjectionStoreThreadNotFoundError,
      );
      const file = {
        type: "file" as const,
        id: "message-file",
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
      };
      yield* store.apply({
        id: EventId.make("attachment:message-event"),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: { ...message, attachments: [file] },
      });
      yield* store.apply({
        id: EventId.make("attachment:question-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: {
          ...item,
          id: TurnItemId.make("attachment:question"),
          type: "user_input_request",
          requestId: RuntimeRequestId.make("attachment:request"),
          questions: [],
          questionAnswer: {
            requestId: "attachment:request",
            answers: { document: ["See document"], image: ["See image"] },
            attachmentsByQuestionId: {
              document: [{ ...file, id: "answer-document" }],
              image: [
                {
                  type: "image",
                  id: "answer-image",
                  name: "photo.png",
                  mimeType: "image/png",
                  sizeBytes: 8,
                },
              ],
            },
          },
        },
      });
      assert.deepEqual((yield* store.getThreadAttachmentIds(threadId)).toSorted(), [
        "answer-document",
        "answer-image",
        "attachment:old",
        "message-file",
      ]);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "counts a native fork's inherited history as conversation for its first /compact in sqlite",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("claudeAgent");
      const sourceId = ThreadId.make("thread:fork-source");
      const forkId = ThreadId.make("thread:fork-target");
      const sourceRunId = RunId.make("run:fork-source-third");
      const forkRunId = RunId.make("run:fork-compact");
      const source: OrchestrationV2AppThread = {
        id: sourceId,
        projectId: ProjectId.make("project:fork-compact"),
        title: "Source",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "claude-opus-5-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: sourceId },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const fork: OrchestrationV2AppThread = {
        ...source,
        id: forkId,
        title: "Fork",
        lineage: { parentThreadId: sourceId, relationshipToParent: "fork", rootThreadId: sourceId },
        forkedFrom: { type: "run", threadId: sourceId, runId: sourceRunId },
      };
      const run = (threadId: ThreadId, id: RunId, status: OrchestrationV2Run["status"]) =>
        ({
          id,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection: source.modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`message:${id}`),
          rootNodeId: NodeId.make(`node:${id}`),
          activeAttemptId: null,
          status,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        }) satisfies OrchestrationV2Run;
      const userMessage = (threadId: ThreadId, runId: RunId, text: string) =>
        store.apply({
          id: EventId.make(`event:message:${runId}`),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: MessageId.make(`message:${runId}`),
            threadId,
            runId,
            nodeId: null,
            role: "user",
            text,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
          },
        });
      for (const thread of [source, fork]) {
        yield* store.apply({
          id: EventId.make(`event:thread:${thread.id}`),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        });
      }
      for (const [threadId, value] of [
        [sourceId, run(sourceId, sourceRunId, "completed")],
        [forkId, run(forkId, forkRunId, "queued")],
      ] as const) {
        yield* store.apply({
          id: EventId.make(`event:run:${value.id}`),
          type: "run.updated",
          threadId,
          runId: value.id,
          occurredAt: now,
          payload: value,
        });
      }
      yield* userMessage(sourceId, sourceRunId, "THIRD");
      yield* store.apply({
        id: EventId.make("event:fork-transfer"),
        type: "context-transfer.created",
        threadId: forkId,
        occurredAt: now,
        payload: {
          id: ContextTransferId.make("transfer:fork-compact"),
          type: "fork",
          sourceThreadId: sourceId,
          targetThreadId: forkId,
          sourcePoint: { threadId: sourceId, runId: sourceRunId },
          basePoint: null,
          sourceProviderInstanceId: instanceId,
          targetProviderInstanceId: instanceId,
          targetRunId: forkRunId,
          status: "pending",
          resolution: {
            strategy: "native_fork",
            providerThreadRef: {
              driver: ProviderDriverKind.make("claudeAgent"),
              nativeId: "native-fork-source",
              strength: "strong",
            },
          },
          createdBy: "user",
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: null,
        },
      });
      yield* userMessage(forkId, forkRunId, "/compact");

      assert.isTrue((yield* store.getTurnStartContext(forkId, forkRunId)).hasConversation);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect(
  "narrows the turn-start context to the rows its decisions read without changing a decision",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("codex");
      const driver = ProviderDriverKind.make("codex");
      const projectId = ProjectId.make("project:turn-start-reads");
      const modelSelection = { instanceId, model: "test" };

      const threadFor = (
        id: ThreadId,
        overrides: Partial<OrchestrationV2AppThread> = {},
      ): OrchestrationV2AppThread => ({
        id,
        projectId,
        title: `Thread ${id}`,
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
        ...overrides,
      });

      const runFor = (
        threadId: ThreadId,
        id: RunId,
        ordinal: number,
        status: OrchestrationV2Run["status"],
        providerThreadId: ProviderThreadId,
        userMessageId: MessageId,
      ): OrchestrationV2Run => ({
        id,
        threadId,
        ordinal,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId,
        rootNodeId: NodeId.make(`node:${id}`),
        activeAttemptId: null,
        status,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      });

      const messageFor = (
        threadId: ThreadId,
        runId: RunId,
        id: MessageId,
        text: string,
      ): OrchestrationV2ConversationMessage => ({
        id,
        threadId,
        runId,
        nodeId: null,
        role: "user",
        text,
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
      });

      const providerThreadFor = (
        id: ProviderThreadId,
        appThreadId: ThreadId,
        nativeId: string,
      ): OrchestrationV2ProviderThread => ({
        id,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId, strength: "strong" },
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      });

      const put = (event: Parameters<typeof store.apply>[0]) => store.apply(event);

      const putThread = (thread: OrchestrationV2AppThread) =>
        put({
          id: EventId.make(`event:thread:${thread.id}`),
          type: "thread.created",
          threadId: thread.id,
          occurredAt: now,
          payload: thread,
        });
      const putRun = (run: OrchestrationV2Run) =>
        put({
          id: EventId.make(`event:run:${run.id}:${run.status}`),
          type: "run.updated",
          threadId: run.threadId,
          runId: run.id,
          occurredAt: now,
          payload: run,
        });
      const putMessage = (message: OrchestrationV2ConversationMessage) =>
        put({
          id: EventId.make(`event:message:${message.id}`),
          type: "message.updated",
          threadId: message.threadId,
          runId: message.runId ?? undefined,
          occurredAt: now,
          payload: message,
        });
      const putProviderThread = (providerThread: OrchestrationV2ProviderThread) =>
        put({
          id: EventId.make(`event:provider-thread:${providerThread.id}`),
          type: "provider-thread.updated",
          threadId: providerThread.appThreadId!,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: providerThread,
        });
      const putTransfer = (transfer: OrchestrationV2ContextTransfer) =>
        put({
          id: EventId.make(`event:transfer:${transfer.id}`),
          type: "context-transfer.created",
          threadId: transfer.targetThreadId,
          occurredAt: now,
          payload: transfer,
        });
      const putHandoff = (handoff: OrchestrationV2ContextHandoff) =>
        put({
          id: EventId.make(`event:handoff:${handoff.id}`),
          type: "context-handoff.updated",
          threadId: handoff.threadId,
          occurredAt: now,
          payload: handoff,
        });

      const subagentFor = (
        threadId: ThreadId,
        status: OrchestrationV2Subagent["status"],
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(`subagent:${threadId}:${status}`),
        threadId,
        runId: null,
        parentNodeId: NodeId.make(`node:${threadId}`),
        origin: "app_owned",
        createdBy: "agent",
        driver,
        providerInstanceId: instanceId,
        providerThreadId:
          status === "completed"
            ? ProviderThreadId.make(`provider-thread:subagent:${threadId}`)
            : null,
        childThreadId: status === "completed" ? ThreadId.make(`thread:subagent:${threadId}`) : null,
        nativeTaskRef: null,
        prompt: `Task ${status}`,
        title: null,
        model: null,
        status,
        result: null,
        startedAt: now,
        completedAt: status === "completed" ? now : null,
        updatedAt: now,
      });

      const transferFor = (
        id: ContextTransferId,
        type: OrchestrationV2ContextTransfer["type"],
        targetThreadId: ThreadId,
        overrides: Partial<OrchestrationV2ContextTransfer> = {},
      ): OrchestrationV2ContextTransfer => ({
        id,
        type,
        sourceThreadId: ThreadId.make("thread:elsewhere"),
        targetThreadId,
        sourcePoint: { threadId: ThreadId.make("thread:elsewhere") },
        basePoint: null,
        sourceProviderInstanceId: instanceId,
        targetProviderInstanceId: instanceId,
        targetRunId: null,
        status: "consumed",
        resolution: null,
        createdBy: "system",
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
        ...overrides,
      });

      const handoffFor = (
        id: ContextHandoffId,
        threadId: ThreadId,
        targetRunId: RunId,
        toProviderThreadId: ProviderThreadId,
        overrides: Partial<OrchestrationV2ContextHandoff> = {},
      ): OrchestrationV2ContextHandoff => ({
        id,
        threadId,
        targetRunId,
        fromProviderThreadIds: [],
        toProviderThreadId,
        coveredRunOrdinals: { from: 1, to: 1 },
        strategy: "delta_since_target_last_seen",
        status: "ready",
        summaryMessageId: null,
        summaryText: "summary",
        createdByProviderInstanceId: instanceId,
        createdAt: now,
        updatedAt: now,
        ...overrides,
      });

      const subagentStatuses: ReadonlyArray<OrchestrationV2Subagent["status"]> =
        OrchestrationV2Subagent.fields.status.literals;

      const mainId = ThreadId.make("thread:turn-start-reads");
      const mainProviderThreadId = ProviderThreadId.make("provider-thread:turn-start-reads");
      const mainNativeId = "native:turn-start-reads";
      const mainRunId = RunId.make("run:turn-start-reads");
      const mainMessageId = MessageId.make("message:turn-start-reads");
      const failedRunId = RunId.make("run:turn-start-reads:failed");
      const failedMessageId = MessageId.make("message:turn-start-reads:failed");
      const interruptedRunId = RunId.make("run:turn-start-reads:interrupted");
      const interruptedMessageId = MessageId.make("message:turn-start-reads:interrupted");
      const cancelledRunId = RunId.make("run:turn-start-reads:cancelled");
      const cancelledMessageId = MessageId.make("message:turn-start-reads:cancelled");
      const compactRunId = RunId.make("run:turn-start-reads:compact");
      const compactMessageId = MessageId.make("message:turn-start-reads:compact");
      const goalRunId = RunId.make("run:turn-start-reads:goal");
      const goalMessageId = MessageId.make("message:turn-start-reads:goal");
      const completedRunId = RunId.make("run:turn-start-reads:completed");
      const completedMessageId = MessageId.make("message:turn-start-reads:completed");
      const subagentResultTransferId = ContextTransferId.make("transfer:main:subagent-result");
      const pendingForkTransferId = ContextTransferId.make("transfer:main:fork-pending");
      const sideChatHandoffId = ContextHandoffId.make("handoff:main:side-chat");
      const readyHandoffId = ContextHandoffId.make("handoff:main:ready");
      const failedHandoffId = ContextHandoffId.make("handoff:main:failed");
      const interruptedHandoffId = ContextHandoffId.make("handoff:main:interrupted");
      const cancelledHandoffId = ContextHandoffId.make("handoff:main:cancelled");
      const compactHandoffId = ContextHandoffId.make("handoff:main:compact");
      const goalHandoffId = ContextHandoffId.make("handoff:main:goal");
      const pendingHandoffId = ContextHandoffId.make("handoff:main:pending");
      const settledHandoffId = ContextHandoffId.make("handoff:main:settled");
      const deliveredHandoffId = ContextHandoffId.make("handoff:main:delivered-source");
      const subagentResultHandoffId = ContextHandoffId.make("handoff:main:subagent-result");

      yield* putThread(
        threadFor(mainId, {
          activeProviderThreadId: mainProviderThreadId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: mainId,
            sideChat: true,
          },
        }),
      );
      yield* putProviderThread(providerThreadFor(mainProviderThreadId, mainId, mainNativeId));
      yield* putRun(
        runFor(mainId, failedRunId, 1, "failed", mainProviderThreadId, failedMessageId),
      );
      yield* putRun(
        runFor(
          mainId,
          interruptedRunId,
          2,
          "interrupted",
          mainProviderThreadId,
          interruptedMessageId,
        ),
      );
      yield* putRun(
        runFor(mainId, cancelledRunId, 3, "cancelled", mainProviderThreadId, cancelledMessageId),
      );
      yield* putRun(
        runFor(mainId, compactRunId, 4, "completed", mainProviderThreadId, compactMessageId),
      );
      yield* putRun(runFor(mainId, goalRunId, 5, "completed", mainProviderThreadId, goalMessageId));
      yield* putRun(
        runFor(mainId, completedRunId, 6, "completed", mainProviderThreadId, completedMessageId),
      );
      yield* putRun(runFor(mainId, mainRunId, 7, "starting", mainProviderThreadId, mainMessageId));
      yield* putMessage(messageFor(mainId, mainRunId, mainMessageId, "Start the turn"));
      yield* putMessage(messageFor(mainId, failedRunId, failedMessageId, "A failed turn"));
      yield* putMessage(
        messageFor(mainId, interruptedRunId, interruptedMessageId, "An interrupted turn"),
      );
      yield* putMessage(messageFor(mainId, cancelledRunId, cancelledMessageId, "A cancelled turn"));
      yield* putMessage(messageFor(mainId, compactRunId, compactMessageId, "/compact"));
      yield* putMessage(messageFor(mainId, goalRunId, goalMessageId, "/goal finish the work"));
      yield* putMessage(messageFor(mainId, completedRunId, completedMessageId, "A completed turn"));

      for (const status of subagentStatuses) {
        yield* put({
          id: EventId.make(`event:subagent:${status}`),
          type: "subagent.updated",
          threadId: mainId,
          occurredAt: now,
          payload: subagentFor(mainId, status),
        });
      }

      const otherThreadId = ThreadId.make("thread:turn-start-reads:other");
      yield* putThread(threadFor(otherThreadId));
      for (const [id, type] of [
        [ContextTransferId.make("transfer:main:provider-handoff"), "provider_handoff"],
        [ContextTransferId.make("transfer:main:merge-back"), "merge_back"],
        [ContextTransferId.make("transfer:main:subagent-spawn"), "subagent_spawn"],
      ] as const) {
        yield* putTransfer(
          transferFor(
            id,
            type,
            mainId,
            // The provider_handoff row would otherwise pass every other
            // nativeForkTransferFor check, so only its type excludes it.
            type === "provider_handoff"
              ? { status: "pending", resolution: null, targetRunId: mainRunId, consumedAt: null }
              : {},
          ),
        );
      }
      yield* putTransfer(transferFor(subagentResultTransferId, "subagent_result", mainId));
      yield* putTransfer(
        transferFor(ContextTransferId.make("transfer:main:fork-source"), "fork", otherThreadId, {
          sourceThreadId: mainId,
          sourcePoint: { threadId: mainId },
        }),
      );
      yield* putTransfer(
        transferFor(pendingForkTransferId, "fork", mainId, {
          status: "pending",
          targetRunId: mainRunId,
          consumedAt: null,
        }),
      );

      yield* putHandoff(handoffFor(readyHandoffId, mainId, mainRunId, mainProviderThreadId));
      yield* putHandoff(handoffFor(failedHandoffId, mainId, failedRunId, mainProviderThreadId));
      yield* putHandoff(
        handoffFor(interruptedHandoffId, mainId, interruptedRunId, mainProviderThreadId),
      );
      yield* putHandoff(
        handoffFor(cancelledHandoffId, mainId, cancelledRunId, mainProviderThreadId),
      );
      yield* putHandoff(handoffFor(compactHandoffId, mainId, compactRunId, mainProviderThreadId));
      yield* putHandoff(handoffFor(goalHandoffId, mainId, goalRunId, mainProviderThreadId));
      yield* putHandoff(
        handoffFor(sideChatHandoffId, mainId, mainRunId, mainProviderThreadId, {
          strategy: "manual_context",
          transferId: ContextTransferId.make("transfer:main:side-chat"),
        }),
      );
      yield* putHandoff(
        handoffFor(subagentResultHandoffId, mainId, mainRunId, mainProviderThreadId, {
          transferId: subagentResultTransferId,
        }),
      );
      yield* putHandoff(
        handoffFor(deliveredHandoffId, mainId, completedRunId, mainProviderThreadId, {
          delivery: {
            nativeThreadId: "native:elsewhere",
            status: "injected",
            itemIds: [TurnItemId.make("item:other")],
          },
        }),
      );
      yield* putHandoff(
        handoffFor(pendingHandoffId, mainId, completedRunId, mainProviderThreadId, {
          delivery: { nativeThreadId: mainNativeId, status: "pending", itemIds: [] },
        }),
      );
      yield* putHandoff(
        handoffFor(settledHandoffId, mainId, completedRunId, mainProviderThreadId, {
          delivery: {
            nativeThreadId: mainNativeId,
            status: "injected",
            itemIds: [TurnItemId.make("item:delivered")],
            omittedItemIds: [TurnItemId.make("item:omitted")],
          },
        }),
      );

      type ForkCase = {
        readonly name: string;
        readonly threadId: ThreadId;
        readonly runId: RunId;
        readonly providerThreadId: ProviderThreadId;
        readonly nativeId: string;
        readonly expectedInherits: boolean;
        readonly expectedNativeFork: boolean;
        readonly transferId: ContextTransferId | null;
      };

      const forkCases: Array<ForkCase> = [];
      const forkBase = (name: string) => ({
        threadId: ThreadId.make(`thread:fork:${name}`),
        runId: RunId.make(`run:fork:${name}`),
        providerThreadId: ProviderThreadId.make(`provider-thread:fork:${name}`),
        nativeId: `native:fork:${name}`,
      });

      const addForkCase = function* (input: {
        readonly name: string;
        readonly expectedInherits: boolean;
        readonly expectedNativeFork: boolean;
        readonly forkedFromRun: boolean;
        readonly transfer?: {
          readonly status: OrchestrationV2ContextTransfer["status"];
          readonly resolution: OrchestrationV2ContextTransfer["resolution"];
          readonly targetRunId?: RunId | null;
        };
        readonly handoff?: OrchestrationV2ContextHandoff;
        readonly otherRun?: boolean;
      }) {
        const base = forkBase(input.name);
        const thread = threadFor(base.threadId, {
          activeProviderThreadId: base.providerThreadId,
          lineage: {
            parentThreadId: mainId,
            relationshipToParent: "fork",
            rootThreadId: mainId,
          },
          forkedFrom: input.forkedFromRun
            ? { type: "run", threadId: mainId, runId: mainRunId }
            : null,
        });
        yield* putThread(thread);
        yield* putProviderThread(
          providerThreadFor(base.providerThreadId, base.threadId, base.nativeId),
        );
        const messageId = MessageId.make(`message:fork:${input.name}`);
        yield* putRun(
          runFor(base.threadId, base.runId, 1, "starting", base.providerThreadId, messageId),
        );
        yield* putMessage(messageFor(base.threadId, base.runId, messageId, "/compact"));
        const otherRunId = RunId.make(`run:fork:${input.name}:other`);
        if (input.otherRun === true) {
          yield* putRun(
            runFor(
              base.threadId,
              otherRunId,
              2,
              "starting",
              base.providerThreadId,
              MessageId.make(`message:fork:${input.name}:other`),
            ),
          );
        }
        let transferId: ContextTransferId | null = null;
        if (input.transfer !== undefined) {
          transferId = ContextTransferId.make(`transfer:fork:${input.name}`);
          yield* putTransfer(
            transferFor(transferId, "fork", base.threadId, {
              sourceThreadId: mainId,
              sourcePoint: { threadId: mainId },
              status: input.transfer.status,
              resolution: input.transfer.resolution,
              targetRunId:
                input.transfer.targetRunId === undefined ? base.runId : input.transfer.targetRunId,
              consumedAt: input.transfer.status === "pending" ? null : now,
            }),
          );
        }
        if (input.handoff !== undefined) yield* putHandoff(input.handoff);
        forkCases.push({
          name: input.name,
          ...base,
          expectedInherits: input.expectedInherits,
          expectedNativeFork: input.expectedNativeFork,
          transferId,
        });
      };

      const nativeResolution: OrchestrationV2ContextTransfer["resolution"] = {
        strategy: "native_fork",
        providerThreadRef: { driver, nativeId: "native:fork:native", strength: "strong" },
      };
      const portableHistoryHandoffId = ContextHandoffId.make("handoff:fork:portable-history");
      const portableEmptyHandoffId = ContextHandoffId.make("handoff:fork:portable-empty");
      const historyMessage = {
        role: "user" as const,
        text: "Earlier history",
        threadId: mainId,
        runId: mainRunId,
        itemId: TurnItemId.make("item:fork:history"),
        providerThreadId: null,
        status: "completed",
        kind: "user_message",
      };

      yield* addForkCase({
        name: "pending-native",
        expectedInherits: true,
        expectedNativeFork: true,
        forkedFromRun: true,
        transfer: { status: "pending", resolution: null },
      });
      yield* addForkCase({
        name: "resolved-native",
        expectedInherits: true,
        expectedNativeFork: false,
        forkedFromRun: true,
        transfer: { status: "consumed", resolution: nativeResolution },
      });
      yield* addForkCase({
        name: "portable-history",
        expectedInherits: true,
        expectedNativeFork: false,
        forkedFromRun: true,
        transfer: {
          status: "consumed",
          resolution: { strategy: "portable_context", contextHandoffId: portableHistoryHandoffId },
        },
        handoff: handoffFor(
          portableHistoryHandoffId,
          ThreadId.make("thread:fork:portable-history"),
          RunId.make("run:fork:portable-history"),
          ProviderThreadId.make("provider-thread:fork:portable-history"),
          {
            history: {
              messages: [historyMessage],
              coverage: "one message",
              omittedItems: 0,
            },
          },
        ),
      });
      yield* addForkCase({
        name: "portable-empty",
        expectedInherits: false,
        expectedNativeFork: false,
        forkedFromRun: true,
        transfer: {
          status: "consumed",
          resolution: { strategy: "portable_context", contextHandoffId: portableEmptyHandoffId },
        },
        handoff: handoffFor(
          portableEmptyHandoffId,
          ThreadId.make("thread:fork:portable-empty"),
          RunId.make("run:fork:portable-empty"),
          ProviderThreadId.make("provider-thread:fork:portable-empty"),
          {
            history: {
              messages: [],
              coverage: "no message",
              omittedItems: 2,
            },
          },
        ),
      });
      yield* addForkCase({
        name: "not-a-fork",
        expectedInherits: false,
        expectedNativeFork: false,
        forkedFromRun: false,
      });
      yield* addForkCase({
        name: "other-run-fork",
        expectedInherits: true,
        expectedNativeFork: false,
        forkedFromRun: true,
        transfer: {
          status: "pending",
          resolution: null,
          targetRunId: RunId.make("run:fork:other-run-fork:other"),
        },
        otherRun: true,
      });

      const deriveDecisions = (
        context: {
          readonly thread: OrchestrationV2AppThread;
          readonly runs: ReadonlyArray<OrchestrationV2Run>;
          readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
          readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
          readonly contextHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
          readonly contextTransfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
        },
        runId: RunId,
        providerThreadId: ProviderThreadId,
        nativeThreadId: string,
      ) => {
        const run = context.runs.find((candidate) => candidate.id === runId)!;
        const routableSubagents = context.subagents.filter(TurnStartReads.isRoutableSubagent);
        const settledHandoffs = TurnStartReads.settledHandoffsFor({
          handoffs: context.contextHandoffs,
          providerThreadId,
          nativeThreadId,
        });
        return {
          inheritsForkConversation: TurnStartReads.inheritsForkConversation({
            thread: context.thread,
            contextTransfers: context.contextTransfers,
            contextHandoffs: context.contextHandoffs,
          }),
          nativeForkTransferId:
            TurnStartReads.nativeForkTransferFor({
              transfers: context.contextTransfers,
              threadId: context.thread.id,
              runId,
            })?.id ?? null,
          handoffIds: TurnStartReads.handoffsToDeliver({
            handoffs: context.contextHandoffs,
            subagentResultTransferIds: TurnStartReads.subagentResultTransferIdsOf(
              context.contextTransfers,
            ),
            run,
            runs: context.runs,
            messages: context.messages,
            thread: context.thread,
          }).map((handoff) => handoff.id),
          sideChatHandoffId:
            TurnStartReads.sideChatHandoffFor({
              handoffs: context.contextHandoffs,
              run,
              runs: context.runs,
              messages: context.messages,
              thread: context.thread,
            })?.id ?? null,
          deliveredItemIds: [...TurnStartReads.deliveredItemIdsOf(settledHandoffs)].toSorted(),
          coveredItemIds: [...TurnStartReads.coveredItemIdsOf(settledHandoffs)].toSorted(),
          uncertainDelivery: TurnStartReads.uncertainDeliveryFor({
            handoffs: context.contextHandoffs,
            providerThreadId,
            nativeThreadId,
          }),
          relatedThreadIds: TurnStartReads.relatedThreadIdsOf(routableSubagents),
          relatedProviderThreadIds: TurnStartReads.relatedProviderThreadIdsOf(routableSubagents),
        };
      };

      const compareThread = (input: {
        readonly threadId: ThreadId;
        readonly runId: RunId;
        readonly providerThreadId: ProviderThreadId;
        readonly nativeId: string;
      }) =>
        Effect.gen(function* () {
          const narrowed = yield* store.getTurnStartContext(input.threadId, input.runId);
          const full = yield* store.getThreadProjection(input.threadId);
          assert.deepEqual(
            narrowed.subagents,
            full.subagents.filter(TurnStartReads.isRoutableSubagent),
            `${input.threadId} subagents`,
          );
          assert.deepEqual(
            narrowed.contextTransfers,
            full.contextTransfers.filter((transfer) =>
              TurnStartReads.isTurnStartContextTransfer(transfer, input.threadId),
            ),
            `${input.threadId} transfers`,
          );
          assert.deepEqual(
            narrowed.contextHandoffs,
            full.contextHandoffs,
            `${input.threadId} handoffs`,
          );
          assert.deepEqual(
            deriveDecisions(narrowed, input.runId, input.providerThreadId, input.nativeId),
            deriveDecisions(full, input.runId, input.providerThreadId, input.nativeId),
            `${input.threadId} decisions`,
          );
          return {
            narrowed,
            decisions: deriveDecisions(
              narrowed,
              input.runId,
              input.providerThreadId,
              input.nativeId,
            ),
          };
        });

      const main = yield* compareThread({
        threadId: mainId,
        runId: mainRunId,
        providerThreadId: mainProviderThreadId,
        nativeId: mainNativeId,
      });
      assert.isTrue(main.narrowed.hasConversation);
      assert.deepEqual(
        main.narrowed.subagents.map((subagent) => subagent.status),
        ["completed"],
      );
      assert.deepEqual(
        main.narrowed.contextTransfers.map((transfer) => transfer.id).toSorted(),
        [subagentResultTransferId, pendingForkTransferId].toSorted(),
      );
      assert.equal(main.narrowed.contextHandoffs.length, 11);
      assert.equal(main.decisions.nativeForkTransferId, pendingForkTransferId);
      assert.deepEqual(main.decisions.handoffIds, [
        readyHandoffId,
        failedHandoffId,
        interruptedHandoffId,
        cancelledHandoffId,
        compactHandoffId,
        goalHandoffId,
      ]);
      assert.equal(main.decisions.sideChatHandoffId, sideChatHandoffId);
      assert.deepEqual(main.decisions.deliveredItemIds, ["item:delivered"]);
      assert.deepEqual(main.decisions.coveredItemIds, ["item:delivered", "item:omitted"]);
      assert.isTrue(main.decisions.uncertainDelivery);
      assert.deepEqual(main.decisions.relatedThreadIds, [
        ThreadId.make(`thread:subagent:${mainId}`),
      ]);
      assert.deepEqual(main.decisions.relatedProviderThreadIds, [
        ProviderThreadId.make(`provider-thread:subagent:${mainId}`),
      ]);

      for (const forkCase of forkCases) {
        const result = yield* compareThread({
          threadId: forkCase.threadId,
          runId: forkCase.runId,
          providerThreadId: forkCase.providerThreadId,
          nativeId: forkCase.nativeId,
        });
        assert.equal(
          result.decisions.nativeForkTransferId,
          forkCase.expectedNativeFork ? forkCase.transferId : null,
          `${forkCase.name} native fork`,
        );
        assert.equal(
          result.decisions.inheritsForkConversation,
          forkCase.expectedInherits,
          `${forkCase.name} inherits`,
        );
        assert.equal(
          result.narrowed.hasConversation,
          forkCase.expectedInherits,
          `${forkCase.name} hasConversation`,
        );
      }
    }).pipe(Effect.provide(layerDatabase)),
);
