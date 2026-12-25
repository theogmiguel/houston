#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Standalone Node script.
/**
 * App-level performance gates on the built app, on a throwaway root with a scripted provider:
 * renderer CPU while a reply streams (p2), typing latency during it (p3), server CPU under
 * four streams (p4), opening a long thread (p5) and what work in off-screen chats leaves in
 * memory (p7). See `--help`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

import {
  addProject,
  childPids,
  cleanup,
  cli,
  createRoot,
  desktopRefusal,
  dismissLayoutTour,
  launchDesktop,
  readJson,
  readPowerSupplies,
  readProcStat,
  repoRoot,
  sampleCpu,
  sendMessage,
  serverEntry,
  startServer,
  startThread,
  wait,
  waitFor,
  waitForRuntime,
  windowState,
  type Desktop,
  type Root,
} from "./measure-app/app.ts";
import {
  anyMessageShown,
  clearThreadCache,
  documentCounts,
  hiddenChatsDrawn,
  keyRecorder,
  openRecorder,
} from "./measure-app/page.ts";
import {
  buildReply,
  chunkReply,
  DELTAS_PER_SECOND,
  REPLY_END_MARK,
  ITEMS_PER_SECOND,
  streamDirective,
  toolsDirective,
} from "./measure-app/scenario.ts";
import {
  cpuMedianByQuarter,
  cpuPercentSamples,
  powerSource,
  summarizeEventTiming,
  summarizeSamples,
  parseSmaps,
  unexplainedNodesPer1000Items,
  type TickReading,
} from "./measure-app/stats.ts";

const HELP = `usage: node scripts/measure-app.ts <p2|p3|p4|p5|p7> [options]

  p2  renderer CPU while one reply streams            (desktop)
  p3  typing latency in the composer while it streams (desktop)
  p4  server CPU with four scripted streams           (server only)
  p5  opening a long thread, click to first paint     (desktop)
  p7  memory left by agents working in hidden chats   (desktop)

  --out FILE     also write the JSON report to FILE
  --replies N    30 KB replies per stream, about 31 s each (p2, p3: 1; p4: 2)
  --items N      one turn of N commands, edits, reasoning and messages at 4 a second, instead
                 of the reply (p2, p3, p4): how agents really work, and it shows whether a
                 long turn gets slower (a long one has over 1,000 items)
                 p7: the items streamed into each of its five hidden chats (1000)
  --samples N    opens to time, cold and again warm (p5: 15)
  --data-dir DIR where p5's generated database is cached (db-load's default)

p7 opens six chats, leaves five of them drawn in hidden tabs and lets their agents work. It
forces a collection before each reading. Its headline, unexplainedNodesPer1000Items, is how
many more DOM nodes are alive but not in the document than before the agents started, for
each 1,000 items. There is no threshold. A healthy build stays near 0, with nodesAlive about
level from the first reading to the last hidden one. A leak climbs reading after reading and
falls back once the chats are shown again: a build whose hidden chats kept redrawing and held
what they removed read about 1,100 in one run at the default --items. Compare runs only at the
same --items.

Needs Linux (/proc) and a build: pnpm build:desktop. The desktop gates open a window on the
live display and run only under scripts/with-test-keyring.sh.

A run at a load of 6 or more, or on battery at its start or its end, says directionalOnly.`;

const { positionals, values } = NodeUtil.parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    replies: { type: "string" },
    items: { type: "string" },
    samples: { type: "string", default: "15" },
    "data-dir": { type: "string", default: NodePath.join(NodeOS.tmpdir(), "houston-db-load") },
    help: { type: "boolean", default: false },
  },
});

const gate = positionals[0];
if (values.help || gate === undefined || !["p2", "p3", "p4", "p5", "p7"].includes(gate)) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

function positive(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`measure-app: --${name} expects a positive whole number, got "${raw}"`);
    process.exit(1);
  }
  return value;
}
const replies = positive("replies", values.replies ?? (gate === "p4" ? "2" : "1"));
/** One visible chat and these: enough to work in, few enough that all of them stay drawn. */
const HIDDEN_CHATS = 5;
const HIDDEN_CHAT_ITEMS = "1000";

