#!/usr/bin/env node
// Fails when built JavaScript holds a non-ASCII character. Run after a build:
//   node scripts/check-bundle-ascii.mjs <dist directory>...
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// V8 keeps every loaded script's source in memory and needs two bytes per character for a whole
// file as soon as one falls outside Latin-1; ASCII is the range the bundler can guarantee.
const HIGHEST_ALLOWED_CODE_POINT = 0x7f;

const SCRIPT = /\.(?:js|cjs|mjs)$/;

export function findNonAsciiScripts(distDir) {
  const files = NodeFS.readdirSync(distDir, { recursive: true }).filter((file) =>
    SCRIPT.test(file),
  );
  if (files.length === 0) {
    throw new Error(`${distDir}: found 0 .js, .cjs or .mjs files, expected a built bundle`);
  }
  return files.toSorted().flatMap((file) => {
    const source = NodeFS.readFileSync(NodePath.join(distDir, file), "utf8");
    const first = source.search(/[\u{80}-\u{10ffff}]/u);
    if (first === -1) return [];
    const lines = source.slice(0, first).split("\n");
    return [
      {
        file,
        line: lines.length,
        column: lines.at(-1).length + 1,
        codePoint: source.codePointAt(first),
      },
    ];
  });
}

export function describeNonAsciiScript({ file, line, column, codePoint }) {
  const hex = (value) => `U+${value.toString(16).toUpperCase().padStart(4, "0")}`;
  return `${file}:${line}:${column} holds ${hex(codePoint)}, expected at most ${hex(HIGHEST_ALLOWED_CODE_POINT)}`;
}

function main() {
  const distDirs = process.argv.slice(2).map((dir) => NodePath.resolve(dir));
  if (distDirs.length === 0) {
    throw new Error("expected at least one dist directory, got 0 arguments");
  }
  for (const distDir of distDirs) {
    const offenders = findNonAsciiScripts(distDir);
    if (offenders.length === 0) {
      console.log(`Scripts in ${distDir} are ASCII-only.`);
      continue;
    }
    console.error(`${distDir}:`);
    for (const offender of offenders) console.error(describeNonAsciiScript(offender));
    console.error(
      "The bundler escapes strings and regular expressions but not tagged templates (String.raw`...`): write the character there as a \\uXXXX escape.",
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) main();
