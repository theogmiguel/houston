#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - plain Node reporting script.
/**
 * Runs the render-count suite and prints React commits/renders per scenario. Pass
 * `--json`, `--out <file>` or `--file <renders file>`; see docs/operations/development.md.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

interface RenderReport {
  readonly commits: number | null;
  readonly renders: number;
  readonly components: Readonly<Record<string, number>>;
}

interface ScenarioReport extends RenderReport {
  readonly scenario: string;
}

const args = process.argv.slice(2);
const jsonOnly = args.includes("--json");
const outIndex = args.indexOf("--out");
const outPath = outIndex === -1 ? undefined : args[outIndex + 1];
const files: string[] = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--file" && args[index + 1] !== undefined) files.push(args[index + 1]!);
}

function fail(message: string): never {
  console.error(`render-metrics: ${message}`);
  process.exit(1);
}

const reportDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-render-metrics-"));
const cleanup = () => NodeFS.rmSync(reportDir, { force: true, recursive: true });
process.on("exit", cleanup);

// oxlint-disable-next-line houston/no-global-process-runtime -- Standalone Node script has no Effect runtime.
const isWindows = process.platform === "win32";
const pnpm = isWindows ? "pnpm.cmd" : "pnpm";
// On Windows the suite runs through a shell (see the `shell` option below, mirroring
// check-changed.ts), so a `--file` value must be a plain path: reject shell metacharacters
// instead of quoting, which would change what the suite receives per shell.
if (isWindows) {
  for (const file of files) {
    if (/[^\w./\\:-]/u.test(file)) {
      fail(
        `--file value "${file}" contains characters that are unsafe in a Windows shell command; pass a plain test file path`,
      );
    }
  }
}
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
    "renders",
    ...files.map((file) =>
      file.startsWith("apps/") ? file : `test/${file.replace(/^test\//u, "")}`,
    ),
  ],
  {
    cwd: repoRoot,
    env: { ...process.env, HOUSTON_RENDER_REPORT_DIR: reportDir },
    shell: isWindows,
    stdio: "inherit",
  },
);

if (result.error !== undefined) fail(`could not start the renders suite: ${result.error.message}`);
const suiteFailed = result.status !== 0;

const reports: ScenarioReport[] = NodeFS.readdirSync(reportDir)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => {
    const scenario = name.slice(0, -".json".length);
    const parsed = JSON.parse(
      NodeFS.readFileSync(NodePath.join(reportDir, name), "utf8"),
    ) as RenderReport;
    if (typeof parsed.renders !== "number" || typeof parsed.components !== "object") {
      fail(`${name} is not a render report`);
    }
    return { scenario, ...parsed };
  });

if (reports.length === 0) {
  fail(
    suiteFailed
      ? `the renders suite failed (exit ${result.status ?? "signal"}) and wrote no reports`
      : "the renders suite wrote no reports",
  );
}

if (outPath !== undefined) NodeFS.writeFileSync(outPath, `${JSON.stringify(reports, null, 2)}\n`);

if (jsonOnly) {
  process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
  process.exit(0);
}

const width = Math.max(8, ...reports.map((report) => report.scenario.length));
const rows = reports.map((report) => [
  report.scenario.padEnd(width),
  String(report.renders).padStart(7),
  (report.commits === null ? "-" : String(report.commits)).padStart(7),
  Object.entries(report.components)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, 3)
    .map(([name, count]) => `${name}=${count}`)
    .join("  "),
]);

console.log(`render-metrics: ${reports.length} scenario(s), from apps/web/test/*.renders.tsx`);
console.log(
  ["scenario".padEnd(width), "renders".padStart(7), "commits".padStart(7), "top components"].join(
    "  ",
  ),
);
for (const row of rows) console.log(row.join("  "));
console.log("(components lists the three most-rendered components per scenario)");
if (suiteFailed) {
  console.error(
    `render-metrics: the renders suite failed (exit ${result.status ?? "signal"}); the table above is partial`,
  );
  process.exit(result.status ?? 1);
}
