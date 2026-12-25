// @effect-diagnostics nodeBuiltinImport:off - exercises the synchronous reader against real files.
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServerConfig from "../../config.ts";
import { ownedAgentSlice } from "../../process/agentScope.ts";
import {
  machineReading,
  make,
  makeProcReader,
  parseMeminfo,
  parseThreadIdFromEnviron,
  parseVmRssBytes,
  ProcReader,
  readLinuxMachine,
  readLinuxProcesses,
  sumThreadProcesses,
} from "./ThreadMemory.ts";

const KIB = 1024;

function procStat(pid: number, ppid: number, startTime: number): string {
  const fields = [
    "S",
    String(ppid),
    "1",
    "1",
    "0",
    "-1",
    "4194560",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    String(startTime),
  ];
  return `${pid} (agent) ${fields.join(" ")}\n`;
}

function status(rssKib: number): string {
  return `Name:\tagent\nVmRSS:\t  ${rssKib} kB\n`;
}

function fakeProc(files: Readonly<Record<string, string>>, entries: () => ReadonlyArray<string>) {
  return {
    list: entries,
    read: (path: string) => {
      const contents = files[path];
      return contents === undefined ? null : Buffer.from(contents);
    },
  };
}

function fakeFs(files: Readonly<Record<string, string>>) {
  return FileSystem.makeNoop({
    readFileString: (path) => {
      const contents = files[path];
      return contents === undefined
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: path,
            }),
          )
        : Effect.succeed(contents);
    },
  });
}

describe("memory parsing", () => {
  it("reads MemTotal and MemAvailable from /proc/meminfo", () => {
    expect(
      parseMeminfo("MemTotal:       31457280 kB\nMemFree: 10 kB\nMemAvailable:   14680064 kB\n"),
    ).toEqual({ totalBytes: 30 * 1_048_576 * KIB, availableBytes: 14 * 1_048_576 * KIB });
  });

  it("rejects meminfo without both figures", () => {
    expect(parseMeminfo("MemTotal: 10 kB\n")).toBeNull();
  });

  it("reads VmRSS and the thread marker", () => {
    expect(parseVmRssBytes("Name:\tcodex\nVmRSS:\t  2048 kB\n")).toBe(2_048 * KIB);
    expect(
      parseThreadIdFromEnviron(Buffer.from("PATH=/usr/bin\0HOUSTON_THREAD_ID=thread:a\0")),
    ).toBe("thread:a");
    expect(
      parseThreadIdFromEnviron(Buffer.from("X_HOUSTON_THREAD_ID=no\0HOUSTON_THREAD_ID=\0")),
    ).toBeNull();
    expect(parseThreadIdFromEnviron(Buffer.from("PATH=/usr/bin\0"))).toBeNull();
  });

  it("keeps available memory inside the total and rounds the percentage", () => {
    expect(machineReading(30 * 1_048_576 * KIB, 16.2 * 1_048_576 * KIB)).toEqual({
      totalBytes: 30 * 1_048_576 * KIB,
      availableBytes: Math.floor(16.2 * 1_048_576 * KIB),
      usedBytes: 30 * 1_048_576 * KIB - Math.floor(16.2 * 1_048_576 * KIB),
      leftPercent: 54,
    });
  });
});

describe("sumThreadProcesses", () => {
  const processes = [
    { pid: 10, ppid: 1, startTime: 1, residentBytes: 100, threadId: "thread:root" },
    { pid: 11, ppid: 10, startTime: 2, residentBytes: 50, threadId: null },
    { pid: 12, ppid: 1, startTime: 3, residentBytes: 200, threadId: "thread:sub" },
    { pid: 13, ppid: 12, startTime: 4, residentBytes: 25, threadId: null },
    { pid: 14, ppid: 1, startTime: 5, residentBytes: 1_000, threadId: "thread:other" },
  ];

  it("sums the thread tree and each sub-agent tree once", () => {
    expect(sumThreadProcesses(processes, ["thread:root", "thread:sub"])).toEqual({
      residentBytes: 375,
      subagentCount: 1,
    });
  });

  it("counts a shared process once, for the nearest thread that owns it", () => {
    expect(sumThreadProcesses(processes, ["thread:root"])).toEqual({
      residentBytes: 150,
      subagentCount: 0,
    });
    expect(sumThreadProcesses(processes, ["thread:sub"])).toEqual({
      residentBytes: 225,
      subagentCount: 0,
    });
  });

  it("returns null when no process carries a requested thread marker", () => {
    expect(sumThreadProcesses(processes, ["thread:missing"])).toBeNull();
  });
});

