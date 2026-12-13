#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  MAX_LOAD_SPLITS,
  MAX_TERMINALS_PER_GROUP,
  bothWatchedCellsChanged,
  changedWatchedCells,
  consumeEcho,
  lineResetFor,
  loadProgramInvocation,
  meanFrameInterval,
  mergeSegmentStamps,
  pairServerStamps,
  parseLoadThreads,
  parseShellFlag,
  pathInside,
  resetProgramForDefaultShell,
  rootRefusal,
  keyringRefusal,
  summarizeLatency,
} from "./measure-terminal-latency/helpers.ts";
import { summarize } from "../apps/server/scripts/db-load/stats.ts";

const cell = (...values) => new Uint8ClampedArray(values);

NodeTest.test("two-cell diff: only the cursor block toggling is not paint", () => {
  // Cursor visible -> hidden in the cursor cell; the cell to its right is unchanged.
  const before = [cell(255, 255, 255, 255), cell(0, 0, 0, 255)];
  const after = [cell(0, 0, 0, 255), cell(0, 0, 0, 255)];
  NodeAssert.deepEqual(changedWatchedCells(before, after), [true, false]);
  NodeAssert.equal(bothWatchedCellsChanged(before, after), false);
});

NodeTest.test("two-cell diff: echoed glyph plus moved cursor is paint", () => {
  const before = [cell(255, 255, 255, 255), cell(0, 0, 0, 255)];
  const after = [cell(10, 20, 30, 255), cell(255, 255, 255, 255)];
  NodeAssert.deepEqual(changedWatchedCells(before, after), [true, true]);
  NodeAssert.equal(bothWatchedCellsChanged(before, after), true);
});

NodeTest.test("two-cell diff: identical reads and short reads are not paint", () => {
  const same = [cell(1, 2, 3, 4), cell(5, 6, 7, 8)];
  NodeAssert.equal(
    bothWatchedCellsChanged(
      same,
      same.map((read) => new Uint8ClampedArray(read)),
    ),
    false,
  );
  NodeAssert.equal(bothWatchedCellsChanged([cell(1)], [cell(2), cell(3)]), false);
  NodeAssert.equal(bothWatchedCellsChanged([], []), false);
});

NodeTest.test("FIFO echo accounting completes keystrokes in write order", () => {
  const pending = [
    { seq: 1, text: "ab" },
    { seq: 2, text: "c" },
  ];
  const first = consumeEcho(pending, "a");
  NodeAssert.deepEqual(first.completed, []);
  NodeAssert.deepEqual(first.pending, [
    { seq: 1, text: "b" },
    { seq: 2, text: "c" },
  ]);
  const second = consumeEcho(first.pending, "bc");
  NodeAssert.deepEqual(second.completed, [1, 2]);
  NodeAssert.deepEqual(second.pending, []);
});

NodeTest.test("FIFO echo accounting keeps a mismatched stream pending", () => {
  const result = consumeEcho([{ seq: 7, text: "x" }], "y");
  NodeAssert.deepEqual(result.completed, []);
  NodeAssert.deepEqual(result.pending, [{ seq: 7, text: "x" }]);
  const unmatchedTail = consumeEcho([{ seq: 8, text: "a" }], "ab");
  NodeAssert.deepEqual(unmatchedTail.completed, [8]);
  NodeAssert.deepEqual(unmatchedTail.pending, []);
});

NodeTest.test(
  "line reset: the echo program waits for column 0, shells for the prompt column",
  () => {
    const echo = lineResetFor("echo");
    NodeAssert.equal(echo.control, true);
    NodeAssert.equal(echo.waitColumn, 0);
    const bash = lineResetFor("bash");
    NodeAssert.equal(bash.control, true);
    NodeAssert.equal(bash.waitColumn, "prompt");
    const powershell = lineResetFor("powershell");
    NodeAssert.equal(powershell.key, "Escape");
    NodeAssert.equal(powershell.control, false);
    NodeAssert.equal(powershell.waitColumn, "prompt");
  },
);