const rawItems = values.items ?? (gate === "p7" ? HIDDEN_CHAT_ITEMS : undefined);
const items = rawItems === undefined ? undefined : positive("items", rawItems);
if (items !== undefined && (gate === "p5" || values.replies !== undefined)) {
  console.error("measure-app: --items works with p2, p3, p4 and p7, and replaces --replies");
  process.exit(1);
}
const openSamples = positive("samples", values.samples);

const refusal =
  // oxlint-disable-next-line houston/no-global-process-runtime -- Standalone Node script has no Effect runtime.
  process.platform !== "linux"
    ? "the CPU gates read /proc; Linux only"
    : !NodeFS.existsSync(serverEntry)
      ? "the server is not built (pnpm build:desktop)"
      : gate !== "p4"
        ? desktopRefusal()
        : undefined;
if (refusal !== undefined) {
  console.error(`measure-app: ${refusal}`);
  process.exit(1);
}

const log = (line: string) => console.error(`measure-app: ${line}`);
const load = () => Number(NodeFS.readFileSync("/proc/loadavg", "utf8").split(" ")[0]);
const power = () => powerSource(readPowerSupplies());
const git = (...args: string[]) =>
  NodeChildProcess.spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" }).stdout.trim();

const reply = buildReply();
const prompt = items === undefined ? streamDirective(replies) : toolsDirective(items);
const streamInputs =
  items === undefined
    ? {
        replyBytes: reply.length,
        deltasPerSecond: DELTAS_PER_SECOND,
        deltasPerReply: chunkReply(reply).length,
        replies,
        responseStreamingMode: "paragraph (default)",
      }
    : { items, itemsPerSecond: ITEMS_PER_SECOND };

interface StreamMark {
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly deltas?: number;
  readonly items?: number;
  readonly maxLateMs: number;
}

const marks = (root: Root): StreamMark[] =>
  NodeFS.readdirSync(root.marksDir)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => readJson<StreamMark>(NodePath.join(root.marksDir, name)) ?? []);

const STREAM_TIMEOUT_MS =
  60_000 + (items === undefined ? replies * 60_000 : (items / ITEMS_PER_SECOND) * 2_000);

/** What the agents really sent, so a run whose pacing slipped under load is visible. */
function achieved(streams: ReadonlyArray<StreamMark>) {
  return streams.map((stream) => ({
    ...(stream.items === undefined ? { deltas: stream.deltas } : { items: stream.items }),
    seconds: Math.round((stream.endedAt! - stream.startedAt) / 100) / 10,
    maxLateMs: stream.maxLateMs,
  }));
}

/** CPU over the streaming window: one-second samples, the ramp-up second dropped. */
const cpu = (readings: TickReading[]) => summarizeSamples(cpuPercentSamples(readings.slice(1)));

async function openPerfThread(root: Root, desktop: Desktop) {
  const { page } = desktop;
  await waitForRuntime(root);
  await page.waitForSelector("body", { timeout: 120_000 });
  await addProject(root);
  const threadId = await startThread(root, "Warm up.", "Perf stream");
  await dismissLayoutTour(page);
  await page.locator(`[data-thread-key$="${threadId}"]`).first().click({ timeout: 60_000 });
  await page.waitForSelector('[data-testid="composer-editor"]', { timeout: 60_000 });
  await page.waitForSelector('[data-message-role="assistant"]', { timeout: 60_000 });
  await dismissLayoutTour(page);
  await wait(3_000);
  return threadId;
}

const TYPED = "the quick brown fox jumps over the lazy dog ";
/** More than one reply types. Past it the draft is erased, then typed again: a long draft is slow by itself. */
const DRAFT_KEYS = 800;

/**
 * Sends 20 keys a second until `done`, on a fixed clock: waiting for the renderer to take
 * each key would slow the typist exactly when the app stalls. Returns how many were sent.
 */
