import { assert, describe, it } from "@effect/vitest";

import {
  SLOW_STATEMENT_MS,
  keepSlowest,
  noteStatement,
  statementLabel,
  takeStatementTimings,
} from "./sqliteStatementTimings.ts";

describe("statementLabel", () => {
  it.each([
    ["BEGIN IMMEDIATE", "BEGIN IMMEDIATE"],
    ["begin", "BEGIN"],
    ["COMMIT", "COMMIT"],
    ["ROLLBACK TO SAVEPOINT effect_sql_1", "ROLLBACK"],
    ["INSERT INTO orchestration_events (payload) VALUES (?)", "INSERT orchestration_events"],
    ['INSERT OR REPLACE INTO main."threads" (id) VALUES (?)', "INSERT threads"],
    ["UPDATE projection_threads SET title = ? WHERE id = ?", "UPDATE projection_threads"],
    ["UPDATE OR IGNORE settings SET value = ?", "UPDATE settings"],
    ["DELETE FROM thread_history WHERE id IN (SELECT id FROM expired)", "DELETE thread_history"],
    ["SELECT id, title\n  FROM projection_threads\n WHERE id = ?", "SELECT projection_threads"],
    ["SELECT 1", "SELECT"],
    ["WITH recent AS (SELECT id FROM events) DELETE FROM events WHERE id IN recent", "WITH events"],
    ["PRAGMA wal_checkpoint(TRUNCATE)", "PRAGMA wal_checkpoint"],
    ["PRAGMA main.incremental_vacuum(32)", "PRAGMA incremental_vacuum"],
    [
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_events_thread ON events(thread_id)",
      "CREATE INDEX idx_events_thread",
    ],
    ["DROP TABLE legacy_cache", "DROP TABLE legacy_cache"],
    ["VACUUM", "VACUUM"],
    ["", "OTHER"],
    ["  -- note\nSELECT 1", "SELECT"],
  ])("labels %j as %j", (sql, label) => {
    assert.equal(statementLabel(sql), label);
  });

  it("reads the kind and table past leading comments", () => {
    assert.equal(statementLabel("-- recent rows\nSELECT id FROM notes"), "SELECT notes");
    assert.equal(statementLabel("/* projection */ /* x */\n  DELETE FROM notes"), "DELETE notes");
  });

  it("leaves out anything a statement might carry besides its kind and table", () => {
    const labels = [
      "SELECT * FROM notes WHERE body = 'my password is hunter2'",
      "INSERT INTO notes VALUES ('/home/someone/private/project')",
      "ATTACH DATABASE '/home/someone/private/other.db' AS other",
      "VACUUM INTO '/home/someone/private/copy.db'",
      "PRAGMA user_version = 41",
      "SELECT 1 FROM \"secret table name with spaces\" WHERE x = 'token'",
      `SELECT * FROM ${"a".repeat(500)}`,
      "SELECT instr(body, 'from hunter2') FROM notes",
      "SELECT 1 FROM notes WHERE body = 'unclosed from token",
    ].map(statementLabel);
    assert.deepEqual(labels.slice(0, 5), [
      "SELECT notes",
      "INSERT notes",
      "ATTACH",
      "VACUUM",
      "PRAGMA user_version",
    ]);
    assert.deepEqual(labels.slice(7), ["SELECT notes", "SELECT notes"]);
    for (const label of labels) {
      assert.notMatch(label, /hunter2|home|private|token|spaces|=|'/);
      assert.isAtMost(label.length, 80);
    }
  });
});

describe("takeStatementTimings", () => {
  it("counts every statement, keeps the slowest of those past the floor, and starts a new window", () => {
    takeStatementTimings();
    const keep = (sql: string, durationMs: number) => {
      if (noteStatement(durationMs)) {
        keepSlowest(sql, durationMs, { name: "test.span", traceId: "trace", spanId: "span" });
      }
    };
    keep("SELECT id FROM quick_reads", SLOW_STATEMENT_MS - 1);
    keep("UPDATE slow_updates SET x = ?", SLOW_STATEMENT_MS + 10);
    keep("COMMIT", SLOW_STATEMENT_MS + 3);

    assert.deepEqual(takeStatementTimings(), {
      statements: 3,
      statementMs: SLOW_STATEMENT_MS - 1 + SLOW_STATEMENT_MS + 10 + SLOW_STATEMENT_MS + 3,
      slowest: {
        label: "UPDATE slow_updates",
        durationMs: SLOW_STATEMENT_MS + 10,
        span: "test.span",
        traceId: "trace",
        spanId: "span",
      },
    });
    assert.deepEqual(takeStatementTimings(), { statements: 0, statementMs: 0, slowest: undefined });
  });

  it("keeps no slowest statement when none reaches the floor", () => {
    takeStatementTimings();
    assert.isFalse(noteStatement(SLOW_STATEMENT_MS - 0.5));
    assert.isUndefined(takeStatementTimings().slowest);
  });
});