NodeTest.test("default shell: bash and PowerShell resolve, anything else refuses", () => {
  NodeAssert.equal(resetProgramForDefaultShell("bash"), "bash");
  NodeAssert.equal(resetProgramForDefaultShell("/bin/bash"), "bash");
  NodeAssert.equal(resetProgramForDefaultShell("pwsh"), "powershell");
  NodeAssert.equal(
    resetProgramForDefaultShell("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
    "powershell",
  );
  NodeAssert.equal(resetProgramForDefaultShell("zsh"), undefined);
  NodeAssert.equal(resetProgramForDefaultShell("cmd"), undefined);
});

NodeTest.test(
  "load splits: default and maximum are 3, above refuses naming limit and value",
  () => {
    NodeAssert.equal(MAX_TERMINALS_PER_GROUP, 4);
    NodeAssert.equal(MAX_LOAD_SPLITS, 3);
    NodeAssert.deepEqual(parseLoadThreads(undefined), { ok: true, value: 3 });
    NodeAssert.deepEqual(parseLoadThreads("3"), { ok: true, value: 3 });
    NodeAssert.deepEqual(parseLoadThreads("1"), { ok: true, value: 1 });
    const refused = parseLoadThreads("4");
    NodeAssert.equal(refused.ok, false);
    NodeAssert.match(refused.message, /--load-threads 4/u);
    NodeAssert.match(refused.message, /at most 3 load splits/u);
    NodeAssert.match(refused.message, /MAX_TERMINALS_PER_GROUP = 4/u);
    for (const raw of ["0", "-1", "2.5", "abc"]) {
      const result = parseLoadThreads(raw);
      NodeAssert.equal(result.ok, false, raw);
      NodeAssert.match(result.message, new RegExp(`"${raw}"`, "u"));
    }
  },
);

NodeTest.test("load program: one Node invocation, never a platform shell loop", () => {
  const invocation = loadProgramInvocation({
    nodePath: "/usr/bin/node",
    scriptPath: "/tmp/load.cjs",
    summaryPath: "/tmp/load.json",
  });
  NodeAssert.equal(invocation.executable, "/usr/bin/node");
  NodeAssert.deepEqual(invocation.args, [
    "/tmp/load.cjs",
    "--interval-ms",
    "10",
    "--summary",
    "/tmp/load.json",
  ]);
  const windows = loadProgramInvocation({
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    scriptPath: "C:\\load.cjs",
    summaryPath: "C:\\load.json",
  });
  NodeAssert.equal(windows.executable, "C:\\Program Files\\nodejs\\node.exe");
  for (const name of ["bash", "powershell", "pwsh", "cmd"]) {
    NodeAssert.ok(![invocation.executable, ...invocation.args].join(" ").includes(name));
  }
});

NodeTest.test("summary reuses apps/server/scripts/db-load/stats.ts percentiles", () => {
  const samples = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5];
  const expected = summarize(samples);
  const actual = summarizeLatency(samples, 2);
  NodeAssert.equal(actual.n, samples.length);
  NodeAssert.equal(actual.misses, 2);
  NodeAssert.equal(actual.p50, Math.round(expected.p50 * 100) / 100);
  NodeAssert.equal(actual.p95, Math.round(expected.p95 * 100) / 100);
});

NodeTest.test("mean frame interval from rAF timestamps", () => {
  NodeAssert.equal(meanFrameInterval([]), undefined);
  NodeAssert.equal(meanFrameInterval([10]), undefined);
  NodeAssert.equal(meanFrameInterval([0, 16, 33, 51]), 17);
});

const stamp = (source, stage, seq, epochMs) => ({ source, stage, seq, epochMs });

NodeTest.test("segment merge: a complete keystroke yields the four segments", () => {
  const merged = mergeSegmentStamps(
    [
      stamp("renderer", "keydown-encode", 1, 100),
      stamp("server", "write-accepted", 1, 104),
      stamp("server", "output-chunk", 1, 110),
      stamp("renderer", "write", 1, 113),
    ],
    [{ seq: 1, epochMs: 121 }],
  );
  NodeAssert.equal(merged.incomplete, 0);
  NodeAssert.deepEqual(merged.outOfOrder, []);
  NodeAssert.deepEqual(merged.rows, [
    {
      seq: 1,
      keydownToWriteAcceptedMs: 4,
      writeAcceptedToOutputMs: 6,
      outputToCoreWriteMs: 3,
      coreWriteToPaintMs: 8,
    },
  ]);
});