async function type(desktop: Desktop, done: (keys: number) => boolean): Promise<number> {
  const start = Date.now();
  const sent: Array<Promise<unknown>> = [];
  while (!done(sent.length)) {
    const typing = Math.floor(sent.length / DRAFT_KEYS) % 2 === 0;
    const press = desktop.page.keyboard.press(
      typing ? TYPED[sent.length % TYPED.length]! : "Backspace",
    );
    // Promise.all below reports a failure; unhandled, it would end the run before cleanup.
    press.catch(() => {});
    sent.push(press);
    await wait(Math.max(0, start + sent.length * 50 - Date.now()));
  }
  await Promise.all(sent);
  return sent.length;
}

async function collectKeys(desktop: Desktop, keys: number) {
  await wait(1_000);
  const { eventTiming, keyToPaint } = (await desktop.page.evaluate("window.__perfKeys.stop()")) as {
    eventTiming: number[];
    keyToPaint: number[];
  };
  if (keyToPaint.length !== keys) {
    throw new Error(`the renderer saw ${keyToPaint.length} of ${keys} keys`);
  }
  return {
    eventTiming: summarizeEventTiming(eventTiming, keys),
    keyToPaint: summarizeSamples(keyToPaint),
  };
}

async function streamGate(root: Root, typing: boolean) {
  const desktop = await launchDesktop(root);
  const { page } = desktop;
  const threadId = await openPerfThread(root, desktop);
  const window = await windowState(page);
  const composer = page.locator('[data-testid="composer-editor"]').first();

  let idleTyping;
  if (typing) {
    // The same typing with nothing streaming, to show how much of P3 the stream adds.
    await composer.click();
    await page.evaluate(keyRecorder);
    idleTyping = await collectKeys(desktop, await type(desktop, (keys) => keys >= 100));
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await wait(2_000);
  }

  const processes = await desktop.pids();
  const server = (await waitForRuntime(root)).pid;
  await sendMessage(root, threadId, prompt);
  const streaming = () => marks(root)[0];
  await waitFor("the reply to start", streaming, 60_000, 20);
  let done = false;
  const finished = () => {
    done ||= streaming()?.endedAt !== undefined;
    return done;
  };

  let keys = 0;
  if (typing) {
    await composer.click();
    await page.evaluate(keyRecorder);
  }
  const [readings, sent] = await Promise.all([
    sampleCpu({ ...processes, server }, finished, STREAM_TIMEOUT_MS),
    typing ? type(desktop, finished) : 0,
  ]);
  keys = sent;
  const typed = typing ? await collectKeys(desktop, keys) : undefined;

  // The run counts only if the whole reply reached the screen.
  await page
    .locator('[data-message-role="assistant"]', { hasText: REPLY_END_MARK })
    .first()
    .waitFor({ timeout: 30_000 });
  await windowState(page);

  const renderer = cpu(readings.renderer);
  const common = {
    inputs: { ...streamInputs, window },
    stream: achieved([streaming()!]),
    cpuPercentOfOneCore: {
      renderer,
      gpu: readings.gpu.length > 1 ? cpu(readings.gpu) : undefined,
      main: cpu(readings.main),
      server: cpu(readings.server),
    },
    rendererMedianByQuarter: cpuMedianByQuarter(readings.renderer),
  };
  if (!typed) {
    return {
      metric: "renderer CPU, % of one core, 1 s samples",
      samples: renderer.n,
      median: renderer.median,
      p95: renderer.p95,
      ...common,
    };
  }
  return {
    metric: "Event Timing keydown duration, ms (16 ms floor, 8 ms steps)",
    samples: keys,
    median: typed.eventTiming.median,
    p95: typed.eventTiming.p95,
    typing: typed,
    idleTyping,
    ...common,
  };
}

