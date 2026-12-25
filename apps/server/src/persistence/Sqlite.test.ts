// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import { HOUSTON_BUILD_MIGRATION_IDS } from "../houston/migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import { BUILD_MIGRATION_HEAD } from "./databaseMigrationHead.ts";
import { databaseFileLayer } from "../testUtils/databaseFile.ts";

const workers = vi.hoisted((): Array<NodeWorkerThreads.Worker> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workers.push(this);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

it.effect("keeps writes moving past a 48 MiB WAL while a reader retains its snapshot", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-burst-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = SqlitePersistence.layerFromPath(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const checkpointWorker = workers.at(-1)!;
    yield* sql`CREATE TABLE burst_probe(id INTEGER PRIMARY KEY, payload BLOB)`;
    yield* sql`INSERT INTO burst_probe VALUES (1, NULL)`;
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
    const reader = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(dbPath, { readOnly: true })),
      (database) => Effect.sync(() => database.close()),
    );
    reader.exec("BEGIN");
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 1);

    yield* sql.withTransaction(
      sql`INSERT INTO burst_probe VALUES (2, zeroblob(${48 * 1024 * 1024}))`,
    );
    const state = yield* Effect.callback<{
      readonly log: number;
      readonly checkpointed: number;
      readonly blocked: boolean;
    }>((resume) => {
      const onMessage = (message: {
        readonly type?: string;
        readonly log?: number;
        readonly checkpointed?: number;
        readonly blocked?: boolean;
      }) => {
        if (
          message.type === "checkpoint" &&
          typeof message.log === "number" &&
          message.log > 10_000 &&
          typeof message.checkpointed === "number" &&
          typeof message.blocked === "boolean"
        ) {
          checkpointWorker.off("message", onMessage);
          resume(
            Effect.succeed({
              log: message.log,
              checkpointed: message.checkpointed,
              blocked: message.blocked,
            }),
          );
        }
      };
      checkpointWorker.on("message", onMessage);
      checkpointWorker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      checkpointWorker.postMessage("barrier");
      return Effect.sync(() => checkpointWorker.off("message", onMessage));
    });
    assert.isBelow(state.checkpointed, state.log);
    assert.isFalse(state.blocked);

    yield* sql.withTransaction(sql`INSERT INTO burst_probe VALUES (3, NULL)`);
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 1);
    reader.exec("COMMIT");
    assert.equal(reader.prepare("SELECT COUNT(*) AS count FROM burst_probe").get()?.count, 3);
  }).pipe(
    Effect.scoped,
    Effect.provide(persistence),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

// Linux names an open, already-deleted file "<path> (deleted)" in /proc/self/fd.
// SQLite names its temp files "etilqs_*" and, without TMPDIR, puts them in
// /var/tmp while os.tmpdir() is /tmp, so match the name, not the directory.
const openDeletedTempFiles = () =>
  NodeFS.readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = NodeFS.readlinkSync(`/proc/self/fd/${fd}`);
      return target.includes("/etilqs_") && target.endsWith(" (deleted)") ? [target] : [];
    } catch {
      return [];
    }
  });

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "keeps a write transaction's statement journal off the temp directory",
  () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-temp-"));
    const persistence = SqlitePersistence.layerFromPath(
      NodePath.join(tempDir, "state.sqlite"),
    ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE journal_probe(id INTEGER PRIMARY KEY, payload TEXT NOT NULL)`;
      for (let id = 0; id < 64; id++) {
        yield* sql`INSERT INTO journal_probe VALUES (${id}, ${"x".repeat(4096)})`;
      }
      const before = new Set(openDeletedTempFiles());
      const opened = yield* sql.withTransaction(
        Effect.gen(function* () {
          // A multi-row update can fail halfway, so SQLite journals every page
          // it changes, here well past the 64 KiB it holds in memory by default.
          yield* sql`UPDATE journal_probe SET payload = payload || 'y'`;
          return openDeletedTempFiles().filter((target) => !before.has(target));
        }),
      );
      assert.deepEqual(opened, []);
    }).pipe(
      Effect.provide(persistence),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
    );
  },
);

it.effect("drops planner statistics a database already has", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-stats-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = () =>
    SqlitePersistence.layerFromPath(dbPath).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE walk_probe(node_id TEXT PRIMARY KEY, parent_node_id TEXT)`;
      yield* sql`INSERT INTO walk_probe VALUES ('node-1', NULL), ('node-2', 'node-1')`;
      yield* sql`ANALYZE walk_probe`;
    }).pipe(Effect.provide(persistence()));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const stats = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM sqlite_stat1
      `;
      assert.equal(stats[0]?.count, 0);
      // A connection still using the old stats scans the table at each step.
      const plan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        WITH RECURSIVE retained(node_id) AS (
          SELECT 'node-2'
          UNION
          SELECT parent.parent_node_id FROM walk_probe AS parent
          INNER JOIN retained ON parent.node_id = retained.node_id
        )
        SELECT node_id FROM retained
      `;
      assert.include(
        plan.map((row) => row.detail),
        "SEARCH parent USING INDEX sqlite_autoindex_walk_probe_1 (node_id=?)",
      );
    }).pipe(Effect.provide(persistence()));
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect(
  "opens the writer with the default page cache and every reader with a larger one, mapping nothing",
  () =>
    Effect.gen(function* () {
      const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-pragmas-"));
      const settings = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const connection = Effect.all([
          sql<{ readonly mmap_size: number }>`PRAGMA mmap_size`,
          sql<{ readonly cache_size: number }>`PRAGMA cache_size`,
        ]).pipe(Effect.map(([mmap, cache]) => [{ ...mmap[0], ...cache[0] }]));
        const writer = yield* connection;
        // Concurrent reads spread over the whole reader pool.
        const readers = yield* Effect.forEach(
          Array.from({ length: 8 }),
          () => connection.pipe(NodeSqliteClient.readOnly),
          { concurrency: "unbounded" },
        );
        return { writer, readers };
      }).pipe(
        Effect.provide(
          SqlitePersistence.layerFromPath(NodePath.join(tempDir, "pragmas.sqlite")).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );

      return yield* Effect.gen(function* () {
        const { writer, readers } = yield* settings;
        assert.deepEqual(writer, [{ mmap_size: 0, cache_size: -2000 }]);
        for (const reader of readers) {
          assert.deepEqual(reader, [{ mmap_size: 0, cache_size: -32768 }]);
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
        ),
      );
    }),
);

