// @effect-diagnostics nodeBuiltinImport:off - reads agent definitions under the thread's cwd.
// Houston: whether an agent definition a bot thread's `Agent` call names keeps memory of its
// own. Provider memory is off, but a definition's `memory` scope is separate from it; a
// definition Houston cannot read fails closed.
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

/** The definition files of one agents directory; undefined when the directory cannot be read. */
const definitionFiles = (directory: string): ReadonlyArray<string> | undefined => {
  try {
    return NodeFS.readdirSync(directory).filter((file) => file.endsWith(".md"));
  } catch (cause) {
    const code = (cause as { readonly code?: string }).code;
    return code === "ENOENT" || code === "ENOTDIR" ? [] : undefined;
  }
};

const stem = (file: string): string => file.slice(0, -".md".length);

export function readClaudeAgentDefinition(input: {
  readonly cwd: string;
  readonly homeDir: string;
  readonly subagentType: string;
}): BotAgentDefinition {
  let matched = false;
  let memory = false;
  for (const directory of [
    NodePath.join(input.cwd, ".claude", "agents"),
    NodePath.join(input.homeDir, ".claude", "agents"),
  ]) {
    const files = definitionFiles(directory);
    if (files === undefined) return "cannot-read";
    for (const file of files) {
      let text: string;
      try {
        text = NodeFS.readFileSync(NodePath.join(directory, file), "utf8");
      } catch {
        return "cannot-read";
      }
      const definition = parseDefinition(text);
      if (definition === undefined) {
        // Without frontmatter its name is unknown; a matching file name may be the type.
        if (stem(file) === input.subagentType) return "cannot-read";
        continue;
      }
      const name = definition.name ?? stem(file);
      if (name !== input.subagentType) continue;
      matched = true;
      memory ||= definition.memory;
    }
  }
  if (matched) return memory ? "memory" : "no-memory";
  return BUILTIN_AGENT_TYPES.has(input.subagentType) ? "no-memory" : "cannot-read";
}
