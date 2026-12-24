#!/usr/bin/env node
// Fails when a built server chunk holds a non-ASCII character. Run after the server build:
//   node scripts/check-server-bundle.mjs [apps/server/dist]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// V8 keeps every loaded script's source in memory and needs two bytes per character for a whole
// file as soon as one falls outside Latin-1; ASCII is the range the bundler can guarantee.
const HIGHEST_ALLOWED_CODE_POINT = 0x7f;

export function findNonAsciiChunks(distDir) {
  const chunks = NodeFS.readdirSync(distDir).filter((file) => file.endsWith(".mjs"));
  if (chunks.length === 0)
    throw new Error(`${distDir}: found 0 .mjs files, expected a built server`);
  return chunks.toSorted().flatMap((file) => {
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

export function describeNonAsciiChunk({ file, line, column, codePoint }) {
  const hex = (value) => `U+${value.toString(16).toUpperCase().padStart(4, "0")}`;
  return `${file}:${line}:${column} holds ${hex(codePoint)}, expected at most ${hex(HIGHEST_ALLOWED_CODE_POINT)}`;
}

function main() {
  const repoRoot = NodeURL.fileURLToPath(new URL("..", import.meta.url));
  const distDir = NodePath.resolve(process.argv[2] ?? NodePath.join(repoRoot, "apps/server/dist"));
  const offenders = findNonAsciiChunks(distDir);
  if (offenders.length === 0) {
    console.log(`Server bundle in ${distDir} is ASCII-only.`);
    return;
  }
  for (const offender of offenders) console.error(describeNonAsciiChunk(offender));
  console.error(
    "The bundler escapes strings and regular expressions but not tagged templates (sql`...`): write the character there as a \\uXXXX escape.",
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) main();
