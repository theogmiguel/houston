// A person approves a workflow file by reading it, so what they read must be what the file says.
// A terminal or a window obeys some characters instead of showing them: an escape sequence recolours
// or erases earlier lines, a carriage return overwrites the line before it, and bidirectional
// controls reorder what follows. This turns each of them into a visible `\u{…}` and says that it did.

interface Kind {
  readonly label: string;
  readonly matches: (code: number) => boolean;
}

// Tab and line feed are how code is laid out; every other character that is not shown is escaped.
const KINDS: ReadonlyArray<Kind> = [
  { label: "carriage returns", matches: (code) => code === 0x0d },
  { label: "ANSI escape sequences", matches: (code) => code === 0x1b || code === 0x9b },
  {
    label: "bidirectional text controls",
    matches: (code) =>
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069),
  },
  {
    label: "invisible characters",
    matches: (code) =>
      (code >= 0x200b && code <= 0x200d) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x2060 ||
      code === 0xfeff ||
      code === 0x00ad,
  },
  {
    label: "other control characters",
    matches: (code) =>
      (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f),
  },
];

export interface ReviewText {
  /** The text with each character a terminal would act on written out as `\u{…}`. */
  readonly text: string;
  /** What was escaped, by kind, for the person to be told. Empty when the text was shown as it is. */
  readonly flags: ReadonlyArray<string>;
}

/** `value` as a person can safely read it, and which kinds of hidden characters it held. */
export const forReview = (value: string): ReviewText => {
  const found = new Set<string>();
  let text = "";
  // A CRLF line ending is a line ending, as it is where the file is hashed; only a carriage
  // return that is not followed by a line feed can overwrite what was shown before it.
  for (const character of value.replaceAll("\r\n", "\n")) {
    const code = character.codePointAt(0)!;
    const kind = KINDS.find((candidate) => candidate.matches(code));
    if (kind === undefined) {
      text += character;
      continue;
    }
    found.add(kind.label);
    text += `\\u{${code.toString(16).toUpperCase().padStart(4, "0")}}`;
  }
  return { text, flags: KINDS.map((kind) => kind.label).filter((label) => found.has(label)) };
};
