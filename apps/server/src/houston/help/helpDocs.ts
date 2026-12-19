// Houston's own user documentation (docs/user/*.md) as searchable sections, so an agent can answer
// "how do I…" about Houston with the real menu or settings path. Pure parsing and ranking; the
// toolkit reads the files.

/** One section of a document: its heading path and the text under it, never longer than the cap. */
export interface HelpSection {
  readonly file: string;
  readonly title: string;
  /** Headings from the page title down, joined with ▸. */
  readonly section: string;
  readonly settingsPaths: ReadonlyArray<string>;
  readonly text: string;
}

/**
 * Longest text a section carries. A chat reply stays readable at about this size, and three
 * results then cost an agent roughly 1,500 tokens.
 */
export const HELP_SECTION_MAX_CHARS = 2_000;

const HEADING = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const SETTINGS_PATH = /\*\*(Settings\s*[▸→]\s*[^*]+?)\*\*/g;
const PATH_ARROW = /\s*[▸→]\s*/;
const WHITESPACE = /\s+/g;
const BLANK_LINES = /\n{2,}/;
const LINE_BREAK = /\r?\n/;
const MARKDOWN_MARKS = /[`*]/g;
const WORD = /[\p{L}\p{N}]+/gu;
const CAMEL_BOUNDARY = /(\p{Ll})(\p{Lu})/gu;

const normalizePath = (path: string) =>
  path
    .split(PATH_ARROW)
    .map((part) => part.replace(WHITESPACE, " ").trim())
    .join(" ▸ ");

/** The `Settings ▸ Page ▸ Section` paths a text names in bold, in order, without repeats. */
export function settingsPathsIn(text: string): ReadonlyArray<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(SETTINGS_PATH)) found.add(normalizePath(match[1] ?? ""));
  return [...found];
}

/** Splits a long block at line boundaries, repeating a Markdown table's header on each piece. */
function splitBlock(block: string, cap: number): ReadonlyArray<string> {
  if (block.length <= cap) return [block];
  const lines = block.split("\n");
  const header =
    lines.length > 2 && TABLE_SEPARATOR.test(lines[1] ?? "") ? [lines[0]!, lines[1]!] : [];
  const body = header.length > 0 ? lines.slice(2) : lines;
  const prefix = header.length > 0 ? `${header.join("\n")}\n` : "";
  const pieces: string[] = [];
  let current = "";
  for (const line of body) {
    // A single line past the cap is cut: no real doc line is that long.
    const text = line.length > cap - prefix.length ? line.slice(0, cap - prefix.length) : line;
    if (current !== "" && prefix.length + current.length + text.length + 1 > cap) {
      pieces.push(prefix + current);
      current = text;
    } else {
      current = current === "" ? text : `${current}\n${text}`;
    }
  }
  if (current !== "") pieces.push(prefix + current);
  return pieces;
}

// A blank line inside a fenced code block does not end the block, so a fence is never split open.
function blocksOf(body: string): ReadonlyArray<string> {
  const blocks: string[] = [];
  let open = false;
  for (const block of body.split(BLANK_LINES).map((value) => value.trim())) {
    if (block === "") continue;
    if (open) blocks[blocks.length - 1] = `${blocks.at(-1)}\n\n${block}`;
    else blocks.push(block);
    const fences = block.split(LINE_BREAK).filter((line) => FENCE.test(line)).length;
    if (fences % 2 === 1) open = !open;
  }
  return blocks;
}

/** Packs a section's blank-line-separated blocks into pieces under the cap. */
function packBlocks(body: string, cap: number): ReadonlyArray<string> {
  const pieces: string[] = [];
  let current = "";
  for (const block of blocksOf(body)) {
    for (const part of splitBlock(block, cap)) {
      if (current !== "" && current.length + part.length + 2 > cap) {
        pieces.push(current);
        current = part;
      } else {
        current = current === "" ? part : `${current}\n\n${part}`;
      }
    }
  }
  if (current !== "") pieces.push(current);
  return pieces;
}

/** Splits one Markdown document at its headings, and long sections at paragraph boundaries. */
export function parseHelpDocument(file: string, markdown: string): ReadonlyArray<HelpSection> {
  const sections: HelpSection[] = [];
  const headings: string[] = [];
  let title = file;
  let body: string[] = [];
  let fenced = false;

  const flush = () => {
    const text = body.join("\n").trim();
    body = [];
    if (text === "") return;
    // A heading that skips a level leaves a hole; the path names only the headings that exist.
    const section = headings.filter((heading) => heading !== undefined).join(" ▸ ") || title;
    for (const piece of packBlocks(text, HELP_SECTION_MAX_CHARS)) {
      sections.push({ file, title, section, settingsPaths: settingsPathsIn(piece), text: piece });
    }
  };

  for (const line of markdown.split(LINE_BREAK)) {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading === null) {
      body.push(line);
      continue;
    }
    flush();
    const level = heading[1]!.length;
    const text = heading[2]!.replace(MARKDOWN_MARKS, "");
    headings.length = level - 1;
    headings[level - 1] = text;
    if (level === 1) title = text;
  }
  flush();
  return sections;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "can",
  "do",
  "does",
  "for",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "the",
  "to",
  "was",
  "what",
  "when",
  "where",
  "with",
]);

const SUFFIXES = ["ations", "ation", "ings", "ing", "ies", "ied", "es", "ed", "s"] as const;

const stem = (word: string) => {
  for (const suffix of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
};

/** Lower-case word stems; `defaultAutoPull` yields `default`, `auto`, `pull` and `defaultautopull`. */
export function helpTerms(text: string): ReadonlyArray<string> {
  const terms: string[] = [];
  for (const word of text.match(WORD) ?? []) {
    const parts = word.replace(CAMEL_BOUNDARY, "$1 $2").split(" ");
    const candidates = parts.length > 1 ? [...parts, word] : parts;
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      if (lower.length >= 2 && !STOP_WORDS.has(lower)) terms.push(stem(lower));
    }
  }
  return terms;
}

interface IndexedSection {
  readonly section: HelpSection;
  readonly frequencies: ReadonlyMap<string, number>;
  readonly length: number;
}

export interface HelpIndex {
  readonly sections: ReadonlyArray<IndexedSection>;
  readonly documents: ReadonlyArray<{ readonly file: string; readonly title: string }>;
  readonly averageLength: number;
  readonly documentFrequency: ReadonlyMap<string, number>;
}

/** A heading names what a section is about, so its words count three times. */
const HEADING_WEIGHT = 3;

export function buildHelpIndex(sections: ReadonlyArray<HelpSection>): HelpIndex {
  const documentFrequency = new Map<string, number>();
  const indexed = sections.map((section): IndexedSection => {
    const frequencies = new Map<string, number>();
    const add = (term: string, weight: number) =>
      frequencies.set(term, (frequencies.get(term) ?? 0) + weight);
    for (const term of helpTerms(section.text)) add(term, 1);
    for (const term of helpTerms(`${section.title} ${section.section}`)) add(term, HEADING_WEIGHT);
    for (const term of frequencies.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
    return {
      section,
      frequencies,
      length: [...frequencies.values()].reduce((sum, count) => sum + count, 0),
    };
  });
  const documents = new Map<string, string>();
  for (const { file, title } of sections) if (!documents.has(file)) documents.set(file, title);
  return {
    sections: indexed,
    documents: [...documents].map(([file, title]) => ({ file, title })),
    averageLength:
      indexed.length === 0 ? 0 : indexed.reduce((sum, s) => sum + s.length, 0) / indexed.length,
    documentFrequency,
  };
}

// Standard BM25 constants.
const BM25_K1 = 1.2;
const BM25_B = 0.75;

/** The best-matching sections, most relevant first; none when no section shares a word with the query. */
export function searchHelpIndex(
  index: HelpIndex,
  query: string,
  limit: number,
): ReadonlyArray<HelpSection> {
  const terms = [...new Set(helpTerms(query))];
  if (terms.length === 0 || index.sections.length === 0) return [];
  const total = index.sections.length;
  const scored: Array<{ readonly section: HelpSection; readonly score: number }> = [];
  for (const entry of index.sections) {
    let score = 0;
    let matched = 0;
    for (const term of terms) {
      const frequency = entry.frequencies.get(term) ?? 0;
      if (frequency === 0) continue;
      matched += 1;
      const documents = index.documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (total - documents + 0.5) / (documents + 0.5));
      const norm = 1 - BM25_B + (BM25_B * entry.length) / index.averageLength;
      score += (idf * frequency * (BM25_K1 + 1)) / (frequency + BM25_K1 * norm);
    }
    if (matched === 0) continue;
    // A section that answers every word of the question outranks one that repeats a single word.
    scored.push({ section: entry.section, score: score * (0.5 + 0.5 * (matched / terms.length)) });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ section }) => section);
}