async function serverGate(root: Root) {
  const server = await startServer(root);
  await addProject(root);
  const threads: string[] = [];
  for (let index = 1; index <= 4; index += 1) {
    threads.push(await startThread(root, "Warm up.", `Perf stream ${index}`));
  }
  await wait(3_000);
  log("starting four streams");
  await Promise.all(threads.map((id) => sendMessage(root, id, prompt)));
  await waitFor("four streams", () => marks(root).length === 4, 60_000, 20);
  const agents = childPids(server.pid!).filter((pid) => {
    try {
      return NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(root.marksDir);
    } catch {
      return false;
    }
  });
  const agentTicks = () =>
    agents.reduce((total, pid) => total + (readProcStat(pid)?.ticks ?? 0), 0);
  const agentsBefore = { at: Date.now(), ticks: agentTicks() };
  // Stops at the first stream to end, so every sample has all four running.
  const readings = await sampleCpu(
    { server: server.pid },
    () => marks(root).some((stream) => stream.endedAt !== undefined),
    STREAM_TIMEOUT_MS,
  );
  const [agentsPercent] = cpuPercentSamples([
    { atMs: agentsBefore.at, ticks: agentsBefore.ticks },
    { atMs: Date.now(), ticks: agentTicks() },
  ]);
  await waitFor(
    "the streams to end",
    () => marks(root).every((stream) => stream.endedAt !== undefined),
    60_000,
  );
  // The run counts only if the server stored every whole reply.
  for (const id of threads) {
    const stored = await cli(root, ["thread", "show", id, "--messages", "1", "--json"]);
    if (!stored.includes(REPLY_END_MARK)) throw new Error(`thread ${id} lost the end of its reply`);
  }
  const summary = cpu(readings.server);
  return {
    metric: "server process CPU, % of one core, 1 s samples, four streams",
    samples: summary.n,
    median: summary.median,
    p95: summary.p95,
    max: summary.max,
    medianByQuarter: cpuMedianByQuarter(readings.server),
    inputs: { ...streamInputs, streams: 4 },
    stream: achieved(marks(root)),
    scriptedAgentsMeanPercent: Math.round(agentsPercent! * 100) / 100,
  };
}

/** db-load's own generator, at 1x: 150 threads and one 60-turn deep thread. */
function historyDatabase(dataDir: string) {
  const directory = NodePath.join(dataDir, "1x");
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    ["apps/server/scripts/db-load/main.ts", "build", "--scales", "1", "--data-dir", dataDir],
    { cwd: repoRoot, stdio: ["ignore", 2, 2] },
  );
  if (result.status !== 0) throw new Error("db-load build failed");
  const manifest = readJson<{
    dbPath: string;
    generatorVersion: number;
    totalRows: number;
    unit: { threads: unknown[] };
    deep: { threadId: string; runCount: number };
  }>(NodePath.join(directory, "manifest.json"))!;
  return manifest;
}

async function openGate(root: Root) {
  const history = historyDatabase(values["data-dir"]);
  const database = NodePath.join(root.stateDir, "statev2.sqlite");
  NodeFS.copyFileSync(history.dbPath, database);
  const connection = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  const messageIds = connection
    .prepare(
      "SELECT message_id FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY rowid DESC LIMIT 20",
    )
    .all(history.deep.threadId)
    .map((row) => String(row.message_id));
  connection.close();

  const desktop = await launchDesktop(root);
  const { page } = desktop;
  const deep = `[data-thread-key$="${history.deep.threadId}"]`;
  const other = `[data-thread-row]:not([data-thread-key$="${history.deep.threadId}"])`;
  const ready = async () => {
    await page.waitForSelector(deep, { timeout: 120_000 });
    await dismissLayoutTour(page);
  };
  const leaveDeepThread = async () => {
    await page.locator(other).first().click();
    await waitFor(
      "the deep thread to leave the screen",
      async () => !(await page.evaluate(anyMessageShown(messageIds))),
      30_000,
    );
    await wait(500);
  };
  const open = async (): Promise<number> => {
    await page.evaluate(openRecorder(messageIds));
    await page.locator(deep).first().click();
    await waitFor(
      "the first painted message",
      () => page.evaluate("window.__perfOpen !== undefined"),
      60_000,
    );
    return (await page.evaluate("window.__perfOpen")) as number;
  };

  await ready();
  const window = await windowState(page);
  await wait(5_000);
  const cold: number[] = [];
  let mountedBeforeClick = 0;
  for (let index = 0; index < openSamples; index += 1) {
    await leaveDeepThread();
    await page.evaluate(clearThreadCache);
    await page.reload();
    await ready();
    await wait(1_500);
    // A view the app had already mounted in the background would not be a cold open.
    if (await page.evaluate(`!!document.querySelector('[data-message-id="${messageIds[0]}"]')`)) {
      mountedBeforeClick += 1;
    }
    cold.push(await open());
    log(`cold open ${index + 1}/${openSamples}: ${cold.at(-1)!.toFixed(0)} ms`);
  }
  const warm: number[] = [];
  for (let index = 0; index < openSamples; index += 1) {
    await leaveDeepThread();
    warm.push(await open());
  }
  const summary = summarizeSamples(cold);
  return {
    metric: "click to first painted message of the deep thread, ms, after a renderer reload",
    samples: summary.n,
    median: summary.median,
    p95: summary.p95,
    max: summary.max,
    coldSamplesAlreadyMounted: mountedBeforeClick,
    warm: summarizeSamples(warm),
    inputs: {
      window,
      generatorVersion: history.generatorVersion,
      threads: history.unit.threads.length + 1,
      deepThreadTurns: history.deep.runCount,
      databaseRows: history.totalRows,
    },
  };
}

