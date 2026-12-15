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

const INLINE_LIMIT = 120;
const PATTERN_SPECIALS = /[.*+?^${}()|[\]\\]/g;
const escapeForPattern = (text: string) => text.replace(PATTERN_SPECIALS, "\\$&");
// The label line goes with the block: one line has room for one attribution, not two.
const FENCED_BLOCK = new RegExp(
  `(?:${escapeForPattern(HOUSTON_ISSUE_UNTRUSTED_LABEL)}\\n)?<<<HOUSTON-UNTRUSTED from ([^\\n]*?)>>>\\n([\\s\\S]*?)\\n<<<HOUSTON-UNTRUSTED-END>>>`,
  "g",
);

/**
 * Words a tracker's author or a webhook's sender wrote. It is not a string on purpose: put in a
 * template or a sum it becomes the bounded, attributed, fenced block `quoteUntrusted` makes, so
 * a brief, a question or a title built from it can never carry the words as the file's own. The
 * words themselves are `raw`, which a file reaches for by name when it must parse them.
 */
export class Untrusted {
  readonly #source: string;
  readonly #raw: string;
  constructor(source: string, raw: string) {
    this.#source = source;
    this.#raw = raw;
  }
  /** Where the words came from, for the label of the block. */
  get source(): string {
    return this.#source;
  }
  /** The words as written, unbounded and unfenced: whatever is done with them is the file's doing. */
  get raw(): string {
    return this.#raw;
  }
  toString(): string {
    return quoteUntrusted(this.#source, this.#raw);
  }
  toJSON(): string {
    return this.toString();
  }
  [Symbol.toPrimitive](): string {
    return this.toString();
  }
}

export const isUntrusted = (value: unknown): value is Untrusted => value instanceof Untrusted;

/**
 * What a stranger can fill with words: prose, but also the names a tracker lets anyone choose
 * (a label, a branch, a login). Identifiers Houston or the host assigns (`number`, `url`, `key`,
 * `state`, dates) stay plain. The states of an issue are the tracker's workflow, which a file
 * passes back to `setState`, so they stay plain as well.
 */
const TEXT_FIELDS: ReadonlySet<string> = new Set([
  "title",
  "body",
  "detail",
  "query",
  "name",
  "login",
  "headBranch",
  "baseBranch",
  "actors",
  "description",
]);
/** Records whose every value is a stranger's words, each named by its key: a request's headers. */
const NAMED_TEXT_RECORDS: ReadonlyMap<string, string> = new Map([["headers", "header"]]);
const PLAIN_PARENTS: ReadonlySet<string> = new Set(["states"]);

/** `A` with its prose fields as `Untrusted`, however deep. */
export type WithUntrusted<A> = A extends string
  ? A
  : A extends ReadonlyArray<infer Item>
    ? ReadonlyArray<WithUntrusted<Item>>
    : A extends object
      ? {
          readonly [Key in keyof A]: Key extends "states"
            ? A[Key]
            : Key extends "headers"
              ? A[Key] extends Readonly<Record<string, string>>
                ? { readonly [Name in keyof A[Key]]: Untrusted }
                : WithUntrusted<A[Key]>
              : Key extends
                    | "title"
                    | "body"
                    | "detail"
                    | "query"
                    | "name"
                    | "login"
                    | "headBranch"
                    | "baseBranch"
                    | "actors"
                    | "description"
                ? A[Key] extends string
                  ? Untrusted
                  : A[Key] extends string | null
                    ? Untrusted | null
                    : A[Key] extends string | undefined
                      ? Untrusted | undefined
                      : WithUntrusted<A[Key]>
                : WithUntrusted<A[Key]>;
        }
      : A;

const mapText = (
  value: unknown,
  wrap: (key: string, text: string) => unknown,
  key?: string,
): unknown => {
  if (typeof value === "string") {
    return key !== undefined && TEXT_FIELDS.has(key) ? wrap(key, value) : value;
  }
  if (key !== undefined && PLAIN_PARENTS.has(key)) return value;
  const valueLabel = key === undefined ? undefined : NAMED_TEXT_RECORDS.get(key);
  if (
    valueLabel !== undefined &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !isUntrusted(value)
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([name, field]) => [
        name,
        typeof field === "string" ? wrap(`${valueLabel} ${name}`, field) : field,
      ]),
    );
  }
  if (Array.isArray(value)) return value.map((item) => mapText(item, wrap, key));
  if (value !== null && typeof value === "object" && !isUntrusted(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, field]) => [name, mapText(field, wrap, name)]),
    );
  }
  return value;
};

/** `value` with every prose field wrapped, labelled `<what> <field>` as `what` and the field say. */
export const withUntrusted = <A>(what: string, value: A): WithUntrusted<A> =>
  mapText(value, (key, text) => new Untrusted(`${what} ${key}`, text)) as WithUntrusted<A>;

/** The inverse of `withUntrusted`: what the encoded form of a value holds. */
export const withoutUntrusted = (value: unknown): unknown => {
  if (isUntrusted(value)) return value.raw;
  if (Array.isArray(value)) return value.map(withoutUntrusted);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, field]) => [name, withoutUntrusted(field)]),
    );
  }
  return value;
};

/** Square brackets become fullwidth, so words cannot close the attribution they sit in. */
const OPENING_BRACKET = /\[/g;
const CLOSING_BRACKET = /\]/g;
const bracketsOut = (text: string): string =>
  text.replace(OPENING_BRACKET, "［").replace(CLOSING_BRACKET, "］");
const WHITESPACE_RUN = /\s+/g;

/**
 * `text` for a place that shows one line (a title, a label): each fenced block becomes the
 * attributed words cut short, so the line still says whose they are.
 */
export const inlineUntrusted = (text: string): string =>
  text.replace(FENCED_BLOCK, (_block, source: string, words: string) => {
    const line = words.replace(WHITESPACE_RUN, " ").trim();
    const cut = line.length > INLINE_LIMIT ? `${line.slice(0, INLINE_LIMIT)}…` : line;
    return `[untrusted, ${bracketsOut(source)}: ${bracketsOut(cut)}]`;
  });

/** Text a file puts into a brief: a block made of `Untrusted` words stays the block it is. */
export const forBrief = (value: string | Untrusted): string => `${value}`;

/** Text a file puts into a title or a label: one line, untrusted words attributed. */
export const forTitle = (value: string | Untrusted): string => inlineUntrusted(`${value}`);