describe("readLinuxProcesses", () => {
  it.effect("reads the server's descendants with their RSS and thread markers", () =>
    Effect.gen(function* () {
      const proc = fakeProc(
        {
          "/proc/1/stat": procStat(1, 0, 100),
          "/proc/10/stat": procStat(10, 1, 200),
          "/proc/10/status": status(1_000),
          "/proc/10/environ": "PATH=/usr/bin\0HOUSTON_THREAD_ID=thread:root\0",
          "/proc/11/stat": procStat(11, 10, 300),
          "/proc/11/status": status(500),
          "/proc/11/environ": "PATH=/usr/bin\0",
          "/proc/12/stat": procStat(12, 1, 400),
          "/proc/12/status": status(2_000),
          "/proc/12/environ": "HOUSTON_THREAD_ID=thread:sub\0",
          "/proc/13/stat": procStat(13, 1, 500),
          "/proc/13/status": status(4_000),
          "/proc/13/environ": "HOUSTON_THREAD_ID=thread:other\0",
        },
        () => ["self", "1", "10", "11", "12", "13"],
      );

      const processes = yield* readLinuxProcesses(proc, 1, new Map());

      expect(processes?.map((process) => process.pid).toSorted((a, b) => a - b)).toEqual([
        10, 11, 12, 13,
      ]);
      expect(sumThreadProcesses(processes ?? [], ["thread:root", "thread:sub"])).toEqual({
        residentBytes: 3_500 * KIB,
        subagentCount: 1,
      });
    }),
  );

  it.effect("forgets processes that are gone and rereads a reused PID", () =>
    Effect.gen(function* () {
      const files: Record<string, string> = {
        "/proc/10/stat": procStat(10, 1, 200),
        "/proc/10/status": status(1_000),
        "/proc/10/environ": "HOUSTON_THREAD_ID=thread:a\0",
        "/proc/11/stat": procStat(11, 1, 300),
        "/proc/11/status": status(500),
        "/proc/11/environ": "HOUSTON_THREAD_ID=thread:a\0",
      };
      let entries = ["10", "11"];
      const proc = fakeProc(files, () => entries);
      const cache = new Map();
      yield* readLinuxProcesses(proc, 1, cache);

      entries = ["10"];
      files["/proc/10/stat"] = procStat(10, 1, 900);
      files["/proc/10/environ"] = "HOUSTON_THREAD_ID=thread:b\0";
      const processes = yield* readLinuxProcesses(proc, 1, cache);

      expect(processes?.map((process) => process.threadId)).toEqual(["thread:b"]);
      expect([...cache]).toEqual([[10, { startTime: 900, threadId: "thread:b" }]]);
    }),
  );

  it.effect("reports an unreadable process table instead of an empty thread", () =>
    Effect.gen(function* () {
      const proc = { list: () => null, read: () => null };
      expect(yield* readLinuxProcesses(proc, process.pid, new Map())).toBeNull();
    }),
  );
});

describe("makeProcReader", () => {
  it("reads a file longer than its buffer whole", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-proc-"));
    try {
      const file = NodePath.join(directory, "environ");
      const contents = `A=${"a".repeat(20_000)}\0HOUSTON_THREAD_ID=thread:long\0`;
      NodeFS.writeFileSync(file, contents);
      const reader = makeProcReader();

      expect(reader.read(file)?.toString("utf8")).toBe(contents);
      expect(reader.read(NodePath.join(directory, "missing"))).toBeNull();
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("watch", () => {
  it.effect("reads the process table once per interval however many subscribers watch", () =>
    Effect.gen(function* () {
      let scans = 0;
      const memory = yield* make().pipe(
        Effect.provideService(FileSystem.FileSystem, fakeFs({})),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(ServerConfig.ServerConfig, {
          stateDir: "/tmp/houston-thread-memory-test",
        } as ServerConfig.ServerConfig["Service"]),
        Effect.provideService(ProcReader, {
          list: () => {
            scans++;
            return [];
          },
          read: () => null,
        }),
      );
      const subscribe = memory
        .watch(Effect.succeed([ThreadId.make("thread:a")]))
        .pipe(Stream.runDrain, Effect.forkChild);

      const first = yield* subscribe;
      const second = yield* subscribe;
      yield* TestClock.adjust("10 seconds");
      expect(scans).toBe(3);

      yield* Fiber.interrupt(first);
      yield* Fiber.interrupt(second);
      yield* TestClock.adjust("30 seconds");
      expect(scans).toBe(3);

      const third = yield* subscribe;
      yield* TestClock.adjust("1 second");
      expect(scans).toBe(4);
      yield* Fiber.interrupt(third);
    }),
  );
});

describe("readLinuxMachine", () => {
  const stateDir = "/tmp/houston-thread-memory-test";
  const slice = ownedAgentSlice(stateDir);
  const gib = 1_048_576 * KIB;

  it.effect("honours the agents' cgroup limit", () =>
    Effect.gen(function* () {
      const fs = fakeFs({
        "/proc/meminfo": `MemTotal: ${32 * 1_048_576} kB\nMemAvailable: ${20 * 1_048_576} kB\n`,
        [`/sys/fs/cgroup/app-houston.slice/${slice}/memory.max`]: String(24 * gib),
        [`/sys/fs/cgroup/app-houston.slice/${slice}/memory.current`]: String(6 * gib),
      });

      const machine = yield* readLinuxMachine(fs, stateDir);

      expect(machine).toEqual({
        totalBytes: 24 * gib,
        availableBytes: 18 * gib,
        usedBytes: 6 * gib,
        leftPercent: 75,
      });
    }),
  );

  it.effect("falls back to host memory when the cgroup limit is unreadable", () =>
    Effect.gen(function* () {
      const fs = fakeFs({
        "/proc/meminfo": `MemTotal: ${32 * 1_048_576} kB\nMemAvailable: ${20 * 1_048_576} kB\n`,
      });

      const machine = yield* readLinuxMachine(fs, stateDir);

      expect(machine).toEqual({
        totalBytes: 32 * gib,
        availableBytes: 20 * gib,
        usedBytes: 12 * gib,
        leftPercent: 63,
      });
    }),
  );

  it.effect("returns null when /proc/meminfo is unreadable", () =>
    Effect.gen(function* () {
      expect(yield* readLinuxMachine(fakeFs({}), stateDir)).toBeNull();
    }),
  );
});
