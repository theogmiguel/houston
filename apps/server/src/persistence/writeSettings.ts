import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** How a connection writes a database file: the server's own, and the files its tests open. */
export const applyWriteSettings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA journal_mode = WAL;`;
  // FULL fsyncs every event commit on the main thread; NORMAL syncs only at WAL checkpoints.
  // App crashes lose nothing; OS crashes or power loss can roll back post-checkpoint commits without corruption.
  yield* sql`PRAGMA synchronous = NORMAL;`;
});
