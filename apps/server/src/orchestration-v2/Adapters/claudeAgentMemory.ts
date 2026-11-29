// @effect-diagnostics nodeBuiltinImport:off - reads agent definitions under the thread's cwd.
// Houston: a definition's own `memory` scope is separate from provider memory, which is off.
// Houston reads the definition Claude would use; one it cannot read fails closed.
import { parseCliArgs } from "@houston-app/shared/cliArgs";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { BotAgentDefinition } from "../../houston/bots/toolRules.ts";

/** Types Claude Code starts without a definition file; none has memory of its own. */
const BUILTIN_AGENT_TYPES: ReadonlySet<string> = new Set([
  "general-purpose",
  "Explore",
  "Plan",
  "fork",
]);

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const NAME = /^name[ \t]*:[ \t]*(.*)$/m;
const MEMORY = /^memory[ \t]*:/m;
const QUOTES = /^(["'])(.*)\1$/;
const MARKDOWN_SUFFIX = /\.md$/;

interface Definition {
  readonly name?: string;
  readonly memory: boolean;
}

const unquote = (value: string): string => value.trim().replace(QUOTES, "$2");

/** The definition's frontmatter, or undefined when the file has none. */
const parseDefinition = (text: string): Definition | undefined => {
  const frontmatter = FRONTMATTER.exec(text);
  if (frontmatter === null) return undefined;
  const body = frontmatter[1] ?? "";
  const name = NAME.exec(body);
  return {
    ...(name?.[1] === undefined ? {} : { name: unquote(name[1]) }),
    memory: MEMORY.test(body),
  };
};

/** The definition files under one agents directory; undefined when it cannot be read. */
const definitionFiles = (directory: string): ReadonlyArray<string> | undefined => {
  let entries: ReadonlyArray<NodeFS.Dirent>;
  try {
    entries = NodeFS.readdirSync(directory, { withFileTypes: true });
  } catch (cause) {
    const code = (cause as { readonly code?: string }).code;
    return code === "ENOENT" || code === "ENOTDIR" ? [] : undefined;
  }
  const files: Array<string> = [];
  for (const entry of entries) {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = definitionFiles(path);
      if (nested === undefined) return undefined;
      files.push(...nested);
      continue;
    }
    if (!entry.name.endsWith(".md")) continue;
    if (entry.isFile()) {
      files.push(path);
      continue;
    }
    // A link to a file is read like the file; any other entry could hide a definition.
    try {
      if (entry.isSymbolicLink() && NodeFS.statSync(path).isFile()) {
        files.push(path);
        continue;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  return files.sort();
};

type ScopeRead =
  | { readonly kind: "match"; readonly memory: boolean }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" };

const NONE: ScopeRead = { kind: "none" };
const UNREADABLE: ScopeRead = { kind: "unreadable" };

/** The definition one agents directory gives the type; a nearer directory decides alone. */
const readAgentsDirectory = (directory: string, subagentType: string): ScopeRead => {
  const files = definitionFiles(directory);
  if (files === undefined) return UNREADABLE;
  let matched: boolean | undefined;
  let ambiguous = false;
  for (const file of files) {
    let text: string;
    try {
      text = NodeFS.readFileSync(file, "utf8");
    } catch {
      // A file whose name is the type may be the definition Houston could not read.
      if (stem(file) === subagentType) ambiguous = true;
      continue;
    }
    const definition = parseDefinition(text);
    if (definition === undefined) {
      if (stem(file) === subagentType) ambiguous = true;
      continue;
    }
    if (definition.name === undefined || definition.name.trim() === "") {
      if (stem(file) === subagentType) ambiguous = true;
      continue;
    }
    if (definition.name !== subagentType) continue;
    if (matched !== undefined) ambiguous = true;
    else matched = definition.memory;
  }
  if (ambiguous) return UNREADABLE;
  return matched === undefined ? NONE : { kind: "match", memory: matched };
};

const stem = (file: string): string => NodePath.basename(file).replace(MARKDOWN_SUFFIX, "");

/** The definition files of a project scope, nearest to the working directory first. */
const projectAgentsDirectories = (cwd: string): ReadonlyArray<string> => {
  const start = NodePath.resolve(cwd);
  const chain: Array<string> = [start];
  let current = start;
  let root: string | undefined;
  while (true) {
    if (NodeFS.existsSync(NodePath.join(current, ".git"))) {
      root = current;
      break;
    }
    const parent = NodePath.dirname(current);
    if (parent === current) break;
    current = parent;
    chain.push(current);
  }
  // Without a repository root the project scope is the working directory alone.
  return (root === undefined ? [start] : chain).map((directory) =>
    NodePath.join(directory, ".claude", "agents"),
  );
};

type InlineAgents = ReadonlyMap<string, boolean> | "unreadable" | undefined;

/** The `--agents` definitions: inline JSON, or a file path resolved against the thread cwd. */
const readInlineAgents = (launchArgs: string | undefined, cwd: string): InlineAgents => {
  if (launchArgs === undefined) return undefined;
  const value = parseCliArgs(launchArgs).flags.agents;
  if (value === undefined) return undefined;
  if (value === null || value.trim() === "") return "unreadable";
  let parsed: unknown;
  try {
    const text = value.trimStart().startsWith("{")
      ? value
      : NodeFS.readFileSync(NodePath.resolve(cwd, value), "utf8");
    parsed = JSON.parse(text);
  } catch {
    return "unreadable";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "unreadable";
  const definitions = new Map<string, boolean>();
  for (const [name, definition] of Object.entries(parsed)) {
    if (name.startsWith("-")) continue;
    if (typeof definition !== "object" || definition === null || Array.isArray(definition)) {
      return "unreadable";
    }
    definitions.set(name, Object.hasOwn(definition, "memory"));
  }
  return definitions;
};

const fromScope = (scope: ScopeRead): BotAgentDefinition | undefined => {
  if (scope.kind === "unreadable") return "cannot-read";
  if (scope.kind === "match") return scope.memory ? "memory" : "no-memory";
  return undefined;
};

export function readClaudeAgentDefinition(input: {
  readonly cwd: string;
  /** The instance's Claude config directory: the CLI's user scope. */
  readonly configDir: string;
  /** The system directory that holds managed settings, when the platform has one. */
  readonly managedSettingsDir?: string;
  readonly additionalDirs?: ReadonlyArray<string>;
  /** The account's launch arguments; `--agents` outranks project and user definitions. */
  readonly launchArgs?: string;
  readonly subagentType: string;
}): BotAgentDefinition {
  if (input.managedSettingsDir !== undefined) {
    const managed = fromScope(
      readAgentsDirectory(
        NodePath.join(input.managedSettingsDir, ".claude", "agents"),
        input.subagentType,
      ),
    );
    if (managed !== undefined) return managed;
  }

  const inline = readInlineAgents(input.launchArgs, input.cwd);
  if (inline === "unreadable") return "cannot-read";
  if (inline !== undefined) {
    const memory = inline.get(input.subagentType);
    if (memory !== undefined) return memory ? "memory" : "no-memory";
  }

  const projectDirectories = [
    ...projectAgentsDirectories(input.cwd),
    ...(input.additionalDirs ?? []).map((directory) =>
      NodePath.join(NodePath.resolve(input.cwd, directory), ".claude", "agents"),
    ),
  ];
  for (const directory of projectDirectories) {
    const definition = fromScope(readAgentsDirectory(directory, input.subagentType));
    if (definition !== undefined) return definition;
  }

  const user = fromScope(
    readAgentsDirectory(NodePath.join(input.configDir, "agents"), input.subagentType),
  );
  if (user !== undefined) return user;

  // Plugin definitions are not enumerated: an unknown type fails closed here.
  return BUILTIN_AGENT_TYPES.has(input.subagentType) ? "no-memory" : "cannot-read";
}
