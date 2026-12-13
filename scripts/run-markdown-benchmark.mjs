#!/usr/bin/env node
/**
 * Repeats the streaming-markdown benchmark; a browser-start failure is retried once.
 * Usage: node scripts/run-markdown-benchmark.mjs [--runs N] [--out DIR]
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flagValue = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const has = (name) => args.includes(`--${name}`);

if (has("help")) {
  console.log(
    [
      "usage: node scripts/run-markdown-benchmark.mjs [--runs N] [--out DIR]",
      "  --runs N    measured invocations (default 2)",
      "  --out DIR   also write one log per invocation and a PERF-only log",
      "",
      "A failed browser start is retried once; a run counts only when it prints all three",
      "PERF markdown-stream lines and exits 0.",
    ].join("\n"),
  );
  process.exit(0);
}

const runs = Math.max(1, Number(flagValue("runs") ?? "2"));
const outDir = flagValue("out");
// Vitest waits 60 s for the test iframe by default. The benchmark spins up a full Chromium
// page, which can take longer on a loaded machine; the extra window is startup only.
const IFRAME_TIMEOUT_MS = 180_000;
const MAX_ATTEMPTS = 2;
const PERF_LINE = /^PERF markdown-stream /u;
// A browser that never came up, not a benchmark assertion: only this is retried.
const START_FAILURE =
  /did not become ready|did not acknowledge the "prepare" message|Failed to connect to the browser session|Failed to (?:fetch|import) (?:test file|dynamically imported module)/u;
const TEST_FILE = "src/components/chat/ChatMarkdown.streaming.browser.test.tsx";
// oxlint-disable-next-line houston/no-global-process-runtime -- Standalone Node script has no Effect runtime.
const isWindows = process.platform === "win32";
const pnpm = isWindows ? "pnpm.cmd" : "pnpm";

if (outDir !== undefined) NodeFS.mkdirSync(NodePath.resolve(outDir), { recursive: true });

function runOnce(run, attempt) {
  const result = NodeChildProcess.spawnSync(
    pnpm,
    [
      "--filter",
      "@houston-app/web",
      "exec",
      "vp",
      "test",
      "run",
      "--project",
      "browser",
      "--browser.connectTimeout",
      String(IFRAME_TIMEOUT_MS),
      TEST_FILE,
      "--reporter=dot",
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, VITEST_BROWSER_IFRAME_TIMEOUT: String(IFRAME_TIMEOUT_MS) },
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      // Arguments are fixed strings; the shell is only how Windows launches pnpm.cmd
      // (mirrors check-changed.ts).
      shell: isWindows,
    },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const perfLines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => PERF_LINE.test(line));
  const logPath =
    outDir === undefined
      ? undefined
      : NodePath.join(NodePath.resolve(outDir), `markdown-run-${run}-attempt-${attempt}.log`);
  if (logPath !== undefined) NodeFS.writeFileSync(logPath, output);
  return { ok: result.status === 0 && perfLines.length === 3, perfLines, output };
}

const perfLog = [];
for (let run = 1; run <= runs; run += 1) {
  let result;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    console.log(`\nrun ${run}/${runs}, attempt ${attempt}`);
    result = runOnce(run, attempt);
    if (result.ok) break;
    const reason = result.perfLines.length === 3 ? "exit non-zero" : "no complete PERF result";
    const retryable =
      attempt < MAX_ATTEMPTS && result.perfLines.length === 0 && START_FAILURE.test(result.output);
    if (!retryable) {
      console.error(`\nrun ${run} failed (${reason}); not a browser-start failure, stopping`);
      console.error(result.output.split("\n").slice(-25).join("\n"));
      process.exit(1);
    }
    console.log(`  browser did not start (${reason}); retrying once`);
    console.log(result.output.split("\n").slice(-15).join("\n"));
  }
  for (const line of result.perfLines) console.log(line);
  perfLog.push(...result.perfLines);
}

if (outDir !== undefined) {
  NodeFS.writeFileSync(
    NodePath.join(NodePath.resolve(outDir), "markdown-perf.log"),
    `${perfLog.join("\n")}\n`,
  );
}
console.log(`\n${runs}/${runs} runs produced all three PERF lines.`);