const writeRecordedMigrations = (
  dbPath: string,
  migrations: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  houstonIds: ReadonlyArray<number> = HOUSTON_BUILD_MIGRATION_IDS,
) => {
  const database = new NodeSqlite.DatabaseSync(dbPath);
  try {
    database.exec(
      "CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
    );
    for (const migration of migrations) {
      database
        .prepare("INSERT INTO effect_sql_migrations (migration_id, name) VALUES (?, ?)")
        .run(migration.id, migration.name);
    }
    database.exec(
      "CREATE TABLE houston_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
    );
    for (const id of houstonIds) {
      database
        .prepare("INSERT INTO houston_sql_migrations (migration_id, name) VALUES (?, ?)")
        .run(id, `Houston${id}`);
    }
  } finally {
    database.close();
  }
};

it.effect("opens a CLI database without applying migrations", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-cli-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  writeRecordedMigrations(dbPath, [{ id: 1, name: "Seed" }]);
  const persistence = SqlitePersistence.layerFromPathWithoutMigrations(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name
    `;
    assert.deepEqual(
      tables.map(({ name }) => name),
      ["effect_sql_migrations", "houston_sql_migrations"],
    );
    const recorded = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM effect_sql_migrations
    `;
    assert.equal(recorded[0]?.count, 1);
  }).pipe(
    Effect.provide(persistence),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("refuses a CLI database whose migrations are newer than this build", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-ahead-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const newer = BUILD_MIGRATION_HEAD + 1;
  writeRecordedMigrations(dbPath, [{ id: newer, name: "Newer" }]);
  const persistence = SqlitePersistence.layerFromPathWithoutMigrations(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const error = yield* Layer.build(persistence).pipe(Effect.flip);
    assert.equal(error._tag, "DatabaseMigrationsAheadError");
    assert.include(error.message, String(newer));
    assert.include(error.message, String(BUILD_MIGRATION_HEAD));
    assert.include(error.message, dbPath);
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("refuses a CLI database that lacks a Houston migration this build needs", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-sqlite-behind-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const newest = Math.max(...HOUSTON_BUILD_MIGRATION_IDS);
  writeRecordedMigrations(
    dbPath,
    [{ id: BUILD_MIGRATION_HEAD, name: "Head" }],
    HOUSTON_BUILD_MIGRATION_IDS.filter((id) => id !== newest),
  );
  const persistence = SqlitePersistence.layerFromPathWithoutMigrations(dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const error = yield* Layer.build(persistence).pipe(Effect.flip);
    assert.equal(error._tag, "DatabaseMigrationsBehindError");
    assert.include(error.message, String(newest));
    assert.include(error.message, dbPath);
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("a test's database file writes with the server's journal and sync settings", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "houston-sqlite-write-",
    });
    const settings = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return [yield* sql`PRAGMA journal_mode`, yield* sql`PRAGMA synchronous`];
    });
    const server = yield* settings.pipe(
      Effect.provide(SqlitePersistence.layerFromPath(path.join(directory, "server.sqlite"))),
    );
    const test = yield* settings.pipe(
      Effect.provide(databaseFileLayer(path.join(directory, "test.sqlite"))),
    );
    assert.deepStrictEqual(server, [[{ journal_mode: "wal" }], [{ synchronous: 1 }]]);
    assert.deepStrictEqual(test, server);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
