// The Houston migration track beside upstream's, through persistence/Sqlite.ts.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Migrator from "effect/sql/Migrator";

import { migrationManifest, runMigrations } from "../persistence/Migrations.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { HOUSTON_BUILD_MIGRATION_IDS, runHoustonMigrations } from "./migrations.ts";

const UPSTREAM_HEAD = Math.max(...migrationManifest.map(([id]) => id));
const HOUSTON_TRACK: Array<readonly [number, string]> = [
  [1, "ReviewFilesViewed"],
  [2, "TasksBacklog"],
  [3, "TaskSources"],
  [4, "TaskRunsCursor"],
  [5, "MergeQueue"],
  [6, "TaskSourceMarkerKey"],
  [7, "HarnessReview"],
  [8, "SlackIntake"],
  [9, "NightShift"],
  [10, "DropNightShiftAndHarnessReview"],
  [11, "SecretStoreImport"],
  [12, "ProjectionReadIndexes"],
  [13, "ShellReadModels"],
  [16, "TimelineReadIndex"],
  [17, "TurnStartReadModels"],
  [18, "Grids"],
  [19, "LayoutWorkspaces"],
  [20, "RemoveGrids"],
  [21, "LayoutThreadMembership"],
  [22, "IssueTrackerBindings"],
  [23, "TaskIssues"],
  [24, "TaskIssueStateSetting"],
  [25, "GitHubIssuesAsTaskIssues"],
  [26, "IssueTrackerBindingProperties"],
  [27, "NotionPagesAsTaskIssues"],
  [28, "PendingDeviceApprovals"],
  [29, "PurgeDeletedThreadHistories"],
  [30, "InferenceRequests"],
  [31, "InferenceImageVerdicts"],
  [32, "ProviderNativeSessions"],
  [33, "ProjectRepositories"],
  [34, "TaskFolders"],
  [35, "LimitWindows"],
  [36, "CommandReadIndexes"],
  [37, "MessageOrdinalIndex"],
  [38, "LayoutThreadRailPosition"],
  [39, "Workflows"],
  [40, "LayoutWorkspaceDeletedAt"],
  [41, "ScheduledTaskDelivery"],
  [42, "AttentionState"],
  [43, "RedundantProjectionIndexes"],
];
const TASK_TABLES = [
  "houston_task_acceptance",
  "houston_task_blocks",
  "houston_task_comments",
  "houston_task_counter",
  "houston_task_domain",
  "houston_task_folders",
  "houston_task_history",
  "houston_task_import",
  "houston_task_initiatives",
  "houston_task_issues",
  "houston_task_planning",
  "houston_task_runs",
  "houston_task_runs_cursor",
  "houston_task_settings",
  "houston_tasks",
];

const upstreamHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
});

const houstonHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM houston_sql_migrations ORDER BY migration_id
  `).map((row) => [row.migration_id, row.name] as const);
});

const primaryKey = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string; readonly pk: number }>`
    SELECT name, pk FROM pragma_table_info('houston_review_files_viewed')
  `;
  return columns
    .filter((column) => column.pk > 0)
    .toSorted((left, right) => left.pk - right.pk)
    .map((column) => column.name);
});

const withDatabaseFile = <A, E, R>(body: (file: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "houston-migrations-" });
    return yield* body(path.join(dir, "state.sqlite"));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const openThroughSqlite = (file: string) =>
  Layer.fresh(SqlitePersistence.layerFromPath(file)).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

// Merged ids, frozen: a database records ids, so renumbering one reruns or skips its migration.
const MERGED_HOUSTON_MIGRATION_IDS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
  30, 31, 32, 33, 34, 35,
];

describe("Houston migration ids", () => {
  it("keep every merged id and add new ones above the highest", () => {
    assert.deepStrictEqual(
      HOUSTON_BUILD_MIGRATION_IDS.slice(0, MERGED_HOUSTON_MIGRATION_IDS.length),
      MERGED_HOUSTON_MIGRATION_IDS,
    );
    HOUSTON_BUILD_MIGRATION_IDS.forEach((id, index) => {
      if (index > 0)
        assert.isAbove(id, HOUSTON_BUILD_MIGRATION_IDS[index - 1]!, `id ${id} at ${index}`);
    });
  });
});

describe("the Houston track runs beside upstream's", () => {
  it.effect("a fresh database records the Houston migrations and upstream stays at its head", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const first = yield* Effect.gen(function* () {
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.deepEqual(yield* primaryKey, ["worktree_root", "ref_name", "path"]);
          const upstream = yield* upstreamHistory;
          assert.equal(Math.max(...upstream.map((row) => row.migration_id)), UPSTREAM_HEAD);
          return upstream;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        // A reopen applies nothing on either track.
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* runHoustonMigrations(), []);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.deepEqual(yield* upstreamHistory, first);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );

  it.effect("the in-memory layer runs the Houston track too", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      assert.deepEqual(yield* primaryKey, ["worktree_root", "ref_name", "path"]);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("upstream's migrator still applies its next id after the Houston track", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
        }).pipe(Effect.provide(openThroughSqlite(file)));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          // Upstream's own migrator again, then as a later build with one more migration.
          assert.deepEqual(yield* runMigrations(), []);
          const nextId = UPSTREAM_HEAD + 1;
          const applied = yield* Migrator.make({})({
            loader: Migrator.fromRecord({
              [`${nextId}_FutureUpstreamMigration`]: sql`CREATE TABLE future_upstream (id INTEGER)`,
            }),
          });
          assert.deepEqual(applied, [[nextId, "FutureUpstreamMigration"]]);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));
      }),
    ),
  );
});

describe("the Houston track applies every id it has not recorded", () => {
  const slackTables = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'houston_slack_%'
    `).map((row) => row.name);
  });

  it.effect("a database at upstream's head applies every Houston id in id order", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        yield* runMigrations();
        assert.deepEqual(yield* runHoustonMigrations(), HOUSTON_TRACK);
        assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file }))),
    ),
  );

  it.effect("applies on a populated database without touching the rows already stored", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        // Composed fixture: a migrated database with a mark stored and the id-33 migration removed
        // is the state of one that ran before this migration existed.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO houston_review_files_viewed
              (worktree_root, ref_name, path, head_sha, blob, viewed_at)
            VALUES ('/work', 'main', 'src/a.ts', NULL, 'blob', '2026-01-01T00:00:00.000Z')
          `;
          yield* sql`DROP TABLE houston_project_repositories`;
          yield* sql`DROP TABLE houston_project_repository_ignores`;
          yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 33`;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* runHoustonMigrations(), [[33, "ProjectRepositories"]]);
          const marks = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM houston_review_files_viewed
          `;
          assert.equal(marks[0]!.count, 1);
          const tables = yield* sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master WHERE type = 'table'
              AND name IN ('houston_project_repositories', 'houston_project_repository_ignores')
            ORDER BY name
          `;
          assert.deepEqual(
            tables.map((table) => table.name),
            ["houston_project_repositories", "houston_project_repository_ignores"],
          );
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));
      }),
    ),
  );

  it.effect("a database that recorded 1..7 and 9..11 gets 8 applied, then nothing", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        // Composed fixture: a migrated database without id 8's tables and row is the state of one
        // that ran a build with 9 but not 8.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          for (const table of yield* slackTables) yield* sql`DROP TABLE ${sql(table)}`;
          yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 8`;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        yield* Effect.gen(function* () {
          assert.deepEqual(yield* slackTables, []);
          assert.deepEqual(yield* runHoustonMigrations(), [[8, "SlackIntake"]]);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.isAbove((yield* slackTables).length, 0);
          assert.deepEqual(yield* runHoustonMigrations(), []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));
      }),
    ),
  );
});

describe("the task folder migration runs on the Houston track", () => {
  it.effect("stores task folders keyed by folder path, with their repositories", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const columns = yield* sql<{ readonly name: string; readonly pk: number }>`
          SELECT name, pk FROM pragma_table_info('houston_task_folders')
        `;
        assert.deepEqual(
          columns
            .filter((column) => column.pk > 0)
            .toSorted((left, right) => left.pk - right.pk)
            .map((column) => column.name),
          ["folder_path"],
        );
        assert.deepEqual(
          columns
            .map((column) => column.name)
            .filter((name) =>
              [
                "real_path",
                "project_id",
                "project_root",
                "repositories_json",
                "created_at",
              ].includes(name),
            ),
          ["real_path", "project_id", "project_root", "repositories_json", "created_at"],
        );
      }).pipe(Effect.provide(openThroughSqlite(file))),
    ),
  );
});

describe("the tasks migration runs on the Houston track", () => {
  const taskTables = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND (name = 'houston_tasks' OR name LIKE 'houston_task_%')
        AND name NOT LIKE 'houston_task_source_%'
      ORDER BY name
    `).map((row) => row.name);
  });

  it.effect("every houston_task table exists, numbers are unique and the counter is one row", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const upstream = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.deepEqual(yield* taskTables, TASK_TABLES);
          assert.deepEqual(yield* sql`SELECT id, next_number FROM houston_task_counter`, [
            { id: 1, next_number: 1 },
          ]);
          // The counter holds exactly one row.
          const second = yield* Effect.exit(
            sql`INSERT INTO houston_task_counter (id, next_number) VALUES (2, 1)`,
          );
          assert.isTrue(second._tag === "Failure");
          yield* sql`
            INSERT INTO houston_tasks (number, title, status, created_by, created_at, updated_at)
            VALUES (1, 'a', 'backlog', 'user', 'now', 'now')
          `;
          const duplicate = yield* Effect.exit(sql`
            INSERT INTO houston_tasks (number, title, status, created_by, created_at, updated_at)
            VALUES (1, 'b', 'backlog', 'user', 'now', 'now')
          `);
          assert.isTrue(duplicate._tag === "Failure");
          assert.isFalse(
            (yield* upstreamHistory).some(
              (row) =>
                row.name.toLowerCase().includes("task") &&
                row.name.toLowerCase().includes("backlog"),
            ),
          );
          return yield* upstreamHistory;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        // A reopen applies nothing and keeps upstream's history as it was.
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* runHoustonMigrations(), []);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.deepEqual(yield* upstreamHistory, upstream);
          assert.strictEqual(Math.max(...upstream.map((row) => row.migration_id)), UPSTREAM_HEAD);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );
});

