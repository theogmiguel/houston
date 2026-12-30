import {
  MessageId,
  NodeId,
  RunId,
  TurnItemId,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@houston-app/contracts";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

// Houston: the columns, joins and row mapping of the timeline index. `readTimelineIndex` (the
// read of every item of a thread) and the bounded history read share them, so a field one
// reads is read by the other.

type Intent = Extract<OrchestrationV2TurnItem, { type: "user_message" }>["inputIntent"];

export type TimelineIndexItem = Pick<
  OrchestrationV2TurnItem,
  "id" | "threadId" | "runId" | "nodeId" | "parentItemId" | "type" | "status" | "ordinal"
> & {
  readonly inputIntent?: Intent;
  readonly createdBy?: "user" | "agent" | "system";
  readonly messageId?: MessageId;
  readonly runStatus?: string | undefined;
  readonly attemptId?: string | null;
  readonly attemptStatus?: string | null;
  readonly persistentOutput?: boolean;
};

export type TimelineIndexSqlRow = {
  readonly turn_item_id: string;
  readonly run_id: string | null;
  readonly node_id: string | null;
  readonly parent_item_id: string | null;
  readonly type: OrchestrationV2TurnItem["type"];
  readonly status: OrchestrationV2TurnItem["status"];
  readonly ordinal: number;
  readonly input_intent: NonNullable<Intent> | null;
  readonly created_by: "user" | "agent" | "system" | null;
  readonly message_id: string | null;
  readonly attempt_id: string | null;
  readonly attempt_status: string | null;
  readonly persistent_output: number;
};

/**
 * What a page needs of a row, with `item` as the table alias. `includePersistentOutput` adds the
 * attempt and the inline-output flag the deferred work view groups by; only user and assistant
 * message payloads are opened.
 */
export const timelineIndexColumns = (
  sql: SqlClient.SqlClient,
  input: {
    readonly includePersistentOutput: boolean;
    readonly inlineWorkOutput: Statement.Fragment;
  },
) => sql`item.turn_item_id, item.run_id, item.node_id, item.parent_item_id, item.type, item.status, item.ordinal,
  ${input.includePersistentOutput ? sql`attempt.attempt_id` : sql`NULL`} AS attempt_id,
  ${input.includePersistentOutput ? sql`attempt.status` : sql`NULL`} AS attempt_status,
  ${
    input.includePersistentOutput
      ? sql`CASE WHEN ${input.inlineWorkOutput} THEN 1 ELSE 0 END`
      : sql`0`
  } AS persistent_output,
  CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.inputIntent') END AS input_intent,
  CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.createdBy') END AS created_by,
  CASE WHEN item.type IN ('user_message', 'assistant_message') THEN json_extract(item.payload_json, '$.messageId') END AS message_id`;

/** The joins of `timelineIndexColumns`, after `FROM orchestration_v2_projection_turn_items AS item`. */
export const timelineIndexJoins = (sql: SqlClient.SqlClient, includePersistentOutput: boolean) =>
  includePersistentOutput
    ? sql`LEFT JOIN orchestration_v2_projection_nodes AS node ON node.node_id = item.node_id
      LEFT JOIN orchestration_v2_projection_run_attempts AS attempt ON attempt.attempt_id = (
        SELECT attempt_id FROM orchestration_v2_projection_run_attempts
        WHERE run_id = item.run_id AND root_node_id = COALESCE(node.root_node_id, item.node_id)
        ORDER BY attempt_ordinal DESC LIMIT 1
      )`
    : sql``;

export const toTimelineIndexItem = (
  row: TimelineIndexSqlRow,
  threadId: ThreadId,
  runStatuses: ReadonlyMap<string, string>,
): TimelineIndexItem => ({
  id: TurnItemId.make(row.turn_item_id),
  threadId,
  runId: row.run_id === null ? null : RunId.make(row.run_id),
  nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
  parentItemId: row.parent_item_id === null ? null : TurnItemId.make(row.parent_item_id),
  type: row.type,
  status: row.status,
  ordinal: row.ordinal,
  runStatus: row.run_id === null ? undefined : runStatuses.get(row.run_id),
  attemptId: row.attempt_id,
  attemptStatus: row.attempt_status,
  persistentOutput: row.persistent_output === 1,
  ...(row.input_intent === null ? {} : { inputIntent: row.input_intent }),
  ...(row.created_by === null ? {} : { createdBy: row.created_by }),
  ...(row.message_id === null ? {} : { messageId: MessageId.make(row.message_id) }),
});
