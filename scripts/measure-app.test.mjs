import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  buildReply,
  buildToolTurn,
  chunkReply,
  parseStreamDirective,
  parseToolsDirective,
  REPLY_BYTES,
  REPLY_END_MARK,
  streamDirective,
  toolsDirective,
} from "./measure-app/scenario.ts";
import {
  cpuMedianByQuarter,
  cpuPercentSamples,
  parseProcStat,
  powerSource,
  summarizeEventTiming,
  summarizeSamples,
  parseSmaps,
  unexplainedNodesPer1000Items,
} from "./measure-app/stats.ts";

NodeTest.test("parseProcStat reads past a process name that holds spaces and parentheses", () => {
  const fields = ["S", "41", ...Array.from({ length: 9 }, () => "0"), "250", "50", "0"];
  NodeAssert.deepEqual(parseProcStat(`7 (MainThread (x) y) ${fields.join(" ")}`), {
    pid: 7,
    ppid: 41,
    ticks: 300,
  });
  NodeAssert.equal(parseProcStat("not a stat line"), undefined);
});

const supply = (type, values = {}) => ({
  type,
  online: undefined,
  status: undefined,
  scope: undefined,
  ...values,
});

NodeTest.test("powerSource tells a laptop on mains from one on battery", () => {
  const laptop = (online, status) => [supply("Mains", { online }), supply("Battery", { status })];
  NodeAssert.equal(powerSource(laptop("1", "Charging")), "mains");
  NodeAssert.equal(powerSource(laptop("0", "Discharging")), "battery");
  // Firmware can leave `online` stale.
  NodeAssert.equal(powerSource(laptop("0", "Charging")), "mains");
  // An adapter too weak for the load is still mains.
  NodeAssert.equal(powerSource(laptop("1", "Discharging")), "mains");
});

NodeTest.test("powerSource takes any online adapter of a docked laptop", () => {
  const docked = (mains, usb) => [
    supply("Mains", { online: mains }),
    supply("USB", { online: "0", scope: "System" }),
    supply("USB", { online: usb }),
    supply("Battery", { status: "Not charging" }),
    supply("Battery", { status: "Discharging", scope: "Device" }),
  ];
  NodeAssert.equal(powerSource(docked("0", "1")), "mains");
  NodeAssert.equal(powerSource(docked("0", "2")), "mains");
  NodeAssert.equal(powerSource(docked("1", "0")), "mains");
  NodeAssert.equal(powerSource(docked("0", "0")), "battery");
});

NodeTest.test("powerSource keeps a machine with no battery on mains", () => {
  NodeAssert.equal(powerSource([]), "mains");
  const mouse = supply("Battery", { status: "Discharging", scope: "Device" });
  NodeAssert.equal(powerSource([mouse]), "mains");
  NodeAssert.equal(powerSource([mouse, supply("USB", { online: "0" })]), "mains");
});

NodeTest.test("powerSource says null when the supplies cannot be read", () => {
  NodeAssert.equal(powerSource(undefined), null);
  NodeAssert.equal(powerSource([supply(undefined), supply(undefined)]), null);
  NodeAssert.equal(powerSource([supply("Battery")]), null);
  // With no adapter to ask, the battery's status answers.
  NodeAssert.equal(powerSource([supply("Battery", { status: "Discharging" })]), "battery");
  NodeAssert.equal(powerSource([supply("Battery", { status: "Charging" })]), "mains");
  NodeAssert.equal(powerSource([supply("Battery", { status: "Full" })]), "mains");
});

NodeTest.test("cpuPercentSamples turns tick deltas into percent of one core per interval", () => {
  const samples = cpuPercentSamples([
    { atMs: 1_000, ticks: 100 },
    { atMs: 2_000, ticks: 150 },
    { atMs: 4_000, ticks: 450 },
  ]);
  NodeAssert.deepEqual(samples, [50, 150]);
});

NodeTest.test("cpuMedianByQuarter splits a short run evenly", () => {
  // 13 samples after the ramp-up second: 3, 3, 3 and 4 of them, at 10% to 40% of a core.
  const perSecond = [99, 10, 10, 10, 20, 20, 20, 30, 30, 30, 40, 40, 40, 40];
  let ticks = 0;
  const readings = [{ atMs: 0, ticks }];
  for (const [index, used] of perSecond.entries()) {
    ticks += used;
    readings.push({ atMs: (index + 1) * 1_000, ticks });
  }
  NodeAssert.deepEqual(cpuMedianByQuarter(readings), [10, 20, 30, 40]);
});

NodeTest.test("summarizeSamples interpolates the percentiles and refuses an empty run", () => {
  const values = Array.from({ length: 21 }, (_, index) => 20 - index);
  NodeAssert.deepEqual(summarizeSamples(values), { n: 21, median: 10, p95: 19, max: 20 });
  NodeAssert.throws(() => summarizeSamples([]), /no samples/u);
});

NodeTest.test("Event Timing percentiles count the keys too fast to be reported", () => {
  // 90 fast keys and 10 slow ones: over the reported ones alone the median would be 40.
  const slow = summarizeEventTiming(
    Array.from({ length: 10 }, () => 40),
    100,
  );
  NodeAssert.equal(slow.median, 16);
  NodeAssert.equal(slow.p95, 40);
  NodeAssert.equal(slow.p95AtFloor, false);
  const fast = summarizeEventTiming([24], 100);
  NodeAssert.equal(fast.p95, 16);
  NodeAssert.equal(fast.p95AtFloor, true);
  NodeAssert.equal(fast.max, 24);
  NodeAssert.throws(() => summarizeEventTiming([16, 16], 1), /2 of 1 keys/u);
});