describe("the slack intake migration runs on the Houston track", () => {
  const SLACK_TABLES = [
    "houston_slack_adjustments",
    "houston_slack_channels",
    "houston_slack_import",
    "houston_slack_outbox",
    "houston_slack_questions",
    "houston_slack_requests",
    "houston_slack_results",
    "houston_slack_settings",
  ];

  it.effect("the slack intake migration runs on the Houston track", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const upstream = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const history = yield* houstonHistory;
          const slack = history.findIndex(([, name]) => name === "SlackIntake");
          assert.deepEqual(history[slack], [8, "SlackIntake"]);
          const names = history.map(([, name]) => name);
          assert.isBelow(names.indexOf("TaskSources"), names.indexOf("SlackIntake"));
          assert.isTrue(history.slice(0, slack).every(([id]) => id < 8));
          const tables = (yield* sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master
            WHERE type = 'table' AND name LIKE 'houston_slack_%' ORDER BY name
          `).map((row) => row.name);
          assert.deepEqual(tables, SLACK_TABLES);
          const request = (ts: string) => sql`
            INSERT INTO houston_slack_requests (channel_id, ts, author, project_id, state, created_at)
            VALUES ('C1', ${ts}, 'U2', 'p', 'pending', 'now')
          `;
          yield* request("1.000100");
          yield* request("1.000200");
          assert.isTrue((yield* Effect.exit(request("1.000100")))._tag === "Failure");
          const outbox = (key: string) => sql`
            INSERT INTO houston_slack_outbox (request_id, dedupe_key, target, text, created_at)
            VALUES (1, ${key}, 'thread', 'x', 'now')
          `;
          yield* outbox("a");
          assert.isTrue((yield* Effect.exit(outbox("a")))._tag === "Failure");
          const settings = (id: number) => sql`
            INSERT INTO houston_slack_settings (id, enabled, language, updated_at)
            VALUES (${id}, 0, 'en', 'now')
          `;
          yield* settings(1);
          assert.isTrue((yield* Effect.exit(settings(2)))._tag === "Failure");
          for (const table of SLACK_TABLES) {
            const columns = yield* sql<{ readonly name: string }>`
              SELECT name FROM pragma_table_info(${table})
            `;
            assert.isNotEmpty(columns, table);
            for (const column of columns) {
              assert.notMatch(column.name, /token|secret/i, `${table}.${column.name}`);
            }
          }
          // Task sources' provider check is unchanged: Slack has no row there.
          const refused = yield* Effect.exit(sql`
            INSERT INTO houston_task_source_settings (
              project_id, provider, enabled, settings_json, updated_at
            ) VALUES ('p', 'slack', 0, '{}', 'now')
          `);
          assert.isTrue(refused._tag === "Failure");
          assert.isFalse(
            (yield* upstreamHistory).some((row) => row.name.toLowerCase().includes("slack")),
          );
          return yield* upstreamHistory;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        // A reopen applies nothing on either track.
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* runHoustonMigrations(), []);
          assert.deepEqual(yield* upstreamHistory, upstream);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );
});

describe("the merge queue migration runs on the Houston track", () => {
  const QUEUE_TABLES = [
    "houston_merge_queue_entries",
    "houston_merge_queue_global",
    "houston_merge_queue_log",
    "houston_merge_queue_settings",
  ];

  it.effect("the merge queue migration runs on the Houston track", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const upstream = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const history = yield* houstonHistory;
          assert.deepEqual(
            history.find(([id]) => id === 5),
            [5, "MergeQueue"],
          );
          assert.deepEqual(
            history.map(([id]) => id),
            HOUSTON_TRACK.map(([id]) => id),
          );
          const tables = (yield* sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master
            WHERE type = 'table' AND name LIKE 'houston_merge_queue_%' ORDER BY name
          `).map((row) => row.name);
          assert.deepEqual(tables, QUEUE_TABLES);
          const entry = (number: number) => sql`
            INSERT INTO houston_merge_queue_entries (
              project_id, number, repository, url, head_ref, head_sha, position, enqueued_at
            ) VALUES ('p', ${number}, 'o/r', 'u', 'houston/x', 'abc', 1, 'now')
          `;
          yield* entry(7);
          assert.isTrue((yield* Effect.exit(entry(7)))._tag === "Failure");
          yield* sql`
            INSERT INTO houston_merge_queue_entries (
              project_id, number, repository, url, head_ref, head_sha, position, enqueued_at
            ) VALUES ('q', 7, 'o/r', 'u', 'houston/x', 'abc', 1, 'now')
          `;
          const log = (kind: string) => sql`
            INSERT INTO houston_merge_queue_log (project_id, kind, number, repository, url, at)
            VALUES ('p', ${kind}, 7, 'o/r', 'u', 'now')
          `;
          for (const kind of ["push", "merge", "park", "restack", "retarget", "hand_off"]) {
            yield* log(kind);
          }
          for (const kind of ["delete", "Push", "verify"]) {
            assert.isTrue((yield* Effect.exit(log(kind)))._tag === "Failure", kind);
          }
          yield* sql`INSERT INTO houston_merge_queue_global (id, paused) VALUES (1, 0)`;
          assert.isTrue(
            (yield* Effect.exit(
              sql`INSERT INTO houston_merge_queue_global (id, paused) VALUES (2, 0)`,
            ))._tag === "Failure",
          );
          const settings = yield* sql<Record<string, unknown>>`
            INSERT INTO houston_merge_queue_settings (project_id) VALUES ('p') RETURNING *
          `;
          assert.deepEqual(settings[0], {
            project_id: "p",
            merge_when_verified: 0,
            verification_command: "",
            time_limit_minutes: 30,
            paused: 0,
            acknowledged_at: null,
            hand_off_json: null,
            revision: 0,
          });
          const index = yield* sql<{ readonly name: string }>`
            SELECT name FROM pragma_index_list('houston_merge_queue_log')
          `;
          assert.isNotEmpty(index);
          assert.isFalse(
            (yield* upstreamHistory).some((row) => row.name.toLowerCase().includes("mergequeue")),
          );
          return yield* upstreamHistory;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        // A reopen applies nothing on either track.
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* runHoustonMigrations(), []);
          assert.deepEqual(yield* upstreamHistory, upstream);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );
});

describe("an upstream database gains the Houston track", () => {
  it.effect("migrated by upstream through its head, then opened through Sqlite.ts", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const before = yield* Effect.gen(function* () {
          yield* runMigrations();
          const sql = yield* SqlClient.SqlClient;
          const tables = yield* sql`
            SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'houston_%'
          `;
          assert.deepEqual(tables, []);
          return yield* upstreamHistory;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));
        assert.equal(Math.max(...before.map((row) => row.migration_id)), UPSTREAM_HEAD);

        yield* Effect.gen(function* () {
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.deepEqual(yield* primaryKey, ["worktree_root", "ref_name", "path"]);
          assert.deepEqual(yield* upstreamHistory, before);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );
});

describe("the projection read indexes cover rows written before them", () => {
  it.effect("threads and provider threads already stored are indexed by their payload keys", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        const thread = (id: string, payload: object, archivedAt: string | null = null) => sql`
          INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
            default_provider, provider_instance_id, runtime_mode, interaction_mode, created_at,
            updated_at, archived_at, deleted_at, payload_json)
          VALUES (${id}, 'project', ${id}, 'codex', 'codex', 'full-access', 'default', '2026-01-01',
            ${`2026-01-0${id.length}`}, ${archivedAt}, NULL,
            ${JSON.stringify({ ...payload, archivedAt })})
        `;
        yield* thread("worktree", {
          worktreePath: "/work/tree",
          lineage: { relationshipToParent: "subagent" },
          pullRequests: [{ number: 1 }],
          limitRecovery: { autoResume: true },
        });
        yield* thread("plain", { worktreePath: null, pullRequests: [] });
        yield* thread("archived", { worktreePath: "/work/old" }, "2026-01-02");
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_threads (provider_thread_id, thread_id,
            provider, status, updated_at, payload_json)
          VALUES ('provider:pending', 'plain', 'codex', 'idle', '2026-01-01',
            ${JSON.stringify({ pendingBackgroundTasks: [{ id: "task" }] })}),
            ('provider:idle', 'plain', 'codex', 'idle', '2026-01-01', '{}')
        `;
        yield* runHoustonMigrations();
        const indexed = (index: string, where: string) =>
          sql
            .unsafe<{ readonly id: string }>(
              index === "houston_provider_threads_pending_idx"
                ? `SELECT provider_thread_id AS id FROM orchestration_v2_projection_provider_threads
                    INDEXED BY ${index} WHERE ${where} ORDER BY id`
                : `SELECT thread_id AS id FROM orchestration_v2_projection_threads
                    INDEXED BY ${index} WHERE ${where} ORDER BY id`,
            )
            .pipe(Effect.map((rows) => rows.map((row) => row.id)));
        const valid = (condition: string) =>
          `CASE WHEN json_valid(payload_json) THEN ${condition} ELSE 0 END`;
        assert.deepEqual(
          yield* indexed(
            "houston_threads_worktree_idx",
            `deleted_at IS NULL AND ${valid("json_extract(payload_json, '$.worktreePath') IS NOT NULL")}`,
          ),
          ["archived", "worktree"],
        );
        assert.deepEqual(
          yield* indexed(
            "houston_threads_subagent_idx",
            `deleted_at IS NULL AND ${valid("json_extract(payload_json, '$.archivedAt') IS NULL AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'")}`,
          ),
          ["worktree"],
        );
        assert.deepEqual(
          yield* indexed(
            "houston_threads_pull_requests_idx",
            `deleted_at IS NULL AND ${valid("json_extract(payload_json, '$.archivedAt') IS NULL AND json_array_length(payload_json, '$.pullRequests') > 0")}`,
          ),
          ["worktree"],
        );
        assert.deepEqual(
          yield* indexed(
            "houston_threads_limit_auto_resume_idx",
            `deleted_at IS NULL AND ${valid("json_extract(payload_json, '$.limitRecovery.autoResume') = 1")}`,
          ),
          ["worktree"],
        );
        assert.deepEqual(
          yield* indexed(
            "houston_provider_threads_pending_idx",
            `status = 'active' OR ${valid("json_array_length(payload_json, '$.pendingBackgroundTasks') > 0")}`,
          ),
          ["provider:pending"],
        );
        // A malformed payload stays writable and leaves every index.
        yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = 'not json'
          WHERE thread_id = 'worktree'`;
        assert.deepEqual(
          yield* indexed(
            "houston_threads_worktree_idx",
            `deleted_at IS NULL AND ${valid("json_extract(payload_json, '$.worktreePath') IS NOT NULL")}`,
          ),
          ["archived"],
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file }))),
    ),
  );
});

