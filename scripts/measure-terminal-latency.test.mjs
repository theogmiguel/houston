#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import * as NodeVM from "node:vm";

import {
  KEY_PHASE_SEED,
  MAX_LOAD_SPLITS,
  MAX_TERMINALS_PER_GROUP,
  createSeededRandom,
  displayRefusal,
  flagValue,
  keyPhaseDelayMs,
  lineResetFor,
  loadProgramInvocation,
  measuredSurfaceStampFilter,
  mergeSegmentStamps,
  pairServerStamps,
  parseLoadThreads,
  parseShellFlag,
  pathInside,
  resetProgramForDefaultShell,
  rootRefusal,
  keyringRefusal,
  shellCommand,
  summarizeLatency,
  summarizeSegments,
} from "./measure-terminal-latency/helpers.ts";
import { pixelDiffSource } from "./measure-terminal-latency/recorder.ts";
import { summarize } from "../apps/server/scripts/db-load/stats.ts";

const cell = (...values) => new Uint8ClampedArray(values);

// The recorder's injected source, not a second copy: the test runs exactly what the page runs.
const pixelDiff = NodeVM.runInNewContext(`${pixelDiffSource}\n({ same, bothChanged });`);

NodeTest.test("recorder pixel diff: only the cursor block toggling is not paint", () => {
  // Cursor visible -> hidden in the cursor cell; the cell to its right is unchanged.
  const before = [cell(255, 255, 255, 255), cell(0, 0, 0, 255)];
  const after = [cell(0, 0, 0, 255), cell(0, 0, 0, 255)];
  NodeAssert.equal(pixelDiff.bothChanged(before, after), false);
});

NodeTest.test("recorder pixel diff: echoed glyph plus moved cursor is paint", () => {
  const before = [cell(255, 255, 255, 255), cell(0, 0, 0, 255)];
  const after = [cell(10, 20, 30, 255), cell(255, 255, 255, 255)];
  NodeAssert.equal(pixelDiff.bothChanged(before, after), true);
});

NodeTest.test("recorder pixel diff: identical reads and short reads are not paint", () => {
  const same = [cell(1, 2, 3, 4), cell(5, 6, 7, 8)];
  NodeAssert.equal(
    pixelDiff.bothChanged(
      same,
      same.map((read) => new Uint8ClampedArray(read)),
    ),
    false,
  );
  NodeAssert.equal(pixelDiff.bothChanged([cell(1)], [cell(2), cell(3)]), false);
  NodeAssert.equal(pixelDiff.bothChanged([], []), false);
});

NodeTest.test("drawer command: PowerShell gets the call operator, POSIX does not", () => {
  const windows = shellCommand({
    platform: "win32",
    executable: "C:\\Program Files\\nodejs\\node.exe",
    args: ["C:\\Users\\me\\run\\echo-program.cjs"],
  });
  NodeAssert.equal(
    windows,
    "& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Users\\me\\run\\echo-program.cjs'",
  );
  const linux = shellCommand({
    platform: "linux",
    executable: "/usr/bin/node",
    args: ["/tmp/run/echo-program.cjs"],
  });
  NodeAssert.equal(linux, "'/usr/bin/node' '/tmp/run/echo-program.cjs'");
  // A quote in a path stays one word on each shell.
  NodeAssert.equal(
    shellCommand({ platform: "linux", executable: "/bin/node", args: ["/tmp/it's.cjs"] }),
    "'/bin/node' '/tmp/it'\\''s.cjs'",
  );
  // A single quote is doubled inside PowerShell's literal single-quoted string, so `$`
  // and backticks in a path never expand.
  NodeAssert.equal(
    shellCommand({ platform: "win32", executable: "C:\\node.exe", args: ["C:\\it's$1`.cjs"] }),
    "& 'C:\\node.exe' 'C:\\it''s$1`.cjs'",
  );
});

NodeTest.test("key phase: one seed replays the delays, each inside the frame period", () => {
  const first = createSeededRandom(KEY_PHASE_SEED);
  const second = createSeededRandom(KEY_PHASE_SEED);
  const one = Array.from({ length: 8 }, () => keyPhaseDelayMs(first, 16.7));
  const two = Array.from({ length: 8 }, () => keyPhaseDelayMs(second, 16.7));
  NodeAssert.deepEqual(one, two);
  const other = createSeededRandom(KEY_PHASE_SEED + 1);
  NodeAssert.notDeepEqual(
    one,
    Array.from({ length: 8 }, () => keyPhaseDelayMs(other, 16.7)),
  );
  for (const delay of one) {
    NodeAssert.ok(delay >= 0 && delay < 16.7, String(delay));
  }
  // A missing or nonsensical frame period falls back to 60 Hz instead of a zero delay.
  const fallback = createSeededRandom(1);
  const delay = keyPhaseDelayMs(fallback, Number.NaN);
  NodeAssert.ok(delay >= 0 && delay < 1000 / 60);
});

NodeTest.test(
  "measured surface filter: a missing id refuses instead of accepting every stamp",
  () => {
    NodeAssert.throws(() => measuredSurfaceStampFilter(undefined), /latencySurfaceId/u);
    const keep = measuredSurfaceStampFilter(7);
    NodeAssert.equal(keep(stamp("renderer", "write", 1, 100, 7)), true);
    NodeAssert.equal(keep(stamp("renderer", "write", 2, 100, 8)), false);
    NodeAssert.equal(keep(stamp("server", "write-accepted", 1, 100)), false);
  },
);

