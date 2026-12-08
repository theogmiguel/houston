#!/usr/bin/env node
// Ratchet baselines only fall. Totals are compared per baseline file, so a renamed source file
// that carries its allowance to a new path passes. Usage: baselines-only-fall.mjs <base-ref>
// A PR body line `Baseline-raise: <path>: <reason>` (env PR_BODY) accepts a raise for review.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const LINT = "scripts/lint-baseline.json";
const WINDOWS = "scripts/ci/windows-known-failures.json";
const WEB_STYLE_DIR = "scripts/web-style-baseline";

/** Sum of the per-file counts in a lint baseline's JSON text. */
export function lintTotal(text) {
  return Object.values(JSON.parse(text)).reduce((sum, count) => sum + Number(count), 0);
}

/** Sum of the `<count> <path>` lines of a web style baseline. */
export function webStyleTotal(text) {
  let total = 0;
  for (const line of text.split("\n")) {
    const match = /^(\d+)\s+\S/u.exec(line);
    if (match) total += Number(match[1]);
  }
  return total;
}

/** Number of tests a Windows known-failures file excuses. */
export function windowsTotal(text) {
  return JSON.parse(text).failing.length;
}

/** Baselines whose total rose from `before` to `after` (path -> text); a new rule's starts free. */
export function risenBaselines(before, after) {
  const risen = [];
  for (const [path, text] of after) {
    const total = path === LINT ? lintTotal : path === WINDOWS ? windowsTotal : webStyleTotal;
    if (!before.has(path)) continue;
    const was = total(before.get(path));
    const now = total(text);
    if (now > was) risen.push({ path, was, now });
  }
  return risen;
}

/** Paths a PR body accepts raising, each from a `Baseline-raise: <path>: <reason>` line. */
export function acceptedRaises(body) {
  const accepted = new Set();
  for (const match of (body ?? "").matchAll(/^Baseline-raise: (\S+): \S.*$/gmu)) {
    accepted.add(match[1]);
  }
  return accepted;
}

function read(ref, path) {
  if (ref === null) return NodeFS.readFileSync(NodePath.join(REPO_ROOT, path), "utf8");
  const result = NodeChildProcess.spawnSync("git", ["show", `${ref}:${path}`], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : undefined;
}

function main() {
  const [baseRef] = process.argv.slice(2);
  if (baseRef === undefined) {
    throw new Error(
      "Missing <base-ref>; expected: node scripts/ci/baselines-only-fall.mjs <base-ref>",
    );
  }
  const paths = [
    LINT,
    WINDOWS,
    ...NodeFS.readdirSync(NodePath.join(REPO_ROOT, WEB_STYLE_DIR))
      .filter((name) => name.endsWith(".baseline"))
      .map((name) => `${WEB_STYLE_DIR}/${name}`),
  ];
  const before = new Map();
  const after = new Map();
  for (const path of paths) {
    after.set(path, read(null, path));
    const old = read(baseRef, path);
    if (old !== undefined) before.set(path, old);
  }
  const accepted = acceptedRaises(process.env.PR_BODY);
  const risen = risenBaselines(before, after).filter(({ path, was, now }) => {
    if (!accepted.has(path)) return true;
    console.log(`accepted: ${path} raised ${was} -> ${now} by a Baseline-raise line`);
    return false;
  });
  for (const { path, was, now } of risen) {
    console.error(
      `FAIL: ${path} allows ${now} violation(s), ${baseRef} allowed ${was}; a baseline only falls. Fix the new violations, or add "Baseline-raise: ${path}: <reason>" to the PR body.`,
    );
  }
  if (risen.length > 0) process.exit(1);
  console.log(`ok: ${paths.length} baselines, none raised since ${baseRef}`);
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) main();