NodeTest.test("segment merge: missing stamps are counted, never dropped or misattributed", () => {
  const merged = mergeSegmentStamps(
    [
      stamp("renderer", "keydown-encode", 2, 200),
      stamp("server", "write-accepted", 2, 205),
      // no output-chunk and no core write
    ],
    [{ seq: 2, epochMs: 230 }],
  );
  NodeAssert.equal(merged.incomplete, 1);
  NodeAssert.equal(merged.rows.length, 1);
  NodeAssert.equal(merged.rows[0].keydownToWriteAcceptedMs, 5);
  NodeAssert.equal(merged.rows[0].writeAcceptedToOutputMs, null);
  NodeAssert.equal(merged.rows[0].coreWriteToPaintMs, null);
});

NodeTest.test("segment merge: out-of-order stamps are named", () => {
  const merged = mergeSegmentStamps(
    [
      stamp("renderer", "keydown-encode", 3, 300),
      stamp("server", "write-accepted", 3, 290),
      stamp("server", "output-chunk", 3, 310),
      stamp("renderer", "write", 3, 320),
    ],
    [{ seq: 3, epochMs: 330 }],
  );
  NodeAssert.equal(merged.incomplete, 0);
  NodeAssert.equal(merged.outOfOrder.length, 1);
  NodeAssert.match(merged.outOfOrder[0], /server:write-accepted seq 3/u);
  NodeAssert.match(merged.outOfOrder[0], /before renderer:keydown-encode/u);
});

NodeTest.test("server stamps pair with the keydown that precedes them, FIFO", () => {
  const keys = [
    { seq: 1, epochMs: 100 },
    { seq: 2, epochMs: 200 },
  ];
  const pairing = pairServerStamps(
    [
      stamp("server", "write-accepted", 0, 105),
      stamp("server", "write-accepted", 0, 210),
      stamp("server", "output-chunk", 0, 50),
    ],
    keys,
  );
  NodeAssert.deepEqual(
    pairing.paired.map((entry) => [entry.stage, entry.seq]),
    [
      ["write-accepted", 1],
      ["write-accepted", 2],
    ],
  );
  NodeAssert.deepEqual(
    pairing.unpaired.map((entry) => [entry.stage, entry.epochMs]),
    [["output-chunk", 50]],
  );
  const beyond = pairServerStamps([stamp("server", "output-chunk", 0, 1500)], keys, 1000);
  NodeAssert.equal(beyond.paired.length, 0);
  NodeAssert.equal(beyond.unpaired.length, 1);
});

NodeTest.test("root refusal names an installed-channel path", () => {
  const home = "/home/user/.houston";
  NodeAssert.equal(pathInside(home, "/home/user/.houston/v2"), true);
  NodeAssert.equal(pathInside(home, "/home/user/.houstonish"), false);
  NodeAssert.match(rootRefusal("/home/user/.houston/v2/scratch", home), /installed channel/u);
  NodeAssert.equal(rootRefusal("/tmp/houston-latency-123", home), undefined);
});

NodeTest.test("keyring refusal applies to Linux desktop mode only", () => {
  NodeAssert.match(
    keyringRefusal({ platform: "linux", testKeyring: false, busAddress: true }),
    /with-test-keyring\.sh/u,
  );
  NodeAssert.match(
    keyringRefusal({ platform: "linux", testKeyring: true, busAddress: false }),
    /with-test-keyring\.sh/u,
  );
  NodeAssert.equal(
    keyringRefusal({ platform: "linux", testKeyring: true, busAddress: true }),
    undefined,
  );
  NodeAssert.equal(
    keyringRefusal({ platform: "win32", testKeyring: false, busAddress: false }),
    undefined,
  );
});

NodeTest.test("shell flag accepts only the labelled default scenario", () => {
  NodeAssert.deepEqual(parseShellFlag(undefined), { ok: true, value: "echo" });
  NodeAssert.deepEqual(parseShellFlag("default"), { ok: true, value: "default" });
  const refused = parseShellFlag("zsh");
  NodeAssert.equal(refused.ok, false);
  NodeAssert.match(refused.message, /"zsh"/u);
});
