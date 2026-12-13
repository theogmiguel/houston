// Text a tracker's authors wrote reaches an agent's brief only bounded and attributed: cut at a
// stated size, labelled as data, and fenced with the name of where it came from. A workflow file
// is code the person approved; the issue or pull request text it reads is not.
import {
  HOUSTON_ISSUE_TOOL_TEXT_BYTES,
  HOUSTON_ISSUE_UNTRUSTED_LABEL,
} from "../../mcp/toolkits/issues/tools.ts";

/** One piece of tracker text is kept to what an issue tool already allows, so a brief stays readable. */
export const MAX_UNTRUSTED_TEXT_BYTES = HOUSTON_ISSUE_TOOL_TEXT_BYTES;

const TRAILING_REPLACEMENT_CHARS = /�+$/;
const FENCE_OPENING = /<{3,}\s*(HOUSTON-)/gi;
const FENCE_CLOSING = /(HOUSTON-[A-Z0-9_ -]*)\s*>{3,}/gi;

/** Cuts `text` at the byte cap, saying what the cap and the whole size were. */
export const boundText = (text: string): string => {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= MAX_UNTRUSTED_TEXT_BYTES) return text;
  const cut = Buffer.from(text, "utf8")
    .subarray(0, MAX_UNTRUSTED_TEXT_BYTES)
    .toString("utf8")
    .replace(TRAILING_REPLACEMENT_CHARS, "");
  return `${cut}\n. [cut at ${MAX_UNTRUSTED_TEXT_BYTES} bytes; the full text is ${bytes} bytes]`;
};

/** Every text field of a value, however deep, bounded. */
export const boundDeep = <A>(value: A): A => {
  if (typeof value === "string") return boundText(value) as A;
  if (Array.isArray(value)) return value.map(boundDeep) as A;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, boundDeep(field)]),
    ) as A;
  }
  return value;
};

/** A fence marker inside the text would end the fence early, so it is shortened. */
const LINE_BREAKS_AND_CLOSERS = /[\r\n>]+/g;
const defang = (text: string): string =>
  text.normalize("NFKC").replace(FENCE_OPENING, "<<$1").replace(FENCE_CLOSING, "$1>>");

/**
 * `text` as a brief carries tracker words: bounded, labelled as untrusted data, and fenced with
 * `source` (for example `issue acme/app#12 by octocat`).
 */
export const quoteUntrusted = (source: string, text: string): string =>
  [
    HOUSTON_ISSUE_UNTRUSTED_LABEL,
    `<<<HOUSTON-UNTRUSTED from ${defang(source).replace(LINE_BREAKS_AND_CLOSERS, " ")}>>>`,
    defang(boundText(text)),
    "<<<HOUSTON-UNTRUSTED-END>>>",
  ].join("\n");
