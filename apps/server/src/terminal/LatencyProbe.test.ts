// @effect-diagnostics nodeBuiltinImport:off -- Expected paths come from the probe's own NodePath.join.
import * as NodePath from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import { makeTerminalLatencyProbe } from "./LatencyProbe.ts";

describe("terminal latency probe", () => {
  it("writes nothing and opens no file with HOUSTON_TERMINAL_LATENCY_PROBE_DIR unset", () => {
    const append = vi.fn();
    const probe = makeTerminalLatencyProbe({ env: {}, append, now: () => 1 });
    probe.writeAccepted("thread", "terminal", 1);
    probe.outputChunk("thread", "terminal", 1);
    expect(append).not.toHaveBeenCalled();
  });

  it("appends one JSONL stamp per write and only the first chunk after it", () => {
    const lines: string[] = [];
    let clock = 100;
    const probe = makeTerminalLatencyProbe({
      env: { HOUSTON_TERMINAL_LATENCY_PROBE_DIR: "/probe" },
      append: (file, line) => {
        expect(file).toBe(NodePath.join("/probe", `server-${process.pid}.jsonl`));
        lines.push(line);
      },
      now: () => (clock += 5),
    });

    probe.outputChunk("thread-a", "terminal-1", 9);
    probe.writeAccepted("thread-a", "terminal-1", 1);
    probe.outputChunk("thread-a", "terminal-1", 2);
    probe.outputChunk("thread-a", "terminal-1", 3);
    probe.writeAccepted("thread-b", "terminal-1", 1);
    probe.outputChunk("thread-b", "terminal-1", 4);

    const records = lines.map((line) => JSON.parse(line));
    expect(records.map((record) => record.stage)).toEqual([
      "write-accepted",
      "output-chunk",
      "write-accepted",
      "output-chunk",
    ]);
    expect(records.map((record) => record.seq)).toEqual([1, 2, 3, 4]);
    expect(records.map((record) => record.epochMs)).toEqual([105, 110, 115, 120]);
    expect(records[1].bytes).toBe(2);
    expect(records[3].threadId).toBe("thread-b");
  });

  it("reads the directory once at start", () => {
    const env: NodeJS.ProcessEnv = { HOUSTON_TERMINAL_LATENCY_PROBE_DIR: "/first" };
    const files: string[] = [];
    const probe = makeTerminalLatencyProbe({ env, append: (file) => files.push(file) });
    env.HOUSTON_TERMINAL_LATENCY_PROBE_DIR = "/second";
    probe.writeAccepted("thread", "terminal", 1);
    expect(files).toEqual([NodePath.join("/first", `server-${process.pid}.jsonl`)]);
  });
});
