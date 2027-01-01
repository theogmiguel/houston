// @effect-diagnostics nodeBuiltinImport:off - the monitor reads Node's spawn channels and thread CPU, which the tests drive.
import * as NodeChildProcess from "node:child_process";
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import { takeStatementTimings } from "@houston-app/shared/sqliteStatementTimings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as EventLoopMonitor from "./EventLoopMonitor.ts";

const ms = (value: number) => value * 1e6;

// A histogram with libuv's arithmetic: its timer is due every `resolution` ms, so a block that
// starts `phase` ms after a tick is recorded as a gap of phase + block.
const histogram = vi.hoisted(() => ({ resolution: 0, max: 0 }));
vi.mock("node:perf_hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:perf_hooks")>()),
  monitorEventLoopDelay: ({ resolution }: { resolution: number }) => {
    histogram.resolution = resolution;
    return {
      get max() {
        return histogram.max;
      },
      enable: () => true,
      disable: () => true,
      reset: () => {
        histogram.max = 0;
      },
    };
  },
}));

// Node reports a stall of S as a gap of up to S plus the histogram resolution.
const stalled: EventLoopMonitor.EventLoopReadings = {
  delayMaxNs: ms(5_200),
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
    assert.strictEqual(EventLoopMonitor.stallMs({ ...asleep, activeMs: 600_000 }), 599_750);
  });

  it("logs a block that follows a late wake-up, whose wait counts as idle", () => {
    const late = { ...stalled, delayMaxNs: ms(3_674), activeMs: 3_311 };
    assert.strictEqual(EventLoopMonitor.stallMs(late), 3_424);
    assert.isUndefined(
      EventLoopMonitor.stallMs({ ...stalled, delayMaxNs: ms(3_967), activeMs: 19 }),
    );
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

  it("reads the main thread's wait for a CPU from schedstat", () => {
    assert.strictEqual(EventLoopMonitor.parseSchedstatWaitNs("1446554 480217 9\n"), 480_217);
    assert.isUndefined(EventLoopMonitor.parseSchedstatWaitNs("0 0\n"));
    assert.isUndefined(EventLoopMonitor.parseSchedstatWaitNs(""));
  });

  it.effect.runIf(NodeFS.existsSync("/proc/self/schedstat"))(
    "samples the main thread's wait where the kernel reports it",
    () =>
      Effect.gen(function* () {
        const sample = yield* EventLoopMonitor.makeNodeSampler;
        assert.isAtLeast((yield* sample).threadWaitMs ?? -1, 0);
      }).pipe(Effect.scoped),
  );

  it.effect("logs the wait for a CPU beside the active time, and omits it where unknown", () =>
    Effect.gen(function* () {
      const idle = { ...stalled, delayMaxNs: 0 };
      const [starved] = yield* stallLogFor([idle, { ...stalled, threadWaitMs: 4_321.6 }]);
      assert.equal(starved?.activeMs, 6_200);
      assert.equal(starved?.threadWaitMs, 4_322);
      const [unknown] = yield* stallLogFor([idle, stalled]);
      assert.notProperty(unknown!, "threadWaitMs");
    }),
  );

  it.effect("leaves out a block well under the threshold, whatever its phase", () =>
    Effect.gen(function* () {
      const sample = yield* EventLoopMonitor.makeNodeSampler;
      for (const phase of [0.05, 0.95]) {
        const gapMs = phase * histogram.resolution + 1_700;
        histogram.max = ms(gapMs);
        assert.isUndefined(EventLoopMonitor.stallMs({ ...(yield* sample), activeMs: gapMs }));
      }
    }).pipe(Effect.scoped),
  );

  it.effect("logs a block just over the threshold near its own length, whatever its phase", () =>
    Effect.gen(function* () {
      const sample = yield* EventLoopMonitor.makeNodeSampler;
      for (const blockMs of [2_100, 2_480, 2_900]) {
        for (const phase of [0.05, 0.35, 0.65, 0.95]) {
          const gapMs = phase * histogram.resolution + blockMs;
          histogram.max = ms(gapMs);
          const logged = EventLoopMonitor.stallMs({ ...(yield* sample), activeMs: gapMs });
          assert.isDefined(logged, `${blockMs} ms at phase ${phase}`);
          assert.approximately(logged!, blockMs, 250, `${blockMs} ms at phase ${phase}`);
        }
      }
    }).pipe(Effect.scoped),
  );

  const publishSpawn = (file: string, holdMs: number, done: "end" | "error" = "end") => {
    const options = { file, args: [file, "--token=secret-value"], envPairs: ["KEY=secret-value"] };
    NodeDiagnosticsChannel.channel("tracing:child_process.spawn:start").publish({ options });
    // Holds the thread as a launch does.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs);
    NodeDiagnosticsChannel.channel(`tracing:child_process.spawn:${done}`).publish({});
  };

  it("labels the launched executable with a fixed word", () => {
    const labels = [
      ["claude", "claude"],
      ["C:\\Users\\a\\.local\\bin\\Claude.EXE", "claude"],
      ["/home/a/.local/share/claude/versions/2.1.0", "claude"],
      ["/usr/bin/git", "git"],
      ["/usr/bin/env", "env"],
      ["C:\\Windows\\system32\\cmd.exe", "shell"],
      ["/bin/sh", "shell"],
      ["/opt/private-tool", "other"],
    ] as const;
    for (const [file, label] of labels) {
      assert.strictEqual(EventLoopMonitor.spawnLabel(file), label, file);
    }
  });

  it.effect("keeps the window's slowest spawn, a failed one included", () =>
    Effect.gen(function* () {
      const sample = yield* EventLoopMonitor.makeNodeSampler;
      publishSpawn("/usr/bin/git", 1);
      publishSpawn("/usr/local/bin/claude", 30, "error");
      publishSpawn("/bin/sh", 1);
      const { slowestSpawn } = yield* sample;
      assert.strictEqual(slowestSpawn?.label, "claude");
      assert.isAtLeast(slowestSpawn!.durationMs, 25);
      assert.isUndefined((yield* sample).slowestSpawn);
    }).pipe(Effect.scoped),
  );

  it.effect("counts the window's spawns and sums their time, starting over at each sample", () =>
    Effect.gen(function* () {
      const sample = yield* EventLoopMonitor.makeNodeSampler;
      assert.isUndefined((yield* sample).spawnTotals);
      publishSpawn("/usr/bin/git", 10);
      publishSpawn("/usr/local/bin/claude", 30, "error");
      publishSpawn("/bin/sh", 10);
      const { spawnTotals } = yield* sample;
      assert.strictEqual(spawnTotals?.count, 3);
      assert.isAtLeast(spawnTotals!.totalMs, 45);
      assert.isUndefined((yield* sample).spawnTotals);
      publishSpawn("/usr/bin/git", 1);
      assert.strictEqual((yield* sample).spawnTotals?.count, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("writes the spawn count and total beside the slowest, and neither without one", () =>
    Effect.gen(function* () {
      const idle = { ...stalled, delayMaxNs: 0 };
      const [busy] = yield* stallLogFor([
        idle,
        {
          ...stalled,
          slowestSpawn: { label: "git", durationMs: 34.6 },
          spawnTotals: { count: 204, totalMs: 4_812.6 },
        },
      ]);
      assert.equal(busy?.spawnSlowestMs, 35);
      assert.equal(busy?.spawnCount, 204);
      assert.equal(busy?.spawnTotalMs, 4_813);
      const [quiet] = yield* stallLogFor([idle, stalled]);
      assert.notProperty(quiet!, "spawnCount");
      assert.notProperty(quiet!, "spawnTotalMs");
    }),
  );

  it.effect("sees the spawns Node makes and stops listening when its scope closes", () =>
    Effect.gen(function* () {
      const start = NodeDiagnosticsChannel.channel("tracing:child_process.spawn:start");
      assert.isFalse(start.hasSubscribers);
      yield* Effect.gen(function* () {
        const sample = yield* EventLoopMonitor.makeNodeSampler;
        const child = NodeChildProcess.spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
        yield* Effect.promise(() => new Promise((resolve) => child.once("exit", resolve)));
        assert.strictEqual((yield* sample).slowestSpawn?.label, "other");
      }).pipe(Effect.scoped);
      for (const phase of ["start", "end", "error"]) {
        assert.isFalse(
          NodeDiagnosticsChannel.channel(`tracing:child_process.spawn:${phase}`).hasSubscribers,
        );
      }
    }),
  );

  it.effect("writes main thread CPU and the spawn label, never the path or arguments", () =>
    Effect.gen(function* () {
      const [record] = yield* stallLogFor([
        { ...stalled, delayMaxNs: 0 },
        {
          ...stalled,
          threadUsage: { user: 41_600, system: 9_200 },
          slowestSpawn: { label: "claude", durationMs: 4_812.6 },
        },
      ]);
      assert.equal(record?.threadCpuUserMs, 42);
      assert.equal(record?.threadCpuSystemMs, 9);
      assert.equal(record?.spawnSlowestMs, 4_813);
      assert.equal(record?.spawnSlowestLabel, "claude");
    }),
  );

  it.effect("omits main thread CPU and the spawn where the runtime cannot read them", () =>
    Effect.gen(function* () {
      const threadCpuUsage = process.threadCpuUsage;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.threadCpuUsage = threadCpuUsage;
        }),
      );
      for (const missing of [
        undefined,
        () => {
          throw new Error("ENOTSUP");
        },
      ]) {
        process.threadCpuUsage = missing as unknown as typeof threadCpuUsage;
        const sample = yield* EventLoopMonitor.makeNodeSampler;
        assert.isUndefined((yield* sample).threadUsage);
      }
      const [record] = yield* stallLogFor([{ ...stalled, delayMaxNs: 0 }, stalled]);
      assert.isUndefined(
        Object.keys(record!).find((key) => key.startsWith("thread") || key.startsWith("spawn")),
      );
    }).pipe(Effect.scoped),
  );
});