async function memoryGate(root: Root) {
  const desktop = await launchDesktop(root);
  const { page } = desktop;
  await waitForRuntime(root);
  await page.waitForSelector("body", { timeout: 120_000 });
  await addProject(root);
  const threads: string[] = [];
  for (let index = 1; index <= HIDDEN_CHATS + 1; index += 1) {
    threads.push(await startThread(root, "Warm up.", `Perf chat ${index}`));
  }
  const hidden = threads.slice(0, HIDDEN_CHATS);
  const front = threads[HIDDEN_CHATS]!;
  const shownTab = "[data-layout-pane-body]:not([inert])";
  const show = async (threadId: string) => {
    await page.locator(`[data-thread-key$="${threadId}"]`).first().click({ timeout: 60_000 });
    await page.waitForSelector(`${shownTab} [data-message-role="assistant"]`, { timeout: 60_000 });
    await wait(1_500);
    await dismissLayoutTour(page);
  };
  await dismissLayoutTour(page);
  for (const threadId of threads) {
    // The front chat goes last, so it is the one left on screen.
    await show(threadId);
    // A tab opened by one click is a preview, which the next chat would take over.
    await page.locator("[data-layout-tab-slot]").last().dblclick({ timeout: 20_000 });
    await wait(500);
  }
  await wait(5_000);
  const window = await windowState(page);
  const drawn = async () => {
    const count = (await page.evaluate(hiddenChatsDrawn)) as number;
    if (count !== HIDDEN_CHATS) {
      throw new Error(`${count} hidden chats are drawn, not ${HIDDEN_CHATS}`);
    }
  };
  await drawn();

  const { renderer } = await desktop.pids();
  const devtools = await page.context().newCDPSession(page);
  const startedAt = Date.now();
  const read = async (at: string) => {
    for (let pass = 0; pass < 3; pass += 1) {
      await devtools.send("HeapProfiler.collectGarbage");
      await wait(200);
    }
    const counters = await devtools.send("Memory.getDOMCounters");
    const heap = await devtools.send("Runtime.getHeapUsage");
    const mappings = parseSmaps(NodeFS.readFileSync(`/proc/${renderer}/smaps`, "utf8"));
    for (const [name, value] of [
      ["[anon:v8]", mappings.domAndLayout],
      ["[anon:v8-sandbox]", mappings.javascriptAndBuffers],
    ] as const) {
      if (value > 0) continue;
      throw new Error(
        `/proc/${renderer}/smaps shows ${value} MB for ${name}; expected a renderer's named mappings`,
      );
    }
    const inDocument = (await page.evaluate(documentCounts)) as {
      nodes: number;
      elements: number;
    };
    const megabytes = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;
    const reading = {
      at,
      seconds: Math.round((Date.now() - startedAt) / 1000),
      nodesAlive: counters.nodes as number,
      nodesInDocument: inDocument.nodes,
      elementsInDocument: inDocument.elements,
      listeners: counters.jsEventListeners as number,
      jsHeapUsedMB: megabytes(heap.usedSize),
      embedderHeapUsedMB: megabytes(heap.embedderHeapUsedSize),
      pssAndSwapMB: mappings,
    };
    log(
      `${at}: ${reading.nodesAlive} nodes alive, ${reading.nodesInDocument} in the document, ` +
        `${mappings.domAndLayout} MB DOM and layout, ${mappings.total} MB in all`,
    );
    return reading;
  };

  const before = await read("hidden, before the agents start");
  const readings = [before];
  await Promise.all(hidden.map((id) => sendMessage(root, id, prompt)));
  await waitFor("the hidden streams", () => marks(root).length === HIDDEN_CHATS, 60_000, 100);
  const streamStart = Date.now();
  const ended = () => marks(root).every((stream) => stream.endedAt !== undefined);
  for (let quarter = 1; quarter < 4; quarter += 1) {
    const due = streamStart + (quarter * items! * 1000) / ITEMS_PER_SECOND / 4;
    await wait(Math.max(0, due - Date.now()));
    if (ended()) break;
    readings.push(await read(`hidden, ${quarter} of 4 through`));
  }
  await waitFor("the hidden streams to end", ended, STREAM_TIMEOUT_MS, 1_000);
  // The run counts only if every hidden chat took its whole turn and draws it when shown.
  for (const threadId of hidden) {
    const stored = await cli(root, ["thread", "show", threadId, "--messages", "1", "--json"]);
    if (!stored.includes(REPLY_END_MARK)) {
      throw new Error(`thread ${threadId} lost the end of its turn`);
    }
  }
  await wait(5_000);
  await drawn();
  const after = await read("hidden, the agents done");
  readings.push(after);
  const streams = marks(root);

  for (const threadId of hidden) {
    await show(threadId);
    await page
      .locator(`${shownTab} [data-message-role="assistant"]`, { hasText: REPLY_END_MARK })
      .first()
      .waitFor({ timeout: 30_000 });
  }
  await show(front);
  await wait(5_000);
  readings.push(await read("every chat shown again"));

  const itemsStreamed = streams.reduce((total, stream) => total + stream.items!, 0);
  return {
    metric: "DOM nodes alive and not in the document, gained per 1,000 items streamed while hidden",
    samples: readings.length,
    unexplainedNodesPer1000Items: unexplainedNodesPer1000Items(before, after, itemsStreamed),
    readings,
    inputs: { ...streamInputs, hiddenChats: HIDDEN_CHATS, itemsStreamed, window },
    stream: achieved(streams),
  };
}

const root = createRoot();
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    void cleanup(root).finally(() => process.exit(130));
  });
}

try {
  const startedAt = new Date().toISOString();
  const loadStart = load();
  const powerStart = power();
  const result =
    gate === "p4"
      ? await serverGate(root)
      : gate === "p5"
        ? await openGate(root)
        : gate === "p7"
          ? await memoryGate(root)
          : await streamGate(root, gate === "p3");
  const loadEnd = load();
  const powerEnd = power();
  const report = {
    gate: gate.toUpperCase(),
    startedAt,
    commit: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain") !== "",
    builtAt: NodeFS.statSync(serverEntry).mtime.toISOString(),
    load: { start: loadStart, end: loadEnd, cores: NodeOS.cpus().length },
    power: { start: powerStart, end: powerEnd },
    // On battery a laptop may run much slower at a similar load.
    directionalOnly:
      loadStart >= 6 || loadEnd >= 6 || powerStart === "battery" || powerEnd === "battery",
    ...result,
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (values.out !== undefined) NodeFS.writeFileSync(NodePath.resolve(values.out), text);
  process.stdout.write(text);
} catch (cause) {
  log((cause as Error).stack ?? String(cause));
  process.exitCode = 1;
} finally {
  await cleanup(root);
}
