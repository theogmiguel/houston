// Threads composed by writing rows straight into the projection tables, to test history reads.
import { ThreadId, TurnItemId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { encodeThreadHistoryCursor } from "../orchestration-v2/threadHistoryPaging.ts";

export const AT = "2026-06-01T00:00:00.000Z";
export const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

type Json = Record<string, unknown>;
export interface ItemSpec extends Json {
  readonly type: string;
  readonly status?: string;
  /** Written under the superseded first attempt of its run. */
  readonly firstAttempt?: true;
  /** Belongs to an earlier run (from 1), as a late result of its background work does. */
  readonly ofRun?: number;
}
export interface CheckpointFileSpec {
  readonly path: string;
  readonly kind: string;
  readonly additions: number;
  readonly deletions: number;
}
export interface CheckpointSpec {
  readonly id?: string;
  readonly scopeId?: string;
  readonly ordinalWithinScope?: number;
  readonly runId?: string | null;
  readonly nodeId?: string;
  readonly appRunOrdinal?: number | null;
  readonly files?: ReadonlyArray<CheckpointFileSpec>;
}
export interface RunSpec {
  readonly status?: string;
  readonly superseded?: true;
  readonly checkpoint?: CheckpointSpec | true;
  readonly items: ReadonlyArray<ItemSpec>;
}

export const times = <A>(count: number, make: (index: number) => A): Array<A> =>
  Array.from({ length: count }, (_, index) => make(index));
export const user = (inputIntent = "turn_start", createdBy = "user"): ItemSpec => ({
  type: "user_message",
  createdBy,
  creationSource: "web",
  inputIntent,
  text: "do it",
  attachments: [],
});
export const reply: ItemSpec = { type: "assistant_message", text: "done", streaming: false };
export const command: ItemSpec = {
  type: "command_execution",
  input: "ls",
  output: "ok",
  exitCode: 0,
};
export const reasoning: ItemSpec = { type: "reasoning", text: "because", streaming: false };
export const wake: ItemSpec = {
  type: "notification",
  source: { kind: "delegated_task", taskIds: ["node:task"] },
  outcome: "updated",
  summary: "The watch fired",
};
export const stopRequest: ItemSpec = { type: "run_interrupt_request", message: "stop" };
export const stopResult: ItemSpec = { type: "run_interrupt_result", message: "stopped" };
export const checkpointItem = (
  checkpointId: string,
  scopeId: string,
  files: ReadonlyArray<CheckpointFileSpec> = [],
): ItemSpec => ({
  type: "checkpoint",
  checkpointId,
  scopeId,
  files,
});

export const seedThread = Effect.fn("seedThread")(function* (
  name: string,
  runs: ReadonlyArray<RunSpec>,
  thread: Json = {},
  extraCheckpoints: ReadonlyArray<CheckpointSpec> = [],
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = ThreadId.make(`thread:${name}`);
  const rows = {
    runs: [] as Array<Json>,
    attempts: [] as Array<Json>,
    items: [] as Array<Json>,
    checkpoints: [] as Array<Json>,
  };
  const modelSelection = { instanceId: "claudeAgent", model: "claude-opus-5-5" };
  let ordinal = 0;
  runs.forEach(({ status = "completed", superseded, checkpoint, items }, index) => {
    const runId = `run:${name}:${index + 1}`;
    const done = status === "completed" ? AT : null;
    const rootNodeId = (attempt: number) => `node:${runId}:${attempt}`;
    const attemptIds = superseded === true ? [1, 2] : [1];
    const runCheckpoint =
      checkpoint === undefined
        ? null
        : (() => {
            const spec = checkpoint === true ? {} : checkpoint;
            const id = spec.id ?? `checkpoint:${runId}`;
            const scopeId = spec.scopeId ?? `scope:${name}`;
            const ordinalWithinScope = spec.ordinalWithinScope ?? rows.checkpoints.length + 1;
            const row = {
              id,
              threadId,
              scopeId,
              runId: spec.runId === undefined ? runId : spec.runId,
              nodeId: spec.nodeId ?? rootNodeId(attemptIds.at(-1)!),
              parentCheckpointId: null,
              ordinalWithinScope,
              appRunOrdinal: spec.appRunOrdinal === undefined ? index + 1 : spec.appRunOrdinal,
              ref: `refs/houston/${name}/${ordinalWithinScope}`,
              status: "ready",
              files: spec.files ?? [],
              capturedAt: AT,
            };
            rows.checkpoints.push(row);
            return row;
          })();
    rows.runs.push({
      id: runId,
      threadId,
      ordinal: index + 1,
      providerInstanceId: "claudeAgent",
      modelSelection,
      providerThreadId: null,
      userMessageId: `message:${runId}`,
      rootNodeId: rootNodeId(attemptIds.at(-1)!),
      activeAttemptId: `attempt:${runId}:${attemptIds.at(-1)!}`,
      status,
      requestedAt: AT,
      startedAt: AT,
      completedAt: done,
      checkpointId: runCheckpoint?.id ?? null,
      contextHandoffId: null,
    });
    for (const attempt of attemptIds) {
      rows.attempts.push({
        id: `attempt:${runId}:${attempt}`,
        runId,
        attemptOrdinal: attempt,
        rootNodeId: rootNodeId(attempt),
        providerInstanceId: "claudeAgent",
        providerThreadId: "provider-thread:history",
        providerTurnId: null,
        reason: attempt === 1 ? "initial" : "steering_restart",
        status:
          superseded === true && attempt === 1
            ? "superseded"
            : status === "rolled_back"
              ? "completed"
              : status,
        startedAt: AT,
        completedAt: done,
      });
    }
    for (const { firstAttempt, ofRun, ...item } of items) {
      ordinal += 1;
      const id = `item:${name}:${rows.items.length + 1}`;
      rows.items.push({
        id,
        threadId,
        runId: ofRun === undefined ? runId : `run:${name}:${ofRun}`,
        nodeId:
          ofRun === undefined
            ? rootNodeId(firstAttempt === true ? 1 : attemptIds.at(-1)!)
            : `node:run:${name}:${ofRun}:1`,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        ...(item.type.endsWith("_message") ? { messageId: `message:${id}` } : {}),
        ...item,
      });
    }
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider,
      runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, 'project:history', 'History', 'claudeAgent', 'full-access', 'default', ${AT},
      ${AT}, ${encodeJson({
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: "project:history",
        title: "History",
        providerInstanceId: "claudeAgent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: AT,
        updatedAt: AT,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
        ...thread,
      })})
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider,
      provider_thread_id, status, requested_at, completed_at, payload_json)
    SELECT value ->> 'id', ${threadId}, value ->> 'ordinal', 'claudeAgent', NULL,
      value ->> 'status', ${AT}, value ->> 'completedAt', value
    FROM json_each(${encodeJson(rows.runs)})
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_run_attempts (attempt_id, thread_id, run_id,
      attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
    SELECT value ->> 'id', ${threadId}, value ->> 'runId', value ->> 'attemptOrdinal',
      value ->> 'rootNodeId', 'claudeAgent', 'provider-thread:history', value ->> 'status', value
    FROM json_each(${encodeJson(rows.attempts)})
  `;
  for (const spec of extraCheckpoints) {
    const ordinalWithinScope = spec.ordinalWithinScope ?? rows.checkpoints.length + 1;
    rows.checkpoints.push({
      id: spec.id ?? `checkpoint:${name}:extra:${ordinalWithinScope}`,
      threadId,
      scopeId: spec.scopeId ?? `scope:${name}`,
      runId: spec.runId ?? null,
      nodeId: spec.nodeId ?? `node:${name}:extra:${ordinalWithinScope}`,
      parentCheckpointId: null,
      ordinalWithinScope,
      appRunOrdinal: spec.appRunOrdinal ?? null,
      ref: `refs/houston/${name}/extra/${ordinalWithinScope}`,
      status: "ready",
      files: spec.files ?? [],
      capturedAt: AT,
    });
  }
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id,
      ordinal, type, status, updated_at, payload_json)
    SELECT value ->> 'id', ${threadId}, value ->> 'runId', value ->> 'nodeId',
      value ->> 'ordinal', value ->> 'type', value ->> 'status', ${AT}, value
    FROM json_each(${encodeJson(rows.items)})
  `;
  if (rows.checkpoints.length > 0) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_checkpoints (checkpoint_id, thread_id, scope_id,
        run_id, node_id, parent_checkpoint_id, ordinal_within_scope, app_run_ordinal, status,
        captured_at, payload_json)
      SELECT value ->> 'id', ${threadId}, value ->> 'scopeId', value ->> 'runId',
        value ->> 'nodeId', value ->> 'parentCheckpointId', value ->> 'ordinalWithinScope',
        value ->> 'appRunOrdinal', value ->> 'status', value ->> 'capturedAt', value
      FROM json_each(${encodeJson(rows.checkpoints)})
    `;
  }
  return { threadId, itemIds: rows.items.map((item) => TurnItemId.make(String(item.id))) };
});

export const cursorAt = (threadId: ThreadId, itemId: string, position = 0) =>
  encodeThreadHistoryCursor({
    snapshotSequence: 0,
    sourceThreadId: threadId,
    sourceItemId: itemId,
    position,
  });

export const turn = (tools: number, closing: ItemSpec = reply): RunSpec => ({
  items: [user(), ...times(tools, (i) => (i % 7 === 6 ? reasoning : command)), closing],
});