NodeTest.test(
  "display refusal: Linux needs a display, Windows does not, others refuse by name",
  () => {
    NodeAssert.match(displayRefusal({ platform: "linux" }), /no DISPLAY or WAYLAND_DISPLAY/u);
    NodeAssert.equal(
      displayRefusal({ platform: "linux", display: ":0", waylandDisplay: undefined }),
      undefined,
    );
    NodeAssert.equal(
      displayRefusal({ platform: "linux", display: undefined, waylandDisplay: "wayland-0" }),
      undefined,
    );
    NodeAssert.equal(displayRefusal({ platform: "win32" }), undefined);
    NodeAssert.match(displayRefusal({ platform: "darwin", display: ":0" }), /darwin/u);
  },
);

NodeTest.test("flag values: a flag last or followed by another flag refuses by name", () => {
  NodeAssert.deepEqual(flagValue(["--keys", "100"], "keys"), { ok: true, value: "100" });
  NodeAssert.deepEqual(flagValue([], "keys"), { ok: true, value: undefined });
  const missing = flagValue(["--keys"], "keys");
  NodeAssert.equal(missing.ok, false);
  NodeAssert.match(missing.message, /--keys expects a value/u);
  const followed = flagValue(["--shell", "--segments"], "shell");
  NodeAssert.equal(followed.ok, false);
  NodeAssert.match(followed.message, /--shell expects a value/u);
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

const stamp = (source, stage, seq, epochMs, surfaceId) => ({
  source,
  stage,
  seq,
  epochMs,
  ...(surfaceId === undefined ? {} : { surfaceId }),
});
const paint = (seq, epochMs, readEpochMs = epochMs) => ({ seq, epochMs, readEpochMs });

NodeTest.test("segment merge: a complete keystroke yields the four segments", () => {
  const merged = mergeSegmentStamps(
    [
      stamp("renderer", "keydown-encode", 1, 100),
      stamp("server", "write-accepted", 1, 104),
      stamp("server", "output-chunk", 1, 110),
      stamp("renderer", "write", 1, 113),
    ],
    [paint(1, 121, 125)],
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
      coreWriteToPaintUpperBoundMs: 12,
    },
  ]);
  const summary = summarizeSegments(merged);
  NodeAssert.equal(summary.completeRows, 1);
  NodeAssert.equal(summary.keydownToWriteAccepted.p50, 4);
  NodeAssert.equal(summary.writeAcceptedToOutput.p50, 6);
  NodeAssert.equal(summary.outputToCoreWrite.p50, 3);
  NodeAssert.equal(summary.coreWriteToPaint.p50, 8);
  NodeAssert.equal(summary.coreWriteToPaintUpperBound.p50, 12);
});

NodeTest.test("segment merge: missing stamps are counted, never dropped or misattributed", () => {
  const merged = mergeSegmentStamps(
    [
      stamp("renderer", "keydown-encode", 2, 200),
      stamp("server", "write-accepted", 2, 205),
      // no output-chunk and no core write
    ],
    [paint(2, 230)],
  );
  NodeAssert.equal(merged.incomplete, 1);
  NodeAssert.equal(merged.rows.length, 1);
  NodeAssert.equal(merged.rows[0].keydownToWriteAcceptedMs, 5);
  NodeAssert.equal(merged.rows[0].writeAcceptedToOutputMs, null);
  NodeAssert.equal(merged.rows[0].coreWriteToPaintMs, null);
  NodeAssert.equal(merged.rows[0].coreWriteToPaintUpperBoundMs, null);
  // S2.3: an incomplete keystroke is excluded from segment percentiles.
  const summary = summarizeSegments(merged);
  NodeAssert.equal(summary.completeRows, 0);
  NodeAssert.equal(summary.keydownToWriteAccepted.n, 0);
});

NodeTest.test("segment merge: out-of-order stamps are named", () => {
  const merged = mergeSegmentStamps(
    [
      stamp("renderer", "keydown-encode", 3, 300),
      stamp("server", "write-accepted", 3, 290),
      stamp("server", "output-chunk", 3, 310),
      stamp("renderer", "write", 3, 320),
    ],
    [paint(3, 330, 336)],
  );
  NodeAssert.equal(merged.rows[0].coreWriteToPaintUpperBoundMs, 16);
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

NodeTest.test("server stamps pair once per stage, so two keys keep both stages", () => {
  const keys = [
    { seq: 1, epochMs: 100 },
    { seq: 2, epochMs: 200 },
  ];
  // Two sequential keys: each produces a write-accepted and an output-chunk stamp.
  const pairing = pairServerStamps(
    [
      stamp("server", "write-accepted", 0, 105),
      stamp("server", "output-chunk", 0, 110),
      stamp("server", "write-accepted", 0, 210),
      stamp("server", "output-chunk", 0, 220),
    ],
    keys,
  );
  NodeAssert.deepEqual(
    pairing.paired.map((entry) => [entry.stage, entry.seq]),
    [
      ["write-accepted", 1],
      ["output-chunk", 1],
      ["write-accepted", 2],
      ["output-chunk", 2],
    ],
  );
  NodeAssert.equal(pairing.unpaired.length, 0);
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