describe("the command read indexes cover rows written before them", () => {
  const INDEXES = ["houston_nodes_kept_idx", "houston_turn_items_conversation_idx"];
  const indexNames = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_schema
      WHERE type = 'index' AND name IN ('houston_turn_items_conversation_idx', 'houston_nodes_kept_idx')
      ORDER BY name
    `).map((row) => row.name);
  });

  it.effect("a database at 35 applies 36, and an open recreates a dropped index", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        // Composed fixture: the schema and rows a build before migration 36 leaves behind.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* indexNames, INDEXES);
          yield* sql`DROP INDEX houston_turn_items_conversation_idx`;
          yield* sql`DROP INDEX houston_nodes_kept_idx`;
          yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 36`;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* runHoustonMigrations(), [[36, "CommandReadIndexes"]]);
          assert.deepEqual(yield* indexNames, INDEXES);
          // Neither index reads a payload, so a malformed one stays writable.
          yield* sql`INSERT INTO orchestration_v2_projection_nodes
            (node_id, thread_id, root_node_id, kind, status, payload_json)
            VALUES ('node:malformed', 'thread:malformed', 'node:malformed', 'tool_call',
              'completed', 'not json')`;
          yield* sql`INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
            VALUES ('item:malformed', 'thread:malformed', 1, 'user_message', 'completed', 'now',
              'not json')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));

        // An open recreates a dropped index even when the migration is already recorded.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`DROP INDEX houston_nodes_kept_idx`;
        }).pipe(Effect.provide(openThroughSqlite(file)));
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* indexNames, INDEXES);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );
});

describe("the message ordinal index covers rows written before it", () => {
  const INDEX = "houston_turn_items_message_ordinal_idx";
  const indexNames = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_schema WHERE type = 'index' AND name = ${INDEX}
    `).map((row) => row.name);
  });

  it.effect("a database without 37 applies it, and an open recreates a dropped index", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        // Composed fixture: the schema and rows a build before migration 37 leaves behind.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* indexNames, [INDEX]);
          yield* sql`DROP INDEX houston_turn_items_message_ordinal_idx`;
          yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 37`;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* runHoustonMigrations(), [[37, "MessageOrdinalIndex"]]);
          assert.deepEqual(yield* indexNames, [INDEX]);
          // The index's JSON guard keeps a malformed payload writable.
          yield* sql`INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
            VALUES ('item:malformed', 'thread:malformed', 1, 'user_message', 'completed', 'now',
              'not json')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));

        // An open recreates a dropped index even when the migration is already recorded.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`DROP INDEX houston_turn_items_message_ordinal_idx`;
        }).pipe(Effect.provide(openThroughSqlite(file)));
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* indexNames, [INDEX]);
        }).pipe(Effect.provide(openThroughSqlite(file)));
      }),
    ),
  );
});

describe("the removal migration drops the night shift and harness review tables", () => {
  const removedTables = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table'
        AND (name LIKE 'houston_night_%' OR name LIKE 'houston_harness_%' OR name = 'houston_defects')
      ORDER BY name
    `).map((row) => row.name);
  });
  const featureTables = [
    "houston_defects",
    "houston_harness_decisions",
    "houston_harness_finding_tasks",
    "houston_harness_findings",
    "houston_harness_import",
    "houston_harness_reviews",
    "houston_harness_settings",
    "houston_harness_verifications",
    "houston_night_crew",
    "houston_night_entries",
    "houston_night_import",
    "houston_night_pushes",
    "houston_night_runs",
    "houston_night_shift_settings",
  ];

  it.effect("a database that recorded 1..9 loses the tables and their rows", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        // Composed fixture: the schema and rows a build with ids 1..9 leaves behind.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          for (const table of featureTables) {
            yield* sql`CREATE TABLE ${sql(table)} (id INTEGER PRIMARY KEY)`;
            yield* sql`INSERT INTO ${sql(table)} (id) VALUES (1)`;
          }
          yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 10`;
        }).pipe(Effect.provide(openThroughSqlite(file)));

        yield* Effect.gen(function* () {
          assert.deepEqual(yield* runHoustonMigrations(), [[10, "DropNightShiftAndHarnessReview"]]);
          assert.deepEqual(yield* removedTables, []);
          assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
          assert.deepEqual(yield* runHoustonMigrations(), []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file })));
      }),
    ),
  );
});

/**
 * Gives a migrated database the houston_grids table a build before migration 20 left in it:
 * un-recording migration 18 makes the track run it again, and it creates the table when absent.
 */
