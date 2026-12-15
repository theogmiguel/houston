// Threads an agent step started with `readOnly`. The runtime policy asks for them by id: a thread
// listed here runs in the provider's read-only sandbox with no user MCP servers, as a task's
// planner or reviewer does.
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** What every thread id an agent step starts begins with, so a thread's id says where it came from. */
export const WORKFLOW_THREAD_PREFIX = "workflow:";

/** Records the thread as read-only. Written before the thread is launched, so its first turn is. */
export const markReadOnlyThread = (sql: SqlClient.SqlClient, threadId: string, runId: string) =>
  sql`
    INSERT INTO workflow_read_only_threads (thread_id, run_id) VALUES (${threadId}, ${runId})
    ON CONFLICT (thread_id) DO NOTHING
  `.pipe(Effect.asVoid);
