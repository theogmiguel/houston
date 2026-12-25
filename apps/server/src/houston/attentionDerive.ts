// What waits on the user, derived from rows the server already keeps: the pending runtime requests
// (a partial index holds only those), the thread shell read model for each candidate's filters, and
// the runs. No scan reaches the thousands of resolved requests or the turn items of other threads;
// a question's text is read only for the questions that are pending.
import {
  HOUSTON_ATTENTION_LIMITS,
  type HoustonAttentionItem,
  type HoustonAttentionSubagent,
} from "@houston-app/contracts/houston/attention";
import type { ProviderRequestKind } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export const questionKey = (requestId: string) => `question:${requestId}`;
export const approvalKey = (requestId: string) => `approval:${requestId}`;
// The run is part of the key, so a thread that fails again after a retry is a new item.
export const failureKey = (threadId: string, runId: string) => `failure:${threadId}:${runId}`;

// A thread the user does not see as work of its own: deleted, archived, settled, a side thread (an
// aside or a second opinion) or a workflow's agent step. `alias` is the thread shell row and
// `thread` the projection row.
const listedThread = (alias: string) => `
  ${alias}.deleted = 0 AND ${alias}.archived = 0 AND ${alias}.payload_valid = 1
  AND ${alias}.side_chat IS NOT 1
  AND ${alias}.settled_at IS NULL AND ${alias}.settled_override IS NOT 'settled'`;

const notSideOrStep = (thread: string) => `
  json_type(${thread}.payload_json, '$.side') IS NULL
  AND json_extract(${thread}.payload_json, '$.lineage.workflowStep') IS NOT 1`;

interface RequestRow {
  readonly request_id: string;
  readonly thread_id: string;
  readonly kind: string;
  readonly created_at: string;
  readonly node_id: string;
  readonly thread_title: string;
  readonly relationship_to_parent: string | null;
  readonly root_thread_id: string;
  readonly coordinator_running: number;
  readonly card_payload_json: string | null;
}

interface FailureRow {
  readonly thread_id: string;
  readonly thread_title: string;
  readonly run_id: string;
  readonly since: string;
}

// The runtime request kinds that put a decision in front of the user. A dynamic tool call is
// answered by a tool, and an auth refresh by the provider.
const APPROVAL_KINDS: ReadonlySet<string> = new Set<ProviderRequestKind>([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
]);

const WAITING_KINDS = ["user_input", ...APPROVAL_KINDS];

const firstQuestionText = (payloadJson: string | null): string | null => {
  if (payloadJson === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return null;
  }
  const questions = (parsed as { questions?: ReadonlyArray<{ question?: unknown }> }).questions;
  const text = questions?.[0]?.question;
  if (typeof text !== "string" || text.length === 0) return null;
  const limit = HOUSTON_ATTENTION_LIMITS.questionTextChars;
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
};

const pendingRequests = Effect.fn("attention.pendingRequests")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RequestRow>`
    SELECT request.runtime_request_id AS request_id, request.thread_id, request.kind,
      request.created_at, request.node_id, thread.title AS thread_title,
      shell.relationship_to_parent,
      COALESCE(shell.root_thread_id, shell.thread_id) AS root_thread_id,
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs run
        WHERE run.thread_id = COALESCE(shell.root_thread_id, shell.thread_id)
          AND run.status IN ('preparing', 'starting', 'running')
      ) AS coordinator_running,
      CASE WHEN request.kind = 'user_input' THEN (
        SELECT card.payload_json FROM orchestration_v2_projection_turn_items card
        WHERE card.node_id = request.node_id AND card.type = 'user_input_request'
          AND json_extract(card.payload_json, '$.requestId') = request.runtime_request_id
        LIMIT 1
      ) END AS card_payload_json
    FROM orchestration_v2_projection_runtime_requests request
    JOIN houston_thread_shell shell ON shell.thread_id = request.thread_id
    JOIN orchestration_v2_projection_threads thread ON thread.thread_id = request.thread_id
    LEFT JOIN houston_thread_shell root
      ON root.thread_id = COALESCE(shell.root_thread_id, shell.thread_id)
    WHERE request.status = 'pending'
      AND request.kind IN ${sql.in(WAITING_KINDS)}
      AND ${sql.unsafe(listedThread("shell"))}
      AND ${sql.unsafe(notSideOrStep("thread"))}
      AND (root.thread_id IS NULL OR ${sql.unsafe(listedThread("root"))})
  `;
  return rows.map((row): HoustonAttentionItem => {
    const subagent: HoustonAttentionSubagent | null =
      row.relationship_to_parent === "subagent"
        ? { rootThreadId: row.root_thread_id, coordinatorRunning: row.coordinator_running === 1 }
        : null;
    const base = {
      threadId: row.thread_id,
      threadTitle: row.thread_title,
      since: row.created_at,
      subagent,
    };
    return row.kind === "user_input"
      ? {
          ...base,
          key: questionKey(row.request_id),
          kind: "question",
          requestId: row.request_id,
          text: firstQuestionText(row.card_payload_json),
        }
      : {
          ...base,
          key: approvalKey(row.request_id),
          kind: "approval",
          requestId: row.request_id,
          requestKind: row.kind as ProviderRequestKind,
        };
  });
});

// A failed thread is one whose latest executed run failed; the run lookup repeats the shell
// snapshot's `blocked` run, so the two agree on what "failed" means. A subagent's failure goes to
// its coordinator, and a thread that resumes by itself after a usage limit is held, not failed.
const failedThreads = Effect.fn("attention.failedThreads")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<FailureRow>`
    SELECT shell.thread_id, thread.title AS thread_title, run.run_id,
      COALESCE(run.completed_at, run.requested_at) AS since
    FROM houston_thread_shell shell
    JOIN orchestration_v2_projection_threads thread ON thread.thread_id = shell.thread_id
    JOIN orchestration_v2_projection_runs run ON run.run_id = (
      SELECT candidate.run_id
      FROM orchestration_v2_projection_runs candidate
        INDEXED BY houston_runs_latest_executed_idx
      WHERE candidate.thread_id = shell.thread_id
        AND candidate.status <> 'queued'
        AND NOT (
          candidate.status = 'cancelled'
          AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
        )
      ORDER BY candidate.completed_at IS NULL DESC, candidate.completed_at DESC,
        candidate.ordinal DESC, candidate.run_id DESC
      LIMIT 1
    ) AND run.status = 'failed'
    WHERE ${sql.unsafe(listedThread("shell"))}
      AND shell.relationship_to_parent IS NOT 'subagent'
      AND ${sql.unsafe(notSideOrStep("thread"))}
      AND json_extract(thread.payload_json, '$.limitRecovery.autoResume') IS NOT 1
  `;
  return rows.map((row): HoustonAttentionItem => ({
    key: failureKey(row.thread_id, row.run_id),
    kind: "failure",
    threadId: row.thread_id,
    threadTitle: row.thread_title,
    since: row.since,
    subagent: null,
    runId: row.run_id,
  }));
});

/** Every item that waits on the user, oldest first, before snooze, dismiss and the size cap. */
export const deriveAttention: Effect.Effect<
  ReadonlyArray<HoustonAttentionItem>,
  SqlError.SqlError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  const [requests, failures] = yield* Effect.all([pendingRequests(), failedThreads()]);
  return [...requests, ...failures].toSorted(
    (left, right) =>
      (left.since < right.since ? -1 : left.since > right.since ? 1 : 0) ||
      (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
  );
});
