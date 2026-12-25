// Outside text that reaches a prompt must not be able to close, or forge, one of Houston's
// `<<<HOUSTON-…` / `HOUSTON-…>>>` markers. A model reads lookalike characters as the real ones, so
// both functions fold those before matching.

const FORMAT_CHARS = /\p{Cf}/gu;
const DASH_CHARS = /[\p{Pd}−]/gu;
const RIGHT_ANGLE_MARKS = /[›〉⟩❯]/gu;
const RIGHT_DOUBLE_ANGLE_MARKS = /[≫»]/gu;
const LEFT_ANGLE_MARKS = /[‹〈⟨❮]/gu;
const LEFT_DOUBLE_ANGLE_MARKS = /[≪«]/gu;

/** Width variants, invisible characters, and dash and angle-quote lookalikes folded to ASCII. */
const fold = (value: string): string =>
  value
    .normalize("NFKC")
    .replace(FORMAT_CHARS, "")
    .replace(DASH_CHARS, "-")
    .replace(RIGHT_ANGLE_MARKS, ">")
    .replace(RIGHT_DOUBLE_ANGLE_MARKS, ">>")
    .replace(LEFT_ANGLE_MARKS, "<")
    .replace(LEFT_DOUBLE_ANGLE_MARKS, "<<");

// The lookarounds here and below let a match begin only where a run of brackets or spaces begins:
// retrying from each position of a long run takes seconds.
const FENCE_OPENING = /(?<!<)<{3,}\s*(HOUSTON-)/gi;
const FENCE_CLOSING = /(HOUSTON-[A-Z0-9_-]*)\s*>{3,}/gi;

/** The whole text folded, with every marker shortened: `HOUSTON‐X›››` becomes `HOUSTON-X>>`. */
export const foldAndDefangFences = (value: string): string =>
  fold(value).replace(FENCE_OPENING, "<<$1").replace(FENCE_CLOSING, "$1>>");

/**
 * Shortens the markers whose name matches `names`, and leaves every other character as written:
 * only the angle brackets of a matching marker change.
 */
export const defangMarkers = (value: string, names = "HOUSTON-"): string => {
  // The folded text, and for each of its code units the span of `value` it came from.
  let folded = "";
  const starts: Array<number> = [];
  const ends: Array<number> = [];
  let index = 0;
  for (const char of value) {
    const read = fold(char);
    for (let unit = 0; unit < read.length; unit += 1) {
      starts.push(index);
      ends.push(index + char.length);
    }
    folded += read;
    index += char.length;
  }
  const marker = new RegExp(
    `(?<!<)(<{3,})(?=\\s*${names})|(?=>{3})(?<!>)(?<=${names}[A-Z0-9_ -]*(?<![ ])\\s*)(>{3,})`,
    "gi",
  );
  let result = "";
  let copied = 0;
  for (const match of folded.matchAll(marker)) {
    const from = starts[match.index]!;
    result += value.slice(copied, from) + (match[1] === undefined ? ">>" : "<<");
    copied = ends[match.index + match[0].length - 1]!;
  }
  return result + value.slice(copied);
};
