// Rows for the attention list tests, composed with direct SQL the way upstream's own tests write
// projection rows; the thread shell read model is filled by its triggers.
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export const at = (minute: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 0, 1) + minute * 60_000));

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface SeedThread {
  readonly title?: string;
  readonly relationship?: "subagent" | "fork" | null;
  readonly parent?: string | null;
  readonly root?: string;
  readonly sideChat?: boolean;
  readonly side?: boolean;
  readonly workflowStep?: boolean;
  readonly archived?: boolean;
  readonly settled?: boolean;
  readonly deleted?: boolean;
  readonly autoResume?: boolean;
}

export const insertThread = (id: string, thread: SeedThread = {}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = {
      archivedAt: thread.archived === true ? at(0) : null,
      settledOverride: thread.settled === true ? "settled" : null,
      settledAt: thread.settled === true ? at(0) : null,
      lineage: {
        relationshipToParent: thread.relationship ?? null,
        parentThreadId: thread.parent ?? null,
        rootThreadId: thread.root ?? id,
        ...(thread.sideChat === true ? { sideChat: true } : {}),
        ...(thread.workflowStep === true ? { workflowStep: true } : {}),
      },
      ...(thread.side === true ? { side: { kind: "aside" } } : {}),
      ...(thread.autoResume === true ? { limitRecovery: { autoResume: 1 } } : {}),
    };
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
        default_provider, provider_instance_id, runtime_mode, interaction_mode, created_at,
        updated_at, archived_at, deleted_at, payload_json)
      VALUES (${id}, 'project', ${thread.title ?? id}, 'codex', 'codex', 'full-access', 'default',
        ${at(0)}, ${at(0)}, ${thread.archived === true ? at(0) : null},
        ${thread.deleted === true ? at(0) : null}, ${encodeJson(payload)})
    `;
  });

export const insertRun = (
  runId: string,
  threadId: string,
  ordinal: number,
  status: string,
  completedMinute: number | null,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider,
        provider_thread_id, status, requested_at, completed_at, payload_json)
      VALUES (${runId}, ${threadId}, ${ordinal}, 'codex', NULL, ${status}, ${at(0)},
        ${completedMinute === null ? null : at(completedMinute)},
        ${encodeJson({ startedAt: at(0) })})
    `;
  });

export const insertRequest = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly kind: string;
  readonly minute: number;
  readonly status?: "pending" | "resolved";
  readonly question?: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const node = `node:${input.id}`;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id,
        node_id, provider_turn_id, kind, status, created_at, resolved_at, payload_json)
      VALUES (${input.id}, ${input.threadId}, ${node}, NULL, ${input.kind},
        ${input.status ?? "pending"}, ${at(input.minute)}, NULL, '{}')
    `;
    if (input.question !== undefined) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id,
          node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status,
          updated_at, payload_json)
        VALUES (${`item:${input.id}`}, ${input.threadId}, NULL, ${node}, NULL, NULL, NULL, 1,
          'user_input_request', 'waiting', ${at(input.minute)},
          ${encodeJson({ requestId: input.id, questions: [{ question: input.question }] })})
      `;
    }
  });

export const resolveRequest = (id: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      UPDATE orchestration_v2_projection_runtime_requests
      SET status = 'resolved', resolved_at = ${at(999)} WHERE runtime_request_id = ${id}
    `,
  );
