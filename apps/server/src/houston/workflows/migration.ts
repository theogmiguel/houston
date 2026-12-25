import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// What people and clients look at of a workflow run, and how something outside reaches a sleeping
// one. The engine journals each run in tables of its own, which it creates when it first starts.
// A webhook's secret is kept in the secret store, so no table here holds one.
export const createWorkflowTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  /** Adds a column a table made by an earlier build of this branch does not have yet. */
  const ensureColumn = Effect.fn("workflows.ensureColumn")(function* (
    table: string,
    column: string,
    definition: string,
  ) {
    const columns = yield* sql<{ name: string }>`SELECT name FROM pragma_table_info(${table})`;
    if (columns.some((existing) => existing.name === column)) return;
    yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  });
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_runs (
      run_id TEXT PRIMARY KEY,
      workflow TEXT NOT NULL,
      version INTEGER NOT NULL,
      engine_tag TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT,
      result_json TEXT,
      pauses INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT,
      -- What a run was started with, for the cleanup of a cancelled run whose body is gone.
      input_json TEXT,
      -- The run that invoked this one and the wait it sits in, so it hears how this one ended.
      parent_run_id TEXT,
      parent_wait TEXT,
      -- A run its agent gave up on waits for a person: resuming starts the agent's whole job again.
      held INTEGER NOT NULL DEFAULT 0,
      -- When an ended run's engine journal was deleted; the run's own rows stay.
      engine_pruned_at TEXT,
      -- What a workflow tags its run with, as a JSON list, for filtering runs.
      tags_json TEXT NOT NULL DEFAULT '[]',
      -- The one thing a run declares it is about. Kind and key find runs of a subject, the url
      -- finds them by the address a person has; the JSON is what a client needs to show it.
      subject_kind TEXT,
      subject_key TEXT,
      subject_url TEXT,
      subject_json TEXT,
      -- The thread whose MCP credential started the run, which shows it as its child.
      origin_thread_id TEXT
    )
  `;
  yield* ensureColumn("workflow_runs", "origin_thread_id", "TEXT");
  yield* sql`CREATE INDEX IF NOT EXISTS workflow_runs_parent ON workflow_runs (parent_run_id)`;
  // A key names one run of a workflow whatever its version: the row that takes it is that run.
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_key ON workflow_runs (workflow, idempotency_key)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_unpruned ON workflow_runs (ended_at)
    WHERE ended_at IS NOT NULL AND engine_pruned_at IS NULL
  `;
  // The sweep keeps each workflow's latest skipped runs and deletes the rest, newest first.
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_skipped
    ON workflow_runs (workflow, started_at)
    WHERE status = 'skipped' AND parent_run_id IS NULL
  `;
  // A webhook that skips most of what it brings leaves tens of thousands of runs. The runs list,
  // its badge counts and the sweep must not read every one of them on each look.
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_status_started ON workflow_runs (status, started_at)
  `;
  // Must say exactly what the runs list says, or SQLite does not see that it covers the list.
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_listed ON workflow_runs (started_at)
    WHERE NOT (status = 'skipped' AND parent_run_id IS NULL)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_unfinished ON workflow_runs (workflow, version)
    WHERE ended_at IS NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_subject ON workflow_runs (subject_key)
    WHERE subject_key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_subject_url ON workflow_runs (subject_url)
    WHERE subject_url IS NOT NULL
  `;
  // tags_json sits after the large input_json in each row, so filtering a status by tag would
  // read every run's input overflow pages. With tags in the index, only matching runs are read.
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_runs_status_tags
    ON workflow_runs (status, started_at, tags_json)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_steps (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      thread_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      -- The linked environment an agent step's thread is in; null for this one.
      environment_id TEXT,
      -- What a step produced, for a person reading the run. The engine keeps its own copy to replay.
      result_json TEXT,
      -- An agent that returns data also says something at the end; a person reads that first.
      said TEXT,
      -- The agent step's own turn, so cancelling its run stops that turn and not the whole thread.
      turn_id TEXT,
      -- What a wait step waits on (thread, issue, pullRequest, fs, mergeQueue, until, signal).
      wait_kind TEXT,
      PRIMARY KEY (run_id, name)
    )
  `;
  yield* ensureColumn("workflow_steps", "wait_kind", "TEXT");
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_waits (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      workflow TEXT NOT NULL,
      token TEXT NOT NULL,
      key TEXT,
      schema_json TEXT NOT NULL,
      request_json TEXT,
      deadline TEXT,
      opened_at TEXT NOT NULL,
      signalled_at TEXT,
      -- What the engine itself looks at to end this wait, such as a pull request's checks.
      watch_json TEXT,
      -- What a wait was woken with, kept until the run is past it, so a wake lost to a crash is redone.
      woke_json TEXT,
      PRIMARY KEY (run_id, name)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS workflow_waits_key ON workflow_waits (workflow, key)`;
  // A signal that arrived before its wait. `address` is `run:<id>:<wait>` or `key:<workflow>:<key>`.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_mail (
      signal_id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      value_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      -- Who sent it and when, as the server saw it on receiving it.
      sender_json TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS workflow_mail_address ON workflow_mail (address)`;
  // How often a run reached a point it must not pass twice without a person or a rest.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_marks (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (run_id, name)
    )
  `;
  // Ids of signals that woke a wait, so a sender's retry of one is not a second signal. Kept at
  // least as long as any kept copy of the signal, which would otherwise wake a second wait.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_signals (
      signal_id TEXT PRIMARY KEY,
      kept_until TEXT NOT NULL
    )
  `;
  // When each schedule trigger is next due.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_triggers (
      trigger_id TEXT PRIMARY KEY,
      next_at TEXT NOT NULL
    )
  `;
  // What workflows keep between runs: a cursor, a switch, a queue.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_store (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  // What a run touched, once per thing: a later touch updates the row and adds its step.
  // What each agent turn of a run cost, for the run's token budget to hold across a restart.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_agent_usage (
      run_id TEXT NOT NULL,
      step TEXT NOT NULL,
      turn TEXT NOT NULL,
      tokens INTEGER NOT NULL,
      PRIMARY KEY (run_id, step, turn)
    )
  `;
  // Threads an agent step started with `readOnly`: the runtime policy reads this to give them a
  // read-only sandbox and no user MCP servers. A row is written before the thread is launched.
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_read_only_threads (
      thread_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_run_references (
      run_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      address_json TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      state TEXT,
      steps_json TEXT NOT NULL,
      origin TEXT NOT NULL,
      noted_at TEXT NOT NULL,
      PRIMARY KEY (run_id, kind, key)
    )
  `;
  // Runs are found by the issues and pull requests they touched, by key or by web address.
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_run_references_key ON workflow_run_references (key)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_run_references_url ON workflow_run_references (url)
    WHERE url IS NOT NULL
  `;
  // A place a run holds or waits for in a named pool, in the order runs asked. `state` is
  // `queued`, `held`, `away` (held when its run paused) or `returning` (that run was resumed).
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_pool_places (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      pool TEXT NOT NULL,
      size INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      state TEXT NOT NULL,
      UNIQUE (run_id, name)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_pool_places_pool ON workflow_pool_places (pool, state, seq)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_opened_run_receipts (
      workflow TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      PRIMARY KEY (workflow, idempotency_key)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS workflow_run_result_previews (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
      preview_json TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  // A file whose approval a person took away, kept apart from a file never approved so a client
  // can say which it is. Approving the file again removes the row.
  yield* sql`
    CREATE TABLE IF NOT EXISTS houston_workflow_revoked (
      file_name TEXT PRIMARY KEY,
      revoked_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  // A file a person switched off: its approval stays, and nothing of it loads or starts.
  yield* sql`
    CREATE TABLE IF NOT EXISTS houston_workflow_disabled (
      file_name TEXT PRIMARY KEY
    ) WITHOUT ROWID
  `;
  // The exact content a person approved for each workflow file: the file and the helper files it
  // imports, as JSON `[[path, source], …]`. A file runs only from its approved bundle, so a file
  // that changed or arrived since runs nothing until it is approved.
  yield* sql`
    CREATE TABLE IF NOT EXISTS houston_workflow_approvals (
      file_name TEXT PRIMARY KEY,
      bundle_hash TEXT NOT NULL,
      bundle_json TEXT NOT NULL,
      bundle_mac TEXT NOT NULL,
      approved_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});
