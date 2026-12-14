// What a workflow file imports, read with a lexer rather than patterns, so a bundle covers every
// file that can run. Approval refuses what a lexer cannot name: an `import()` of a computed
// specifier, `require`, and the `node:module` hooks that load code the owner never saw.
import * as NodeModule from "node:module";
import { parse } from "es-module-lexer/js";

const SPACE_OR_COMMA = /[\s,]/g;
const SPACE_COMMA_OR_BRACKET = /[\s,[\]]/g;
const TYPESCRIPT_FILE = /\.m?ts$/;
const CODE_FILE = /\.(?:m?ts|m?js)$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const RELATIVE = /^\.{1,2}(?:\/|$)/;
const WHITESPACE_THEN_BACKTICK = /^import\s*\(\s*`/;
// `require` is the CommonJS loader; `createRequire` and `registerHooks` make one, or replace how
// modules are found; `Module.register` does the same from another thread.
const LOADER_NAMES =
  /(?<![.\w$])(?:require|createRequire|registerHooks)(?![\w$])|\b[A-Za-z]*[Mm]odule\.register(?![\w$])/g;
const STRIPPER_LINE = /^:(\d+)/;
const PROPERTY_KEY_BEFORE = /[{,]\s*$/;
const PROPERTY_KEY_AFTER = /^\s*:/;
const RUNTIME_MODE = /\bruntimeMode\s*:\s*(?:(["'`])([\w-]+)\1)?/g;
// `permissions: { threads: "send" }`: the declaration that lets a workflow act on threads or on the merge queue.
const PERMISSIONS = /\bpermissions\s*:\s*(\{[^{}]*\}|[^,}\s]+)/g;
const PERMISSIONS_WORD = /\bpermissions\b/g;
// A `threads` or `mergeQueue` entry whose value is one word or a bracketed list, nothing else inside the braces.
const PERMISSION_PAIR = /\b(threads|mergeQueue)\s*:\s*(\[[^\]]*\]|[^,}\s]+)\s*,?/g;
const QUOTED_WORD = /(["'`])([\w-]+)\1/g;

export type SpecifierKind = "relative" | "builtin" | "absolute" | "package";

/** How a specifier names its file: by a path in the bundle, a Node built-in, or something else. */
export const specifierKind = (specifier: string): SpecifierKind => {
  if (RELATIVE.test(specifier)) return "relative";
  if (specifier.startsWith("node:") || NodeModule.isBuiltin(specifier)) return "builtin";
  if (specifier.startsWith("/") || WINDOWS_DRIVE.test(specifier) || SCHEME.test(specifier)) {
    return "absolute";
  }
  return "package";
};

export interface FileSyntax {
  /** Every specifier the file names with a string literal, each once. */
  readonly specifiers: ReadonlyArray<string>;
  /** Why the file cannot be approved as it is; empty when nothing stops it. */
  readonly problems: ReadonlyArray<string>;
  /** The line a syntax error is on, when the file does not parse. */
  readonly line?: number;
  /** The runtime modes the file's agent steps ask for, by literal. */
  readonly runtimeModes: ReadonlyArray<string>;
  /** An agent step sets `runtimeMode` to something that is not a literal. */
  readonly runtimeModeComputed: boolean;
  /** What the file declares it may do, as `threads:send`, and `computed` for what it does not spell out. */
  readonly permissions: ReadonlyArray<string>;
}

const lineOf = (code: string, index: number) => code.slice(0, index).split("\n").length;

/** The JavaScript a TypeScript file runs as, with its types blanked and nothing else moved. */
const asJavaScript = (file: string, source: string): string => {
  // Every code file goes through Node's TypeScript parser, which refuses a syntax error, so one
  // in a `.js` or `.mjs` file is reported when its approval is asked for and not when its run
  // fails. A file that is not TypeScript is left as it was.
  const stripped = NodeModule.stripTypeScriptTypes(source);
  return TYPESCRIPT_FILE.test(file) ? stripped : source;
};

/**
 * The permissions the code declares by literal, and `computed` for anything the approval view
 * cannot read for certain. The code is read before it is trusted, so this does not run it: every
 * spelling it does not recognise exactly (a quoted or computed key, a spread, a variable, a
 * second use of the word) is reported as `computed`, never as the narrower literal it resembles.
 */
const permissionsOf = (code: string): ReadonlyArray<string> => {
  const found = new Set<string>();
  const declarations = [...code.matchAll(PERMISSIONS)];
  // Any other appearance of the word, as in `"permissions": …` or `{ permissions }`, is a
  // declaration this reading did not see.
  if ((code.match(PERMISSIONS_WORD) ?? []).length !== declarations.length) found.add("computed");
  for (const match of declarations) {
    const body = match[1]!;
    if (!body.startsWith("{") || !body.endsWith("}")) {
      found.add("computed");
      continue;
    }
    const pairs = [...body.slice(1, -1).matchAll(PERMISSION_PAIR)];
    const rest = body.slice(1, -1).replace(PERMISSION_PAIR, "").replace(SPACE_OR_COMMA, "");
    if (rest !== "") {
      found.add("computed");
      continue;
    }
    for (const pair of pairs) {
      const words = [...pair[2]!.matchAll(QUOTED_WORD)].map((word) => word[2]!);
      const spelled = pair[2]!.replace(QUOTED_WORD, "").replace(SPACE_COMMA_OR_BRACKET, "") === "";
      if (!spelled || words.length === 0) found.add("computed");
      for (const word of words) found.add(`${pair[1]!}:${word}`);
    }
  }
  return [...found].toSorted();
};

/** Reads `source`, the content of `file` in a bundle, for what it imports and what it must not. */
export const readSyntax = (file: string, source: string): FileSyntax => {
  if (!CODE_FILE.test(file)) {
    return {
      specifiers: [],
      problems: [],
      runtimeModes: [],
      runtimeModeComputed: false,
      permissions: [],
    };
  }
  let code: string;
  try {
    code = asJavaScript(file, source);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Node's stripper puts the offending line first in the stack, as `:3`.
    const line = Number(STRIPPER_LINE.exec(error instanceof Error ? (error.stack ?? "") : "")?.[1]);
    return {
      specifiers: [],
      ...(Number.isInteger(line) ? { line } : {}),
      problems: [
        `${file} is not ${TYPESCRIPT_FILE.test(file) ? "TypeScript" : "JavaScript"} Node can run, so it cannot be read: ${reason}`,
      ],
      runtimeModes: [],
      runtimeModeComputed: false,
      permissions: [],
    };
  }
  const problems: Array<string> = [];
  const specifiers = new Set<string>();
  try {
    const [imports] = parse(code);
    for (const found of imports) {
      const text = code.slice(found.ss, found.se);
      const at = `${file} line ${lineOf(code, found.ss)}`;
      if (found.t === 3) continue;
      if (found.t !== 1 && found.t !== 2) {
        problems.push(`${at} uses a source-phase or deferred import (${text}), which is not read.`);
        continue;
      }
      if (found.t === 2 && (found.n === undefined || WHITESPACE_THEN_BACKTICK.test(text))) {
        problems.push(
          `${at} calls import() with a computed or template-literal specifier (${text}). Name the file with a plain string, import("./file.ts"), so it is approved with this file.`,
        );
        continue;
      }
      if (found.n !== undefined) specifiers.add(found.n);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`${file} could not be read for its imports: ${reason}`);
  }
  for (const specifier of specifiers) {
    if (specifier === "node:module" || specifier === "module") {
      problems.push(
        `${file} imports "${specifier}", which can load or redirect code that was not approved. Remove it.`,
      );
    }
  }
  for (const match of code.matchAll(LOADER_NAMES)) {
    // `{ require: 1 }` names a property; it loads nothing.
    if (
      PROPERTY_KEY_BEFORE.test(code.slice(0, match.index)) &&
      PROPERTY_KEY_AFTER.test(code.slice(match.index + match[0].length))
    ) {
      continue;
    }
    problems.push(
      `${file} line ${lineOf(code, match.index)} uses \`${match[0]}\`, which loads code outside the approved files. Import files with import statements, by a relative path.`,
    );
  }
  const runtimeModes = new Set<string>();
  let runtimeModeComputed = false;
  for (const match of code.matchAll(RUNTIME_MODE)) {
    if (match[2] === undefined) runtimeModeComputed = true;
    else runtimeModes.add(match[2]);
  }
  return {
    specifiers: [...specifiers],
    problems,
    runtimeModes: [...runtimeModes].toSorted(),
    runtimeModeComputed,
    permissions: permissionsOf(code),
  };
};