const restoreGrids = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 18`;
  assert.deepEqual(yield* runHoustonMigrations(), [[18, "Grids"]]);
});

describe("the grids migration runs on the Houston track", () => {
  it.effect("houston_grids holds one row per grid id and indexes its project", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      yield* restoreGrids;
      assert.deepEqual(
        (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_table_info('houston_grids') ORDER BY cid
        `).map((column) => column.name),
        ["id", "project_id", "record_json", "revision", "created_at", "updated_at"],
      );
      assert.deepEqual(
        (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_index_list('houston_grids') WHERE origin = 'c'
        `).map((index) => index.name),
        ["idx_houston_grids_project"],
      );
      yield* sql`
        INSERT INTO houston_grids (id, project_id, record_json, revision, created_at, updated_at)
        VALUES ('g1', 'p1', '{}', 1, 'now', 'now')
      `;
      const duplicate = yield* Effect.exit(sql`
        INSERT INTO houston_grids (id, project_id, record_json, revision, created_at, updated_at)
        VALUES ('g1', 'p1', '{}', 1, 'now', 'now')
      `);
      assert.isTrue(duplicate._tag === "Failure");
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the layout workspaces migration copies the grids", () => {
  const leaf = (threadId: string) => ({ kind: "thread", threadId, id: `leaf-${threadId}` });
  const split = (dir: "row" | "col", children: unknown[], weights?: number[]) => ({
    kind: "split",
    dir,
    children,
    weights: weights ?? children.map(() => 1),
  });
  const grid = (
    id: string,
    createdAt: string,
    tree: unknown,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    environmentId: "env",
    projectId: "p1",
    workspaceKey: "env:p1",
    name: `Grid ${id}`,
    tree,
    pinnedAt: null,
    hidden: false,
    createdAt,
    revision: 4,
    updatedAt: createdAt,
    ...extra,
  });
  const insertGrid = (record: { id: string; createdAt: string }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* restoreGrids;
      yield* sql`
        INSERT INTO houston_grids (id, project_id, record_json, revision, created_at, updated_at)
        VALUES (${record.id}, 'p1', ${JSON.stringify(record)}, 4, ${record.createdAt}, ${record.createdAt})
      `;
    });
  const stored = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly position: number; readonly record_json: string }>`
      SELECT position, record_json FROM houston_layout_workspaces ORDER BY position, id
    `).map((row) => ({ position: row.position, record: JSON.parse(row.record_json) }));
  });
  /** Runs migration 19 again as a database that had not recorded it would. */
  const rerun = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 19`;
    return yield* runHoustonMigrations();
  });
  const emptyTable = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM houston_layout_workspaces`;
  });
  const collectingLogs = (messages: string[]) =>
    Logger.layer(
      [
        Logger.make(({ message }) => {
          messages.push(Array.isArray(message) ? message.join(" ") : String(message));
        }),
      ],
      { mergeWithExisting: false },
    );
  const threadsOf = (record: {
    columns: Array<{
      panes: Array<{ tabs: Array<{ content: { target: { threadRef: { threadId: string } } } }> }>;
    }>;
  }) =>
    record.columns.map((column) =>
      column.panes.map((pane) => pane.tabs.map((tab) => tab.content.target.threadRef.threadId)),
    );

  it.effect("creates houston_layout_workspaces with a position index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      assert.deepEqual(
        (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_table_info('houston_layout_workspaces') ORDER BY cid
        `).map((column) => column.name),
        ["id", "position", "record_json", "revision", "created_at", "updated_at", "deleted_at"],
      );
      assert.deepEqual(
        (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_index_list('houston_layout_workspaces') WHERE origin = 'c'
        `).map((index) => index.name),
        ["idx_houston_layout_workspaces_position"],
      );
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("a database with no grids ends with one empty workspace", () =>
    Effect.gen(function* () {
      const rows = yield* stored;
      assert.lengthOf(rows, 1);
      assert.deepInclude(rows[0]!.record, {
        name: "Workspace 1",
        columns: [],
        pinnedAt: null,
        hidden: false,
        revision: 1,
      });
      assert.equal(rows[0]!.position, 0);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("copies each grid with its id, name, pin and hidden state, in creation order", () =>
    Effect.gen(function* () {
      yield* insertGrid(
        grid("g2", "2026-01-02T00:00:00.000Z", leaf("b"), { name: "Second", hidden: true }),
      );
      yield* insertGrid(
        grid("g1", "2026-01-01T00:00:00.000Z", split("row", [leaf("a"), leaf("c")], [1, 3]), {
          name: "First",
          pinnedAt: "2026-01-05T00:00:00.000Z",
        }),
      );
      yield* emptyTable;
      assert.deepEqual(yield* rerun, [[19, "LayoutWorkspaces"]]);
      const rows = yield* stored;
      assert.deepEqual(
        rows.map((row) => [
          row.position,
          row.record.id,
          row.record.name,
          row.record.pinnedAt,
          row.record.hidden,
        ]),
        [
          [0, "g1", "First", "2026-01-05T00:00:00.000Z", false],
          [1, "g2", "Second", null, true],
        ],
      );
      assert.deepEqual(threadsOf(rows[0]!.record), [[["a"]], [["c"]]]);
      assert.deepEqual(
        rows[0]!.record.columns.map((column: { width: number }) => column.width),
        [0.25, 0.75],
      );
      assert.equal(rows[0]!.record.createdAt, "2026-01-01T00:00:00.000Z");
      assert.equal(rows[0]!.record.revision, 1);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("leaves houston_grids untouched and is idempotent when run twice", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertGrid(
        grid("g1", "2026-01-01T00:00:00.000Z", split("row", [leaf("a"), leaf("b")])),
      );
      yield* emptyTable;
      const gridsBefore = yield* sql`SELECT * FROM houston_grids ORDER BY id`;
      yield* rerun;
      const first = yield* stored;
      // An edit made after the copy must survive a second run.
      yield* sql`
        UPDATE houston_layout_workspaces
        SET record_json = json_set(record_json, '$.name', 'Renamed'), revision = 2
        WHERE id = 'g1'
      `;
      assert.deepEqual(yield* rerun, [[19, "LayoutWorkspaces"]]);
      const second = yield* stored;
      assert.lengthOf(second, first.length);
      assert.equal(second[0]!.record.name, "Renamed");
      assert.deepEqual(yield* sql`SELECT * FROM houston_grids ORDER BY id`, gridsBefore);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("an empty table gets a default workspace even when grids exist but none decode", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* restoreGrids;
      yield* sql`
        INSERT INTO houston_grids (id, project_id, record_json, revision, created_at, updated_at)
        VALUES ('bad', 'p1', 'not json', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `;
      yield* emptyTable;
      yield* rerun;
      const rows = yield* stored;
      assert.deepEqual(
        rows.map((row) => row.record.name),
        ["Workspace 1"],
      );
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  const lossy: ReadonlyArray<readonly [string, unknown, string[][][]]> = [
    [
      "col(row(a,b), row(c,d))",
      split("col", [split("row", [leaf("a"), leaf("b")]), split("row", [leaf("c"), leaf("d")])]),
      [[["a"], ["b"], ["c"], ["d"]]],
    ],
    [
      "col(row(a,b,c), row(d,e,f))",
      split("col", [
        split("row", [leaf("a"), leaf("b"), leaf("c")]),
        split("row", [leaf("d"), leaf("e"), leaf("f")]),
      ]),
      [[["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]],
    ],
    [
      "row(a, col(row(b,c), row(d,e)))",
      split("row", [
        leaf("a"),
        split("col", [split("row", [leaf("b"), leaf("c")]), split("row", [leaf("d"), leaf("e")])]),
      ]),
      [[["a"]], [["b"], ["c"], ["d"], ["e"]]],
    ],
    [
      "col(row(a,b), c)",
      split("col", [split("row", [leaf("a"), leaf("b")]), leaf("c")]),
      [[["a"], ["b"], ["c"]]],
    ],
    [
      "row > col > row alternation",
      split("row", [split("col", [split("row", [leaf("a"), leaf("b")]), leaf("c")]), leaf("d")]),
      [[["a"], ["b"], ["c"]], [["d"]]],
    ],
  ];
  it.effect.each(lossy)("%s flattens and the log names the workspace", ([, tree, expected]) => {
    const messages: string[] = [];
    return Effect.gen(function* () {
      yield* insertGrid(grid("lossy-grid", "2026-01-01T00:00:00.000Z", tree));
      yield* emptyTable;
      yield* rerun;
      assert.deepEqual(threadsOf((yield* stored)[0]!.record), expected);
      const line = messages.find((message) => message.includes("lossy-grid"));
      assert.isDefined(line, `no log line names the workspace; got ${JSON.stringify(messages)}`);
      assert.include(line!, "flattened");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Layer.fresh(SqlitePersistence.layerMemory), collectingLogs(messages)),
      ),
    );
  });

  it.effect("exact shapes log nothing about loss", () => {
    const messages: string[] = [];
    return Effect.gen(function* () {
      yield* insertGrid(
        grid(
          "exact",
          "2026-01-01T00:00:00.000Z",
          split("row", [leaf("a"), split("col", [leaf("b"), leaf("c")])]),
        ),
      );
      yield* emptyTable;
      yield* rerun;
      assert.deepEqual(threadsOf((yield* stored)[0]!.record), [[["a"]], [["b"], ["c"]]]);
      assert.isFalse(messages.some((message) => message.includes("flattened")));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Layer.fresh(SqlitePersistence.layerMemory), collectingLogs(messages)),
      ),
    );
  });

  it.effect("a thread in two grids keeps its tab in the earlier one only", () => {
    const messages: string[] = [];
    return Effect.gen(function* () {
      yield* insertGrid(grid("g1", "2026-01-01T00:00:00.000Z", leaf("a")));
      yield* insertGrid(
        grid("g2", "2026-01-02T00:00:00.000Z", split("row", [leaf("a"), leaf("b")])),
      );
      yield* emptyTable;
      yield* rerun;
      const rows = yield* stored;
      assert.deepEqual(threadsOf(rows[0]!.record), [[["a"]]]);
      assert.deepEqual(threadsOf(rows[1]!.record), [[["b"]]]);
      assert.isTrue(
        messages.some((message) => message.includes("g2") && message.includes("thread a")),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Layer.fresh(SqlitePersistence.layerMemory), collectingLogs(messages)),
      ),
    );
  });

  it.effect("a grid whose record no longer decodes is skipped and named in the log", () => {
    const messages: string[] = [];
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* restoreGrids;
      yield* sql`
        INSERT INTO houston_grids (id, project_id, record_json, revision, created_at, updated_at)
        VALUES ('broken', 'p1', '{"id":"broken"}', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `;
      yield* insertGrid(grid("ok", "2026-01-02T00:00:00.000Z", leaf("a")));
      yield* emptyTable;
      yield* rerun;
      assert.deepEqual(
        (yield* stored).map((row) => row.record.id),
        ["ok"],
      );
      assert.isTrue(messages.some((message) => message.includes("broken")));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Layer.fresh(SqlitePersistence.layerMemory), collectingLogs(messages)),
      ),
    );
  });
});

describe("the grids removal migration", () => {
  const gridObjects = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE name IN ('houston_grids', 'idx_houston_grids_project') ORDER BY name
    `).map((row) => row.name);
  });
  const workspaces = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly id: string; readonly record_json: string }>`
      SELECT id, record_json FROM houston_layout_workspaces ORDER BY position, id
    `).map((row) => ({ id: row.id, record: JSON.parse(row.record_json) }));
  });
  const gridRecord = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
    id,
    environmentId: "env",
    projectId: "p1",
    workspaceKey: "env:p1",
    name: `Grid ${id}`,
    tree: {
      kind: "split",
      dir: "row",
      children: [
        { kind: "thread", threadId: `${id}-a`, id: `leaf-${id}-a` },
        { kind: "thread", threadId: `${id}-b`, id: `leaf-${id}-b` },
      ],
      weights: [1, 1],
    },
    pinnedAt: null,
    hidden: false,
    createdAt,
    revision: 3,
    updatedAt: createdAt,
    ...extra,
  });
  const insertRow = (record: { id: string; createdAt: string }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO houston_grids (id, project_id, record_json, revision, created_at, updated_at)
        VALUES (${record.id}, 'p1', ${JSON.stringify(record)}, 3, ${record.createdAt}, ${record.createdAt})
      `;
    });
  /** Un-records the ids a database that had not reached them would lack, so the track runs them. */
  const unrecord = (...ids: number[]) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const id of ids)
        yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = ${id}`;
    });

  it.effect("a database that never held grids ends without the table or its index", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      assert.deepEqual(yield* gridObjects, []);
      assert.lengthOf(yield* workspaces, 1);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect(
    "a database holding grids runs 19 then 20: every grid is a workspace, the table is gone",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // Composed fixture: the state of a database that ran migration 18 and stored grids before 19.
        yield* restoreGrids;
        yield* insertRow(
          gridRecord("g1", "2026-01-01T00:00:00.000Z", { pinnedAt: "2026-02-01T00:00:00.000Z" }),
        );
        yield* insertRow(gridRecord("g2", "2026-01-02T00:00:00.000Z", { hidden: true }));
        yield* sql`DELETE FROM houston_layout_workspaces`;
        yield* unrecord(19, 20);
        assert.deepEqual(yield* runHoustonMigrations(), [
          [19, "LayoutWorkspaces"],
          [20, "RemoveGrids"],
        ]);
        const rows = yield* workspaces;
        assert.deepEqual(
          rows.map((row) => [row.id, row.record.name, row.record.pinnedAt, row.record.hidden]),
          [
            ["g1", "Grid g1", "2026-02-01T00:00:00.000Z", false],
            ["g2", "Grid g2", null, true],
          ],
        );
        assert.deepEqual(
          rows.map((row) =>
            row.record.columns.map((column: { panes: Array<{ tabs: unknown[] }> }) =>
              column.panes.map((pane) => pane.tabs.length),
            ),
          ),
          [
            [[1], [1]],
            [[1], [1]],
          ],
        );
        assert.deepEqual(yield* gridObjects, []);
      }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect(
    "a database that already ran 19 loses the table and keeps its workspaces and their edits",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // Composed fixture: migration 19 ran, then the person edited a workspace, and 20 has not run.
        yield* restoreGrids;
        yield* insertRow(gridRecord("g1", "2026-01-01T00:00:00.000Z"));
        yield* sql`DELETE FROM houston_layout_workspaces`;
        yield* unrecord(19);
        assert.deepEqual(yield* runHoustonMigrations(), [[19, "LayoutWorkspaces"]]);
        yield* sql`
        UPDATE houston_layout_workspaces
        SET record_json = json_set(record_json, '$.name', 'Renamed'), revision = 2
        WHERE id = 'g1'
      `;
        assert.deepEqual(yield* gridObjects, ["houston_grids", "idx_houston_grids_project"]);
        yield* unrecord(20);
        assert.deepEqual(yield* runHoustonMigrations(), [[20, "RemoveGrids"]]);
        assert.deepEqual(yield* gridObjects, []);
        const rows = yield* workspaces;
        assert.deepEqual(
          rows.map((row) => [row.id, row.record.name]),
          [["g1", "Renamed"]],
        );
      }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("runs again with the table absent and changes nothing", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* gridObjects, []);
      const before = yield* workspaces;
      yield* unrecord(20);
      assert.deepEqual(yield* runHoustonMigrations(), [[20, "RemoveGrids"]]);
      assert.deepEqual(yield* gridObjects, []);
      assert.deepEqual(yield* workspaces, before);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect(
    "a file database at the main track's head applies 18 to 43 and ends without the table",
    () =>
      withDatabaseFile((file) =>
        Effect.gen(function* () {
          yield* runMigrations();
          assert.deepEqual(
            (yield* runHoustonMigrations()).filter(([id]) => id >= 18),
            [
              [18, "Grids"],
              [19, "LayoutWorkspaces"],
              [20, "RemoveGrids"],
              [21, "LayoutThreadMembership"],
              [22, "IssueTrackerBindings"],
              [23, "TaskIssues"],
              [24, "TaskIssueStateSetting"],
              [25, "GitHubIssuesAsTaskIssues"],
              [26, "IssueTrackerBindingProperties"],
              [27, "NotionPagesAsTaskIssues"],
              [28, "PendingDeviceApprovals"],
              [29, "PurgeDeletedThreadHistories"],
              [30, "InferenceRequests"],
              [31, "InferenceImageVerdicts"],
              [32, "ProviderNativeSessions"],
              [33, "ProjectRepositories"],
              [34, "TaskFolders"],
              [35, "LimitWindows"],
              [36, "CommandReadIndexes"],
              [37, "MessageOrdinalIndex"],
              [38, "LayoutThreadRailPosition"],
              [39, "Workflows"],
              [40, "LayoutWorkspaceDeletedAt"],
              [41, "ScheduledTaskDelivery"],
              [42, "AttentionState"],
              [43, "RedundantProjectionIndexes"],
            ],
          );
          assert.deepEqual(yield* gridObjects, []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file }))),
      ),
  );
});