NodeTest.test("parseSmaps names each mapping by what it holds, in MB of PSS and swap", () => {
  const mapping = (permissions, name, pss, swap) =>
    [
      `559a1000-559b2000 ${permissions} 00000000 00:00 0                  ${name}`,
      "Size:               9999 kB",
      `Pss:                ${pss} kB`,
      "Pss_Dirty:          9999 kB",
      `SwapPss:            ${swap} kB`,
      "VmFlags: rd wr",
    ].join("\n");
  const smaps = [
    mapping("rw-p", "[anon:v8]", 2048, 1024),
    mapping("r-xp", "[anon:v8]", 512, 0),
    mapping("rw-p", "[anon:v8-sandbox]", 4096, 0),
    mapping("rw-p", "[anon:v8]", 1024, 0),
    mapping("rw-p", "[anon:partition_alloc]", 1536, 0),
    mapping("r-xp", "/opt/app/electron", 1024, 0),
    mapping("rw-p", "[heap]", 256, 0),
    mapping("rw-p", "", 256, 0),
  ].join("\n");
  NodeAssert.deepEqual(parseSmaps(`${smaps}\n`), {
    domAndLayout: 4,
    javascriptAndBuffers: 4,
    compiledCode: 0.5,
    partitionAlloc: 1.5,
    files: 1,
    other: 0.5,
    total: 11.5,
  });
});

NodeTest.test(
  "unexplained nodes count only what the document does not hold, per 1,000 items",
  () => {
    const before = { nodesAlive: 3_000, nodesInDocument: 2_900 };
    // The document grew by 500 nodes, which explains 500 of the 5,500 new ones.
    const after = { nodesAlive: 8_500, nodesInDocument: 3_400 };
    NodeAssert.equal(unexplainedNodesPer1000Items(before, after, 5_000), 1_000);
    NodeAssert.equal(unexplainedNodesPer1000Items(before, before, 5_000), 0);
    NodeAssert.throws(() => unexplainedNodesPer1000Items(before, after, 0), /no items/u);
  },
);

NodeTest.test("the reply is the same 30 KB every time, split into 615 deltas", () => {
  const reply = buildReply();
  NodeAssert.equal(Buffer.byteLength(reply), REPLY_BYTES);
  NodeAssert.equal(reply, buildReply());
  NodeAssert.ok(reply.trimEnd().endsWith(REPLY_END_MARK));
  const chunks = chunkReply(reply);
  NodeAssert.equal(chunks.length, 615);
  NodeAssert.equal(chunks.join(""), reply);
});

NodeTest.test("a tool turn is the same every time and mostly commands", () => {
  const turn = buildToolTurn(400);
  NodeAssert.deepEqual(turn, buildToolTurn(400));
  const share = (kind) => turn.filter((item) => item.kind === kind).length / turn.length;
  NodeAssert.ok(share("command") > 0.45 && share("command") < 0.6);
  for (const kind of ["thought", "edit", "message"]) NodeAssert.ok(share(kind) > 0.05);
  NodeAssert.equal(parseToolsDirective(`context\n${toolsDirective(12)}`), 12);
  NodeAssert.equal(parseToolsDirective(streamDirective(1)), undefined);
  NodeAssert.equal(parseStreamDirective(toolsDirective(12)), undefined);
});

NodeTest.test("only the stream directive asks the agent for the long reply", () => {
  NodeAssert.equal(parseStreamDirective(`context\n${streamDirective(3)}`), 3);
  NodeAssert.equal(parseStreamDirective("Warm up."), undefined);
  NodeAssert.equal(parseStreamDirective(streamDirective(0)), undefined);
});

NodeTest.test(
  "the scripted agent answers over ACP, paces its stream and stops when cancelled",
  async () => {
    const marks = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-measure-test-"));
    const agent = NodeChildProcess.spawn(
      process.execPath,
      [NodeURL.fileURLToPath(new URL("./measure-app/agent.ts", import.meta.url)), marks],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    try {
      const lines = NodeReadline.createInterface({ input: agent.stdout })[Symbol.asyncIterator]();
      const next = async () => JSON.parse((await lines.next()).value);
      const send = (message) =>
        agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      const prompt = (id, sessionId, text) =>
        send({
          id,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text }] },
        });

      send({ id: 1, method: "session/new", params: { cwd: marks } });
      const { sessionId } = (await next()).result;
      prompt(2, sessionId, "Warm up.");
      NodeAssert.equal((await next()).params.update.content.text, "Ready.\n");
      NodeAssert.equal((await next()).result.stopReason, "end_turn");

      prompt(3, sessionId, streamDirective(1));
      const chunks = chunkReply(buildReply());
      for (let index = 0; index < 5; index += 1) {
        NodeAssert.equal((await next()).params.update.content.text, chunks[index]);
      }
      send({ method: "session/cancel", params: { sessionId } });
      let message = await next();
      while (message.id !== 3) message = await next();
      NodeAssert.equal(message.result.stopReason, "cancelled");
      const mark = JSON.parse(
        NodeFS.readFileSync(NodePath.join(marks, `stream-${sessionId}.json`), "utf8"),
      );
      NodeAssert.equal(mark.endedAt, undefined);
    } finally {
      agent.kill();
      NodeFS.rmSync(marks, { recursive: true, force: true });
    }
  },
);
