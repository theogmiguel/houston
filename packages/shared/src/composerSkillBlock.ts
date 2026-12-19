/**
 * A skill expanded into the composer is a fenced block whose info string is `skill:<name>`.
 * The fence keeps the block editable and lets a draft round-trip through plain text; the
 * message sent to a provider carries only the block's body.
 */

const SKILL_BLOCK_INFO_PREFIX = "skill:";

/**
 * Clipboard flavour that carries a copied selection with its skill blocks still fenced. The
 * plain-text flavour holds what a provider would receive, so another app never sees the fence;
 * a paste inside Houston reads this one to rebuild the collapsed block.
 */
export const COMPOSER_DRAFT_CLIPBOARD_MIME = "application/x-houston-composer-draft";
const NAME_FORBIDDEN_CHAR = /[\s`]/u;
const FENCE_RUN_AT_LINE_START = /^[ \t]{0,3}(`{3,}|~{3,})/;
const TRAILING_WHITESPACE = /\s+$/u;
const OPENING_FENCE = /^([ \t]{0,3})(`{3,}|~{3,})([^\n]*)$/;
const CLOSING_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;

/** The info string that marks a fenced block as an expanded skill. */
export function skillBlockInfo(name: string): string {
  return `${SKILL_BLOCK_INFO_PREFIX}${name}`;
}

/** The skill name a fence info string marks, or null for an ordinary code block. */
export function skillNameFromBlockInfo(info: string): string | null {
  const trimmed = info.trim();
  if (!trimmed.startsWith(SKILL_BLOCK_INFO_PREFIX)) return null;
  const name = trimmed.slice(SKILL_BLOCK_INFO_PREFIX.length);
  return name.length > 0 && !NAME_FORBIDDEN_CHAR.test(name) ? name : null;
}

function longestFenceRun(body: string): number {
  let longest = 0;
  for (const line of body.split("\n")) {
    const match = FENCE_RUN_AT_LINE_START.exec(line);
    if (match) longest = Math.max(longest, match[1]!.length);
  }
  return longest;
}

/** Wraps a skill body in a fence longer than any fence the body itself contains. */
export function wrapSkillBlock(name: string, body: string): string {
  const fence = "`".repeat(Math.max(3, longestFenceRun(body) + 1));
  const trimmedBody = body.replace(TRAILING_WHITESPACE, "");
  return `${fence}${skillBlockInfo(name)}\n${trimmedBody}\n${fence}`;
}

/** Lines a block body shows in its collapsed row. */
export function skillBlockLineCount(body: string): number {
  return body.length === 0 ? 0 : body.split("\n").length;
}

/**
 * Replaces every skill block with its body. Fences of ordinary code blocks are left as they
 * are, and a skill fence inside one is not a block. A block with no closing fence runs to the
 * end of the text, as the editor shows it.
 */
export function unwrapSkillBlocks(prompt: string): string {
  if (!prompt.includes(SKILL_BLOCK_INFO_PREFIX)) return prompt;
  const lines = prompt.split("\n");
  const output: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const opening = OPENING_FENCE.exec(line);
    if (!opening) {
      output.push(line);
      index += 1;
      continue;
    }
    const fence = opening[2]!;
    const isSkill = skillNameFromBlockInfo(opening[3]!) !== null;
    let end = index + 1;
    while (end < lines.length) {
      const closing = CLOSING_FENCE.exec(lines[end]!);
      if (closing && closing[1]![0] === fence[0] && closing[1]!.length >= fence.length) break;
      end += 1;
    }
    const closed = end < lines.length;
    if (isSkill) {
      output.push(...lines.slice(index + 1, end));
    } else {
      output.push(...lines.slice(index, closed ? end + 1 : end));
    }
    index = closed ? end + 1 : end;
  }
  return output.join("\n");
}

export interface SkillExpandTrigger {
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

const SKILL_EXPAND_TOKEN = /^:([\p{L}\p{N}][\p{L}\p{N}_.-]*)?$/u;
const CODE_FENCE_LINE = /^[ \t]{0,3}(?:`{3,}|~{3,})/;

function isWhitespace(char: string): boolean {
  return char === " " || char === "\n" || char === "\t" || char === "\r";
}

function insideCode(text: string, tokenStart: number): boolean {
  const before = text.slice(0, tokenStart);
  const lines = before.split("\n");
  const fences = lines.slice(0, -1).filter((line) => CODE_FENCE_LINE.test(line)).length;
  if (fences % 2 === 1) return true;
  const currentLine = lines[lines.length - 1] ?? "";
  if (CODE_FENCE_LINE.test(currentLine)) return true;
  return (currentLine.split("`").length - 1) % 2 === 1;
}

/**
 * The `:` skill menu opens only on a whole whitespace-delimited word that is a colon followed
 * by a name being typed. That leaves out `:` inside a word (`https://x`, `a:b`), times
 * (`10:30`), a closed emoji shortcode (`:smile:`), emoticons (`:)`, `:/`) and anything inside a
 * code span or fenced block, which includes an expanded skill's body.
 */
export function detectSkillExpandTrigger(
  text: string,
  cursorInput: number,
): SkillExpandTrigger | null {
  const cursor = Number.isFinite(cursorInput)
    ? Math.max(0, Math.min(text.length, Math.floor(cursorInput)))
    : text.length;
  let tokenStart = cursor;
  while (tokenStart > 0 && !isWhitespace(text[tokenStart - 1] ?? "")) tokenStart -= 1;
  const match = SKILL_EXPAND_TOKEN.exec(text.slice(tokenStart, cursor));
  if (!match || insideCode(text, tokenStart)) return null;
  return { query: match[1] ?? "", rangeStart: tokenStart, rangeEnd: cursor };
}

/** A listed skill path with a URL scheme, such as `acp://skill/<name>`, names no file to read. */
const NON_FILE_SKILL_PATH = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Whether a listed skill's path is a file whose body can be read and expanded. */
export function isFileSkillPath(path: string): boolean {
  return !NON_FILE_SKILL_PATH.test(path);
}