describe("the scheduled task delivery migration", () => {
  it.effect("existing tasks keep queueing and carry no run note", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
          task_id: "task:before-delivery",
          title: "Check in",
          prompt: "Check progress",
          enabled: 1,
          schedule_json: '{"type":"interval","everyMs":60000}',
          project_id: "project:test",
          thread_id: "thread:bound",
          thread_mode: "continue",
          workspace_strategy_json: '{"type":"root"}',
          model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_by: "user",
          creation_source: "web",
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
          next_run_at: null,
          last_run_at: null,
          last_run_status: "never",
          last_run_error: null,
          run_count: 0,
        })}`;
        yield* runHoustonMigrations();
        assert.deepEqual(
          yield* sql`SELECT delivery, last_run_note FROM scheduled_tasks WHERE task_id = 'task:before-delivery'`,
          [{ delivery: "queue", last_run_note: null }],
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file }))),
    ),
  );
});

describe("the thread membership migration", () => {
  const tabsRecord = (id: string, position: number, threads: string[]) => ({
    id,
    position,
    record_json: JSON.stringify({
      id,
      name: id,
      position,
      columns: [
        {
          id: `c-${id}`,
          width: 1,
          panes: [
            {
              id: `p-${id}`,
              size: 1,
              activeTabId: null,
              tabs: threads.map((threadId) => ({
                id: `t-${id}-${threadId}`,
                content: {
                  kind: "chat",
                  target: { kind: "server", threadRef: { environmentId: "env", threadId } },
                },
              })),
            },
          ],
        },
      ],
      pinnedAt: null,
      hidden: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      revision: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  });

  it.effect("rule 8: a thread with a chat tab starts in that tab's workspace", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM houston_layout_workspaces`;
      for (const row of [tabsRecord("a", 0, ["one"]), tabsRecord("b", 1, ["two", "one"])]) {
        yield* sql`
          INSERT INTO houston_layout_workspaces (id, position, record_json, revision, created_at, updated_at)
          VALUES (${row.id}, ${row.position}, ${row.record_json}, 1, '2026-01-01', '2026-01-01')
        `;
      }
      yield* sql`DROP TABLE houston_layout_thread_membership`;
      yield* sql`DROP TABLE houston_layout_focus`;
      yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 21`;
      assert.deepEqual(yield* runHoustonMigrations(), [[21, "LayoutThreadMembership"]]);
      const rows = yield* sql<{ readonly thread_id: string; readonly workspace_id: string }>`
        SELECT thread_id, workspace_id FROM houston_layout_thread_membership ORDER BY thread_id
      `;
      assert.deepEqual(
        rows.map((row) => [row.thread_id, row.workspace_id]),
        [
          ["one", "a"],
          ["two", "b"],
        ],
      );
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the task issues migration", () => {
  it.effect("keys one issue link per task and indexes its identity", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      assert.deepEqual(
        (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_table_info('houston_task_issues') ORDER BY cid
        `).map((column) => column.name),
        [
          "task_id",
          "project_id",
          "tracker",
          "host",
          "scope",
          "key",
          "display_key",
          "url",
          "title",
          "linked_at",
        ],
      );
      assert.deepEqual(
        (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_index_list('houston_task_issues') WHERE origin = 'c'
        `).map((index) => index.name),
        ["idx_houston_task_issues_identity"],
      );
      const link = (taskId: number) => sql`
        INSERT INTO houston_task_issues (
          task_id, project_id, tracker, host, scope, key, display_key, url, title, linked_at
        ) VALUES (
          ${taskId}, 'p1', 'github', 'github.com', 'acme/houston', '12', '#12',
          'https://github.com/acme/houston/issues/12', 'An issue', '2026-01-01T00:00:00.000Z'
        )
      `;
      yield* link(1);
      assert.isTrue((yield* Effect.exit(link(1)))._tag === "Failure");
      // The identity index is not unique: an archived task keeps its link and a new task may
      // link the same issue, which the service decides against the tasks table.
      yield* link(2);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the task issue state setting migration", () => {
  it.effect("adds the state switch to task settings, off for every existing row", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      const columns = yield* sql<{ readonly name: string; readonly dflt_value: string | null }>`
        SELECT name, dflt_value FROM pragma_table_info('houston_task_settings')
      `;
      assert.deepInclude(columns, { name: "update_issue_state", dflt_value: "0" });
      const [row] = yield* sql<{ readonly update_issue_state: number }>`
        INSERT INTO houston_task_settings (
          project_id, access, start_model, delivery, focus, rework_rounds, updated_at
        ) VALUES ('p1', 'write', '{}', 'send', 'bugs', 0, 'now')
        RETURNING update_issue_state
      `;
      assert.strictEqual(row?.update_issue_state, 0);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the issue tracker bindings migration", () => {
  const bindingsTable = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = yield* sql<{ readonly name: string; readonly pk: number }>`
      SELECT name, pk FROM pragma_table_info('issue_tracker_bindings') ORDER BY cid
    `;
    return {
      columns: columns.map((column) => [column.name, column.pk] as const),
      rows: yield* sql`SELECT * FROM issue_tracker_bindings`,
    };
  });

  it.effect("keys one binding per project and keeps the credential out of the table", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* houstonHistory, HOUSTON_TRACK);
      const { columns, rows } = yield* bindingsTable;
      assert.deepEqual(columns, [
        ["project_id", 1],
        ["tracker", 0],
        ["scope", 0],
        ["updated_at", 0],
        ["properties_json", 0],
      ]);
      assert.deepEqual(rows, []);
      for (const [name] of columns) assert.notMatch(name, /token|secret/i);
      const bind = (scope: string) => sql`
        INSERT INTO issue_tracker_bindings (project_id, tracker, scope, updated_at)
        VALUES ('p', 'linear', ${scope}, 'now')
      `;
      yield* bind("ENG");
      assert.isTrue((yield* Effect.exit(bind("OPS")))._tag === "Failure");
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the GitHub task source migration makes issue links", () => {
  // The rows current code writes: a task source link per imported issue, with the snapshot the
  // poll stored, and the settings, cursor and pending write-back rows of the source.
  const snapshot = (title: string) =>
    JSON.stringify({
      base: { title, description: "Body", status: "todo" },
      local: { title, description: "Body", status: "todo" },
      remote: { title, description: "Body", status: "todo" },
      conflicts: [],
      revision: 1,
      projectExternalId: null,
      project: null,
    });
  const githubSettings = JSON.stringify({
    githubRepository: "acme/houston",
    githubLabel: "houston-ready",
    githubAssignedUser: null,
    notionDataSourceId: null,
    notionTitlePropertyId: null,
    notionDescriptionPropertyId: null,
    notionStatusPropertyId: null,
    notionAssigneePropertyId: null,
    notionProjectRelationPropertyId: null,
    notionAssigneeUserId: null,
    notionActiveStatusValues: [],
    notionProjectsDataSourceId: null,
    notionProjectTitlePropertyId: null,
    notionProjectDescriptionPropertyId: null,
    notionPrUrlPropertyId: null,
    notionStatusMapping: {
      todo: null,
      inProgress: null,
      inReview: null,
      done: null,
      canceled: null,
    },
  });

  it.effect("converts each source link and drops the GitHub rows, keeping every task", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Migration 27 dropped the retired Notion task-source tables; this fixture rebuilds the
      // state migration 25 reads, then runs that migration alone.
      for (const table of [
        `CREATE TABLE IF NOT EXISTS houston_task_source_links (
          task_id INTEGER NOT NULL, project_id TEXT NOT NULL, provider TEXT NOT NULL,
          external_id TEXT NOT NULL, source TEXT NOT NULL, url TEXT NOT NULL,
          remote_rev TEXT, body_hash TEXT, fetched_at TEXT, synced_at TEXT,
          snapshot_json TEXT NOT NULL, sync_state_json TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_settings (
          project_id TEXT NOT NULL, provider TEXT NOT NULL, enabled INTEGER NOT NULL,
          settings_json TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_poll (
          project_id TEXT NOT NULL, provider TEXT NOT NULL, cursor_json TEXT NOT NULL,
          last_sync_at TEXT, last_error TEXT, refresh_after TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_outbox (
          id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, task_id INTEGER NOT NULL,
          provider TEXT NOT NULL, action TEXT NOT NULL, revision INTEGER NOT NULL,
          payload_json TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT NOT NULL, last_error TEXT, receipt_json TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_credentials (
          project_id TEXT NOT NULL, provider TEXT NOT NULL
        )`,
      ]) {
        yield* sql.unsafe(table);
      }
      const task = (
        id: number,
        title: string,
        patch: {
          readonly archived?: string;
          readonly status?: string;
          readonly revision?: number;
          readonly project?: string;
        } = {},
      ) => sql`
        INSERT INTO houston_tasks (
          id, number, project_id, title, description, status, priority, revision, created_by,
          created_at, updated_at, archived_at
        ) VALUES (
          ${id}, ${id}, ${patch.project ?? "p1"}, ${title}, 'Local text',
          ${patch.status ?? "todo"}, 0, ${patch.revision ?? 1}, 'tracker:github_issues',
          '2026-01-01', '2026-01-01', ${patch.archived ?? null}
        )
      `;
      yield* task(1, "Twelve");
      yield* task(2, "Duplicate", { project: "p2" });
      yield* task(3, "Malformed");
      yield* task(4, "Thirteen", { archived: "2026-02-01", status: "done" });
      yield* task(5, "Pull request only");
      yield* task(6, "Already linked");
      yield* sql`
        INSERT INTO houston_task_issues (
          task_id, project_id, tracker, host, scope, key, display_key, url, title, linked_at
        ) VALUES (
          6, 'p1', 'github', 'github.com', 'acme/houston', '15', '#15',
          'https://github.com/acme/houston/issues/15', 'Fifteen', '2026-01-01T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO houston_task_comments (task_id, body, author, created_at)
        VALUES (1, 'kept', 'user', '2026-01-02')
      `;
      const link = (input: {
        readonly taskId: number;
        readonly project?: string;
        readonly provider?: string;
        readonly externalId: string;
        readonly source?: string;
        readonly url: string;
        readonly title?: string;
      }) => sql`
        INSERT INTO houston_task_source_links (
          task_id, project_id, provider, external_id, source, url, snapshot_json, sync_state_json
        ) VALUES (
          ${input.taskId}, ${input.project ?? "p1"}, ${input.provider ?? "github_issues"},
          ${input.externalId}, ${input.source ?? "source"}, ${input.url},
          ${snapshot(input.title ?? "Remote title")}, '{"state":"current"}'
        )
      `;
      yield* link({
        taskId: 1,
        externalId: "acme/houston#12",
        url: "https://github.com/acme/houston/issues/12",
        title: "Issue twelve",
      });
      yield* link({
        taskId: 2,
        project: "p2",
        externalId: "acme/houston#12",
        url: "https://github.com/acme/houston/issues/12",
      });
      yield* link({
        taskId: 3,
        externalId: "not-a-repository",
        url: "https://github.com/acme/houston/issues/4",
      });
      yield* link({
        taskId: 4,
        externalId: "acme/houston#13",
        url: "https://github.com/acme/houston/issues/13",
        title: "Issue thirteen",
      });
      yield* link({
        taskId: 5,
        externalId: "https://github.com/acme/houston/pull/9",
        source: "pull_request",
        url: "https://github.com/acme/houston/pull/9",
      });
      yield* link({
        taskId: 6,
        externalId: "acme/houston#15",
        url: "https://github.com/acme/houston/issues/15",
      });
      // Notion rows must survive the GitHub source's removal.
      yield* link({
        taskId: 1,
        provider: "notion",
        externalId: "0123456789abcdef0123456789abcdef",
        url: "https://www.notion.so/page-1",
      });
      yield* sql`
        INSERT INTO houston_task_source_settings (
          project_id, provider, enabled, settings_json, revision, updated_at
        ) VALUES
          ('p1', 'github_issues', 1, ${githubSettings}, 2, '2026-01-01'),
          ('p1', 'notion', 1, ${githubSettings}, 3, '2026-01-01')
      `;
      yield* sql`
        INSERT INTO houston_task_source_poll (project_id, provider, cursor_json, last_sync_at)
        VALUES
          ('p1', 'github_issues', '{"pages":{}}', '2026-01-01'),
          ('p1', 'notion', '{"lastEditedTime":null}', '2026-01-01')
      `;
      yield* sql`
        INSERT INTO houston_task_source_outbox (
          project_id, task_id, provider, action, revision, payload_json, next_attempt_at
        ) VALUES
          ('p1', 1, 'github_issues', 'status', 2, '{}', '2026-01-01'),
          ('p1', 1, 'notion', 'status', 2, '{}', '2026-01-01')
      `;
      yield* sql`
        INSERT INTO houston_task_source_credentials (project_id, provider)
        VALUES ('p1', 'github_issues'), ('p1', 'notion')
      `;

      yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 25`;
      assert.deepEqual(yield* runHoustonMigrations(), [[25, "GitHubIssuesAsTaskIssues"]]);

      const issues = yield* sql<{
        readonly task_id: number;
        readonly tracker: string;
        readonly host: string;
        readonly scope: string;
        readonly key: string;
        readonly display_key: string;
        readonly url: string;
        readonly title: string;
      }>`SELECT * FROM houston_task_issues ORDER BY task_id`;
      assert.deepEqual(
        issues.map((issue) => [
          issue.task_id,
          issue.tracker,
          issue.host,
          issue.scope,
          issue.key,
          issue.display_key,
          issue.url,
          issue.title,
        ]),
        [
          [
            1,
            "github",
            "github.com",
            "acme/houston",
            "12",
            "#12",
            "https://github.com/acme/houston/issues/12",
            "Issue twelve",
          ],
          [
            4,
            "github",
            "github.com",
            "acme/houston",
            "13",
            "#13",
            "https://github.com/acme/houston/issues/13",
            "Issue thirteen",
          ],
          [
            6,
            "github",
            "github.com",
            "acme/houston",
            "15",
            "#15",
            "https://github.com/acme/houston/issues/15",
            "Fifteen",
          ],
        ],
      );

      // Every task survives with its local text, the archived one included.
      const tasks = yield* sql<{ readonly id: number; readonly title: string }>`
        SELECT id, title FROM houston_tasks ORDER BY id
      `;
      assert.deepEqual(tasks, [
        { id: 1, title: "Twelve" },
        { id: 2, title: "Duplicate" },
        { id: 3, title: "Malformed" },
        { id: 4, title: "Thirteen" },
        { id: 5, title: "Pull request only" },
        { id: 6, title: "Already linked" },
      ]);
      assert.deepEqual(yield* sql`SELECT body FROM houston_task_comments WHERE task_id = 1`, [
        { body: "kept" },
      ]);

      // A link that cannot become an issue link leaves a note on the task.
      const skipped = yield* sql<{
        readonly task_id: number;
        readonly changes: string;
      }>`SELECT task_id, changes FROM houston_task_history
          WHERE action = 'houston:issue-import-skipped' ORDER BY task_id`;
      assert.deepEqual(
        skipped.map((row) => row.task_id),
        [2, 3, 6],
      );
      for (const row of skipped) assert.include(row.changes, "reason");

      // The GitHub source's rows are gone; the Notion source's remain.
      assert.deepEqual(
        (yield* sql<{ readonly provider: string }>`
          SELECT provider FROM houston_task_source_links ORDER BY provider
        `).map((row) => row.provider),
        ["notion"],
      );
      assert.deepEqual(
        (yield* sql<{ readonly provider: string }>`
          SELECT provider FROM houston_task_source_settings ORDER BY provider
        `).map((row) => row.provider),
        ["notion"],
      );
      assert.deepEqual(
        (yield* sql<{ readonly provider: string }>`
          SELECT provider FROM houston_task_source_poll ORDER BY provider
        `).map((row) => row.provider),
        ["notion"],
      );
      assert.deepEqual(
        (yield* sql<{ readonly provider: string }>`
          SELECT provider FROM houston_task_source_outbox ORDER BY provider
        `).map((row) => row.provider),
        ["notion"],
      );
      assert.deepEqual(
        (yield* sql<{ readonly provider: string }>`
          SELECT provider FROM houston_task_source_credentials ORDER BY provider
        `).map((row) => row.provider),
        ["notion"],
      );
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the Notion task source migration makes issue links", () => {
  const source = "0123456789abcdef0123456789abcdef";
  const other = "fedcba9876543210fedcba9876543210";
  const page = (n: number) => {
    const hex = n.toString(16).padStart(32, "0");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const settings = (dataSourceId: string) =>
    JSON.stringify({
      enabled: true,
      notionDataSourceId: dataSourceId,
      notionTitlePropertyId: "title",
      notionDescriptionPropertyId: "desc",
      notionStatusPropertyId: "status",
      notionAssigneePropertyId: "assignee",
      notionAssigneeUserId: null,
      notionActiveStatusValues: ["To do"],
      notionProjectsDataSourceId: null,
      notionProjectTitlePropertyId: null,
      notionProjectDescriptionPropertyId: null,
      notionPrUrlPropertyId: "pr",
      notionStatusMapping: {
        todo: "To do",
        inProgress: null,
        inReview: null,
        done: "Done",
        canceled: null,
      },
    });
  const snapshot = (title: string) =>
    JSON.stringify({
      base: { title, description: "Body", status: "todo" },
      local: { title, description: "Body", status: "todo" },
      remote: { title, description: "Body", status: "todo" },
      conflicts: [],
      revision: 1,
      projectExternalId: null,
      project: null,
    });

  it.effect("converts page links, migrates settings and retires the source tables", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const table of [
        `CREATE TABLE IF NOT EXISTS houston_task_source_links (
          task_id INTEGER NOT NULL, project_id TEXT NOT NULL, provider TEXT NOT NULL,
          external_id TEXT NOT NULL, source TEXT NOT NULL, url TEXT NOT NULL,
          remote_rev TEXT, body_hash TEXT, fetched_at TEXT, synced_at TEXT,
          snapshot_json TEXT NOT NULL, sync_state_json TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_settings (
          project_id TEXT NOT NULL, provider TEXT NOT NULL, enabled INTEGER NOT NULL,
          settings_json TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_poll (
          project_id TEXT NOT NULL, provider TEXT NOT NULL, cursor_json TEXT NOT NULL,
          last_sync_at TEXT, last_error TEXT, refresh_after TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_outbox (
          id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, task_id INTEGER NOT NULL,
          provider TEXT NOT NULL, action TEXT NOT NULL, revision INTEGER NOT NULL,
          payload_json TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT NOT NULL, last_error TEXT, receipt_json TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_identity (
          id INTEGER PRIMARY KEY, namespace TEXT NOT NULL, marker_key TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_import (
          id INTEGER PRIMARY KEY, imported_at TEXT NOT NULL, counts_json TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS houston_task_source_credentials (
          project_id TEXT NOT NULL, provider TEXT NOT NULL
        )`,
      ]) {
        yield* sql.unsafe(table);
      }
      const task = (id: number, project: string, title: string) => sql`
        INSERT INTO houston_tasks (
          id, number, project_id, title, description, status, priority, revision, created_by,
          created_at, updated_at
        ) VALUES (
          ${id}, ${id}, ${project}, ${title}, 'Local text', 'todo', 0, 1, 'tracker:notion',
          '2026-01-01', '2026-01-01'
        )
      `;
      yield* task(1, "p1", "First");
      yield* task(2, "p1", "Duplicate");
      yield* task(3, "p1", "Already linked");
      yield* task(4, "p1", "Malformed");
      yield* task(5, "p3", "No settings");
      yield* task(6, "p2", "Second project");
      yield* sql`
        INSERT INTO houston_task_issues (
          task_id, project_id, tracker, host, scope, key, display_key, url, title, linked_at
        ) VALUES (
          3, 'p1', 'github', 'github.com', 'acme/houston', '3', '#3',
          'https://github.com/acme/houston/issues/3', 'Three', '2026-01-01T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO issue_tracker_bindings (project_id, tracker, scope, updated_at)
        VALUES ('p3', 'linear', 'ENG', '2026-01-01')
      `;
      yield* sql`
        INSERT INTO houston_task_source_settings (
          project_id, provider, enabled, settings_json, revision, updated_at
        ) VALUES
          ('p1', 'notion', 1, ${settings(source)}, 2, '2026-01-01'),
          ('p2', 'notion', 1, ${settings(other)}, 2, '2026-01-02')
      `;
      const link = (input: {
        readonly taskId: number;
        readonly project: string;
        readonly externalId: string;
        readonly url: string;
        readonly title?: string;
      }) => sql`
        INSERT INTO houston_task_source_links (
          task_id, project_id, provider, external_id, source, url, synced_at,
          snapshot_json, sync_state_json
        ) VALUES (
          ${input.taskId}, ${input.project}, 'notion', ${input.externalId}, 'source',
          ${input.url}, '2026-01-03T00:00:00.000Z',
          ${snapshot(input.title ?? "Remote title")}, '{"state":"current"}'
        )
      `;
      yield* link({
        taskId: 1,
        project: "p1",
        externalId: page(1),
        url: `https://www.notion.so/Page-1-${page(1).replaceAll("-", "")}`,
        title: "Page one",
      });
      yield* link({
        taskId: 2,
        project: "p1",
        externalId: page(1),
        url: `https://www.notion.so/Page-1-${page(1).replaceAll("-", "")}`,
      });
      yield* link({
        taskId: 3,
        project: "p1",
        externalId: page(3),
        url: `https://www.notion.so/${page(3).replaceAll("-", "")}`,
      });
      yield* link({
        taskId: 4,
        project: "p1",
        externalId: "not-a-page",
        url: "https://www.notion.so/not-a-page",
      });
      yield* link({
        taskId: 5,
        project: "p3",
        externalId: page(5),
        url: `https://www.notion.so/${page(5).replaceAll("-", "")}`,
      });
      yield* link({
        taskId: 6,
        project: "p2",
        externalId: page(6),
        url: `https://www.notion.so/${page(6).replaceAll("-", "")}`,
        title: "Page six",
      });
      yield* sql`
        INSERT INTO houston_task_source_credentials (project_id, provider)
        VALUES ('p1', 'notion')
      `;
      yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 27`;
      assert.deepEqual(yield* runHoustonMigrations(), [[27, "NotionPagesAsTaskIssues"]]);

      const issues = yield* sql<{
        readonly task_id: number;
        readonly tracker: string;
        readonly host: string;
        readonly scope: string;
        readonly key: string;
        readonly display_key: string;
        readonly title: string;
      }>`SELECT * FROM houston_task_issues ORDER BY task_id`;
      assert.deepEqual(
        issues.map((issue) => [
          issue.task_id,
          issue.tracker,
          issue.host,
          issue.scope,
          issue.key,
          issue.display_key,
          issue.title,
        ]),
        [
          [
            1,
            "notion",
            "notion.so",
            source,
            page(1).replaceAll("-", ""),
            page(1).replaceAll("-", "").slice(0, 8),
            "Page one",
          ],
          [3, "github", "github.com", "acme/houston", "3", "#3", "Three"],
          [
            6,
            "notion",
            "notion.so",
            other,
            page(6).replaceAll("-", ""),
            page(6).replaceAll("-", "").slice(0, 8),
            "Page six",
          ],
        ],
      );
      const skipped = yield* sql<{ readonly task_id: number }>`
        SELECT task_id FROM houston_task_history
        WHERE action = 'houston:issue-import-skipped' ORDER BY task_id
      `;
      assert.deepEqual(
        skipped.map((row) => row.task_id),
        [2, 3, 4, 5],
      );

      const bindings = yield* sql<{
        readonly project_id: string;
        readonly tracker: string;
        readonly scope: string;
        readonly properties_json: string;
      }>`SELECT * FROM issue_tracker_bindings ORDER BY project_id`;
      assert.deepEqual(
        bindings.map((row) => [row.project_id, row.tracker, row.scope]),
        [
          ["p1", "notion", source],
          ["p2", "notion", other],
          ["p3", "linear", "ENG"],
        ],
      );
      assert.deepEqual(JSON.parse(bindings[0]?.properties_json ?? "{}"), {
        title: "title",
        status: "status",
        body: "desc",
        assignee: "assignee",
        prUrl: "pr",
      });
      assert.strictEqual(bindings[2]?.properties_json, "{}");
      assert.deepEqual(yield* sql`SELECT * FROM houston_issue_tracker_token_adoption`, [
        { tracker: "notion", project_id: "p1" },
      ]);
      for (const table of [
        "houston_task_source_links",
        "houston_task_source_settings",
        "houston_task_source_poll",
        "houston_task_source_outbox",
        "houston_task_source_identity",
        "houston_task_source_import",
        "houston_task_source_credentials",
      ]) {
        const [found] = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}
        `;
        assert.isUndefined(found, table);
      }
      assert.isDefined(
        (yield* sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'houston_issue_import'
          `)[0],
      );
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the deleted-thread purge migration", () => {
  const at = "2026-09-01T00:00:00.000Z";
  const insertThread = (sql: SqlClient.SqlClient, threadId: string, deletedAt: string | null) =>
    sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
        interaction_mode, active_provider_thread_id, created_at, updated_at, archived_at,
        deleted_at, payload_json
      )
      VALUES (
        ${threadId}, 'project:purge', ${threadId}, 'codex', 'codex', 'full-access', 'default',
        NULL, ${at}, ${at}, NULL, ${deletedAt}, '{}'
      )
    `;
  const insertMessage = (sql: SqlClient.SqlClient, messageId: string, threadId: string) =>
    sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at,
        payload_json
      )
      VALUES (${messageId}, ${threadId}, NULL, NULL, 'assistant', 0, ${at}, ${at},
        '{"text":"migration needle"}')
    `;
  const insertEvent = (
    sql: SqlClient.SqlClient,
    eventId: string,
    threadId: string,
    eventType: string,
  ) =>
    sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        actor_kind, payload_json, metadata_json, application_event_version
      )
      VALUES (${eventId}, 'thread', ${threadId},
        COALESCE(
          (SELECT MAX(stream_version) + 1 FROM orchestration_events WHERE stream_id = ${threadId}),
          0
        ),
        ${eventType}, ${at}, 'server', '{}', '{}', 2)
    `;
  const threadIdsWithMessages = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return (yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT thread_id FROM orchestration_v2_projection_messages ORDER BY thread_id
    `).map((row) => row.thread_id);
  });

  it.effect("purges threads a previous build soft-deleted and leaves live threads alone", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Composed fixture: a database that ran through migration 28, then soft-deleted a thread.
      yield* insertThread(sql, "thread:purge:migration:deleted", at);
      yield* insertThread(sql, "thread:purge:migration:live", null);
      yield* insertMessage(
        sql,
        "message:purge:migration:deleted",
        "thread:purge:migration:deleted",
      );
      yield* insertMessage(sql, "message:purge:migration:live", "thread:purge:migration:live");
      yield* insertEvent(
        sql,
        "event:purge:migration:deleted:created",
        "thread:purge:migration:deleted",
        "thread.created",
      );
      yield* insertEvent(
        sql,
        "event:purge:migration:deleted:deleted",
        "thread:purge:migration:deleted",
        "thread.deleted",
      );
      yield* insertEvent(
        sql,
        "event:purge:migration:live:created",
        "thread:purge:migration:live",
        "thread.created",
      );
      yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 29`;

      assert.deepEqual(yield* runHoustonMigrations(), [[29, "PurgeDeletedThreadHistories"]]);

      assert.deepEqual(yield* threadIdsWithMessages, ["thread:purge:migration:live"]);
      const deletedEvents = yield* sql<{ readonly event_id: string }>`
        SELECT event_id FROM orchestration_events
        WHERE stream_id = 'thread:purge:migration:deleted' ORDER BY sequence
      `;
      assert.deepEqual(deletedEvents, [
        { event_id: "event:purge:migration:deleted:created" },
        { event_id: "event:purge:migration:deleted:deleted" },
      ]);
      const liveEvents = yield* sql<{ readonly event_id: string }>`
        SELECT event_id FROM orchestration_events
        WHERE stream_id = 'thread:purge:migration:live' ORDER BY sequence
      `;
      assert.deepEqual(liveEvents, [{ event_id: "event:purge:migration:live:created" }]);
      const tombstone = yield* sql<{ readonly deleted_at: string | null }>`
        SELECT deleted_at FROM orchestration_v2_projection_threads
        WHERE thread_id = 'thread:purge:migration:deleted'
      `;
      assert.deepEqual(tombstone, [{ deleted_at: at }]);
      assert.deepEqual(yield* runHoustonMigrations(), []);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the layout thread rail position migration", () => {
  it.effect("leaves every existing membership unplaced so the visible order is kept", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Composed fixture: memberships a build before migration 38 leaves behind, without the column.
      yield* sql`ALTER TABLE houston_layout_thread_membership DROP COLUMN rail_position`;
      yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 38`;
      const member = (threadId: string, workspaceId: string, parent: string | null) => sql`
        INSERT INTO houston_layout_thread_membership
          (environment_id, thread_id, workspace_id, parent_thread_id)
        VALUES ('env', ${threadId}, ${workspaceId}, ${parent})
      `;
      yield* member("young", "a", null);
      yield* member("old", "a", null);
      yield* member("child", "a", "old");
      yield* member("unknown", "a", null);
      yield* member("other", "b", null);

      assert.deepEqual(yield* runHoustonMigrations(), [[38, "LayoutThreadRailPosition"]]);

      const rows = yield* sql<{
        readonly thread_id: string;
        readonly rail_position: number | null;
      }>`
        SELECT thread_id, rail_position FROM houston_layout_thread_membership ORDER BY thread_id
      `;
      assert.deepEqual(
        rows.map((row) => [row.thread_id, row.rail_position]),
        [
          ["child", null],
          ["old", null],
          ["other", null],
          ["unknown", null],
          ["young", null],
        ],
      );
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the workflows migration", () => {
  const WORKFLOW_TABLES = [
    "workflow_runs",
    "workflow_steps",
    "workflow_waits",
    "workflow_mail",
    "workflow_marks",
    "workflow_signals",
    "workflow_triggers",
    "workflow_store",
    "workflow_run_references",
    "workflow_pool_places",
    "workflow_opened_run_receipts",
    "workflow_run_result_previews",
    "houston_workflow_approvals",
  ];

  it.effect("creates every workflow table and runs again without changing them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables = (yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%workflow%'
      `).map((row) => row.name);
      for (const table of WORKFLOW_TABLES) assert.include(tables, table);
      yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 39`;
      assert.deepEqual(yield* runHoustonMigrations(), [[39, "Workflows"]]);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );

  it.effect("keeps no webhook secret and no hook table", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const table of WORKFLOW_TABLES) {
        const columns = (yield* sql<{ readonly name: string }>`
          SELECT name FROM pragma_table_info(${table})
        `).map((row) => row.name);
        for (const column of columns) {
          assert.notMatch(column, /hook|secret/i, `${table}.${column} would hold a secret`);
        }
      }
      const hooks = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workflow_hooks'
      `;
      assert.deepEqual(hooks, []);
    }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});

describe("the redundant projection index migration", () => {
  it.effect("drops the indexes from a database that has them, and reads use the wider ones", () =>
    withDatabaseFile((file) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const indexes = sql<{ readonly name: string }>`
          SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (
            'orchestration_v2_projection_turn_items_provider_turn_idx',
            'orchestration_v2_projection_turn_items_thread_ordinal_idx',
            'orchestration_v2_projection_nodes_provider_turn_idx',
            'orchestration_v2_projection_nodes_parent_idx',
            'orchestration_v2_projection_run_attempts_thread_idx'
          )
        `;
        yield* runMigrations();
        assert.lengthOf(yield* indexes, 5);

        yield* runHoustonMigrations();
        assert.deepEqual(yield* indexes, []);

        const plan = (query: string) =>
          sql
            .unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
            .pipe(Effect.map((rows) => rows.map((row) => row.detail)));
        assert.deepEqual(
          yield* plan(
            "SELECT MAX(ordinal) FROM orchestration_v2_projection_turn_items WHERE thread_id = 't'",
          ),
          [
            "SEARCH orchestration_v2_projection_turn_items USING COVERING INDEX houston_turn_items_timeline_idx (thread_id=?)",
          ],
        );
        assert.deepEqual(
          yield* plan(
            "SELECT run_id FROM orchestration_v2_projection_run_attempts WHERE thread_id = 't' ORDER BY run_id",
          ),
          [
            "SEARCH orchestration_v2_projection_run_attempts USING COVERING INDEX houston_run_attempts_thread_order_idx (thread_id=?)",
          ],
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file }))),
    ),
  );
});

describe("the attention state migration", () => {
  it.effect(
    "creates the table, accepts only snoozed and dismissed rows, and runs again unchanged",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
        INSERT INTO houston_attention_state
          (item_key, kind, subject_id, state, snoozed_until, updated_at)
        VALUES ('failure:t:r', 'failure', 'r', 'dismissed', NULL, '2026-01-01T00:00:00.000Z')
      `;
        const refused = yield* sql`
        INSERT INTO houston_attention_state
          (item_key, kind, subject_id, state, snoozed_until, updated_at)
        VALUES ('question:q', 'question', 'q', 'answered', NULL, '2026-01-01T00:00:00.000Z')
      `.pipe(Effect.flip);
        assert.equal(refused.reason._tag, "ConstraintError");
        yield* sql`DELETE FROM houston_sql_migrations WHERE migration_id = 42`;
        assert.deepEqual(yield* runHoustonMigrations(), [[42, "AttentionState"]]);
        assert.equal((yield* sql`SELECT item_key FROM houston_attention_state`).length, 1);
      }).pipe(Effect.provide(Layer.fresh(SqlitePersistence.layerMemory))),
  );
});
