import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import { takeStatementTimings } from "@houston-app/shared/sqliteStatementTimings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EventLoopMonitor from "./EventLoopMonitor.ts";

const ms = (value: number) => value * 1e6;

// Node reports a stall of S as a gap of up to S + 1 s, the histogram resolution.
const stalled: EventLoopMonitor.EventLoopReadings = {
  delayMaxNs: ms(5_950),
  activeMs: 6_200,
  utilization: 0.176,
  usage: {
    userCPUTime: 310_400,
    systemCPUTime: 95_600,
    majorPageFault: 8_412,
    minorPageFault: 20_031,
    involuntaryContextSwitches: 57,
  },
  rssBytes: 1536 * 1024 * 1024,
  heapUsedBytes: 512 * 1024 * 1024,
  elapsedMs: 30_000,
  loadAverage: 219.43,
  cpuCount: 18,
};

describe("EventLoopMonitor", () => {
  it("ignores delay the loop spent idle, such as a system sleep", () => {
    const asleep: EventLoopMonitor.EventLoopReadings = {
      ...stalled,
      delayMaxNs: ms(600_000),
      activeMs: 900,
    };
    assert.isUndefined(EventLoopMonitor.stallMs(asleep));
    assert.strictEqual(EventLoopMonitor.stallMs({ ...asleep, activeMs: 600_000 }), 599_000);
  });

  // Starts the monitor with readings it is given, runs its warm-up and one tick, and returns the
  // lines it wrote to the stall log.
  const stallLogFor = (readings: ReadonlyArray<EventLoopMonitor.EventLoopReadings>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "houston-stalls-" });
      const filePath = path.join(directory, "event-loop-stalls.ndjson");
      const queue = [...readings];
      const sampler = Effect.succeed(
        Effect.sync(() => queue.shift() ?? { ...stalled, delayMaxNs: 0 }),
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          yield* Effect.yieldNow;
          yield* TestClock.adjust("30 seconds");
          yield* TestClock.adjust("30 seconds");
        }),
        EventLoopMonitor.layerWith(sampler, { filePath, maxBytes: 64 * 1024 }),
      );
      return (yield* fs.readFileString(filePath))
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

  it.effect("names the slowest statement and its span in the stall record", () =>
    Effect.gen(function* () {
      const [record, ...rest] = yield* stallLogFor([
        { ...stalled, delayMaxNs: 0 },
        {
          ...stalled,
          sqlite: {
            statements: 812,
            statementMs: 5_391.4,
            slowest: {
              label: "BEGIN IMMEDIATE",
              durationMs: 5_240.2,
              span: "test.dispatchCommand",
              traceId: "trace-1",
              spanId: "span-1",
            },
          },
        },
      ]);
      assert.deepEqual(rest, []);
      assert.equal(record?.delayMaxMs, 4_950);
      assert.equal(record?.sqliteStatements, 812);
      assert.equal(record?.sqliteStatementMs, 5_391);
      assert.equal(record?.sqliteSlowestMs, 5_240);
      assert.equal(record?.sqliteSlowestLabel, "BEGIN IMMEDIATE");
      assert.equal(record?.sqliteSlowestSpan, "test.dispatchCommand");
      assert.equal(record?.sqliteSlowestTraceId, "trace-1");
      assert.equal(record?.sqliteSlowestSpanId, "span-1");
    }),
  );

  it.effect("records a stall with no slow statement as the window's totals alone", () =>
    Effect.gen(function* () {
      const [record] = yield* stallLogFor([
        { ...stalled, delayMaxNs: 0 },
        { ...stalled, sqlite: { statements: 40, statementMs: 12.3, slowest: undefined } },
      ]);
      assert.equal(record?.sqliteStatements, 40);
      assert.equal(record?.sqliteStatementMs, 12);
      assert.notProperty(record!, "sqliteSlowestLabel");
      assert.notProperty(record!, "sqliteSlowestSpan");
    }),
  );

  it.effect("writes the same record as before when the window has no SQLite readings", () =>
    Effect.gen(function* () {
      const [record] = yield* stallLogFor([{ ...stalled, delayMaxNs: 0 }, stalled]);
      assert.equal(record?.delayMaxMs, 4_950);
      assert.isUndefined(Object.keys(record!).find((key) => key.startsWith("sqlite")));
    }),
  );

  it.effect("samples the statements the SQLite client ran since the last sample", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sample = yield* EventLoopMonitor.makeNodeSampler;
      takeStatementTimings();
      yield* sql`CREATE TABLE stall_probe(value INTEGER)`;
      yield* sql`INSERT INTO stall_probe VALUES (1)`;
      assert.isAtLeast((yield* sample).sqlite?.statements ?? 0, 2);
      assert.equal((yield* sample).sqlite?.statements, 0);
    }).pipe(Effect.scoped, Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
