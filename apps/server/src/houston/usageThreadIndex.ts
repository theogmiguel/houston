import type { ProjectId, ThreadId, UsageProviderKind } from "@houston-app/contracts";
import type { UsageRecord } from "@houston-app/provider-core/server/usage";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface UsageThread {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}

/** The thread a record belongs to, or undefined when it cannot be told. */
export type UsageThreadLookup = (
  record: UsageRecord,
  filePath: string | undefined,
) => UsageThread | undefined;

const sessionKey = (provider: UsageProviderKind, nativeId: string) =>
  JSON.stringify([provider, nativeId]);

/**
 * Matches records to live and archived threads through every native session id they have had.
 * A native id is the session id in the provider's records, or for Pi the session file's path.
 * An id that two threads have had is left unmatched.
 */
export const readUsageThreadLookup = Effect.fn("houston.usageThreadIndex.read")(function* (
  sql: SqlClient.SqlClient,
  providerOfDriver: ReadonlyMap<string, UsageProviderKind>,
) {
  const rows = yield* sql<{
    readonly provider: string;
    readonly native_id: string;
    readonly thread_id: ThreadId;
    readonly project_id: ProjectId;
  }>`
    SELECT session.provider, session.native_id, thread.thread_id, thread.project_id
    FROM houston_provider_native_sessions AS session
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = session.thread_id
    WHERE thread.deleted_at IS NULL
  `.pipe(NodeSqliteClient.readOnly);

  const threads = new Map<string, UsageThread | null>();
  for (const row of rows) {
    const provider = providerOfDriver.get(row.provider);
    if (provider === undefined) continue;
    const key = sessionKey(provider, row.native_id);
    const known = threads.get(key);
    if (known === undefined) {
      threads.set(key, { threadId: row.thread_id, projectId: row.project_id });
    } else if (known !== null && known.threadId !== row.thread_id) {
      threads.set(key, null);
    }
  }

  const lookup: UsageThreadLookup = ({ provider, sessionId }, filePath) => {
    const bySession = threads.get(sessionKey(provider, sessionId));
    if (bySession !== undefined) return bySession ?? undefined;
    if (filePath === undefined) return undefined;
    return threads.get(sessionKey(provider, filePath)) ?? undefined;
  };
  return lookup;
});
