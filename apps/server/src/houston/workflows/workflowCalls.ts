// What a workflow file's `workflow(...)` calls declare, read from the code's tokens without running
// it. The approval view lists what comes out, so every spelling this reader does not recognise
// exactly is reported as `computed`, never as the narrower literal it resembles.

type TokenKind = "id" | "str" | "num" | "punct" | "template";

interface Token {
  readonly kind: TokenKind;
  /** The text of an identifier or punctuation mark, the value of a string. */
  readonly text: string;
  /** A template piece that ends where a substitution opens. */
  readonly opens?: boolean;
  /** A template piece that starts where a substitution closes. */
  readonly continues?: boolean;
}

const IDENTIFIER_START = /[A-Za-z_$\u0080-￿]/;
const IDENTIFIER_PART = /[\w$\u0080-￿]/;
const DIGIT = /[0-9]/;
const NUMBER_PART = /[\w.]/;
// After these a `/` starts a regular expression, after any other word it divides.
const REGEX_AFTER_WORD = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/** The ways the code spells what a `workflow(...)` call declares, by what the approval view reports. */
export interface WorkflowCalls {
  /** `threads:send`, `mergeQueue:enqueue`; `computed` for any spelling that is not a plain literal. */
  readonly permissions: ReadonlyArray<string>;
  /**
   * The workflows this code starts or invokes, as the identifier its call passes. `computed` when
   * the call passes anything else, or names `invoke` or `start` in a way this reader cannot follow.
   */
  readonly starts: ReadonlyArray<string>;
  /** The name each `const X = workflow("name", …)` gives its identifier. */
  readonly defines: ReadonlyArray<readonly [string, string]>;
}

/**
 * Splits `code` into tokens, leaving comments out. A template's text is one `template` token per
 * piece, and what its substitutions hold is tokenized like any other code.
 */
const tokenize = (code: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = [];
  // `true` for a `${` that opened a substitution, `false` for any other `{`.
  const braces: Array<boolean> = [];
  let at = 0;
  const readString = (quote: string) => {
    let value = "";
    at += 1;
    while (at < code.length && code[at] !== quote) {
      if (code[at] === "\\") {
        value += code[at + 1] ?? "";
        at += 2;
      } else {
        value += code[at];
        at += 1;
      }
    }
    at += 1;
    tokens.push({ kind: "str", text: value });
  };
  // Reads a template's text from just after the opening backtick or the closing `}` of a
  // substitution, to the next `${` or the closing backtick. A template with no substitution is
  // a plain string.
  const readTemplate = (opening: boolean) => {
    let value = "";
    while (at < code.length) {
      const char = code[at]!;
      if (char === "\\") {
        value += code[at + 1] ?? "";
        at += 2;
      } else if (char === "`") {
        at += 1;
        tokens.push(
          opening
            ? { kind: "str", text: value }
            : { kind: "template", text: value, continues: true },
        );
        return;
      } else if (char === "$" && code[at + 1] === "{") {
        at += 2;
        braces.push(true);
        tokens.push({
          kind: "template",
          text: value,
          opens: true,
          ...(opening ? {} : { continues: true }),
        });
        return;
      } else {
        value += char;
        at += 1;
      }
    }
  };
  const regexAllowed = () => {
    const last = tokens.at(-1);
    if (last === undefined) return true;
    if (last.kind === "str" || last.kind === "num") return false;
    if (last.kind === "template") return true;
    if (last.kind === "id") return REGEX_AFTER_WORD.has(last.text);
    return ![")", "]", "}"].includes(last.text);
  };
  while (at < code.length) {
    const char = code[at]!;
    const next = code[at + 1];
    if (/\s/.test(char)) {
      at += 1;
    } else if (char === "/" && next === "/") {
      while (at < code.length && code[at] !== "\n") at += 1;
    } else if (char === "/" && next === "*") {
      const end = code.indexOf("*/", at + 2);
      at = end === -1 ? code.length : end + 2;
    } else if (char === '"' || char === "'") {
      readString(char);
    } else if (char === "`") {
      at += 1;
      readTemplate(true);
    } else if (char === "}" && braces.at(-1) === true) {
      braces.pop();
      at += 1;
      readTemplate(false);
    } else if (char === "/" && regexAllowed()) {
      at += 1;
      let inClass = false;
      while (at < code.length && (inClass || code[at] !== "/") && code[at] !== "\n") {
        if (code[at] === "\\") at += 1;
        else if (code[at] === "[") inClass = true;
        else if (code[at] === "]") inClass = false;
        at += 1;
      }
      at += 1;
      while (at < code.length && IDENTIFIER_PART.test(code[at]!)) at += 1;
      tokens.push({ kind: "num", text: "regex" });
    } else if (IDENTIFIER_START.test(char)) {
      const start = at;
      while (at < code.length && IDENTIFIER_PART.test(code[at]!)) at += 1;
      tokens.push({ kind: "id", text: code.slice(start, at) });
    } else if (DIGIT.test(char)) {
      const start = at;
      while (at < code.length && NUMBER_PART.test(code[at]!)) at += 1;
      tokens.push({ kind: "num", text: code.slice(start, at) });
    } else if (char === "." && code.startsWith("...", at)) {
      at += 3;
      tokens.push({ kind: "punct", text: "..." });
    } else if (char === "{") {
      braces.push(false);
      at += 1;
      tokens.push({ kind: "punct", text: "{" });
    } else if (char === "}") {
      braces.pop();
      at += 1;
      tokens.push({ kind: "punct", text: "}" });
    } else {
      at += 1;
      tokens.push({ kind: "punct", text: char });
    }
  }
  return tokens;
};

const OPENERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const isPunct = (token: Token | undefined, text: string) =>
  token !== undefined && token.kind === "punct" && token.text === text;
const isWord = (token: Token | undefined, text: string) =>
  token !== undefined && token.kind === "id" && token.text === text;

/** The index of the bracket that closes the one at `open`, or -1 when the code never closes it. */
const closing = (tokens: ReadonlyArray<Token>, open: number): number => {
  const stack: Array<string> = [];
  for (let index = open; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind === "template") continue;
    if (token.kind !== "punct") continue;
    const closer = OPENERS[token.text];
    if (closer !== undefined) stack.push(closer);
    else if (token.text === ")" || token.text === "]" || token.text === "}") {
      if (stack.pop() !== token.text) return -1;
      if (stack.length === 0) return index;
    }
  }
  return -1;
};

/**
 * Splits `tokens[from, to)` at the commas that are not inside a bracket or a template
 * substitution. A trailing comma adds no empty piece.
 */
const splitTopLevel = (
  tokens: ReadonlyArray<Token>,
  from: number,
  to: number,
): ReadonlyArray<ReadonlyArray<Token>> => {
  const pieces: Array<Array<Token>> = [[]];
  let depth = 0;
  let substitutions = 0;
  for (let index = from; index < to; index++) {
    const token = tokens[index]!;
    if (token.kind === "template") {
      substitutions += (token.opens === true ? 1 : 0) - (token.continues === true ? 1 : 0);
    } else if (token.kind === "punct" && OPENERS[token.text] !== undefined) {
      depth += 1;
    } else if (
      token.kind === "punct" &&
      (token.text === ")" || token.text === "]" || token.text === "}")
    ) {
      depth -= 1;
    } else if (token.kind === "punct" && token.text === "," && depth === 0 && substitutions === 0) {
      pieces.push([]);
      continue;
    }
    pieces.at(-1)!.push(token);
  }
  if (pieces.at(-1)!.length === 0) pieces.pop();
  return pieces;
};

/** The words of a `threads` or `mergeQueue` value spelled as one string or a list of strings. */
const wordsOf = (value: ReadonlyArray<Token>): ReadonlyArray<string> | undefined => {
  if (value.length === 1 && value[0]!.kind === "str") return [value[0]!.text];
  if (value.length < 2 || !isPunct(value[0], "[") || !isPunct(value.at(-1), "]")) return undefined;
  const words: Array<string> = [];
  for (const item of splitTopLevel(value, 1, value.length - 1)) {
    if (item.length !== 1 || item[0]!.kind !== "str") return undefined;
    words.push(item[0]!.text);
  }
  return words.length === 0 ? undefined : words;
};

/** The permissions an object literal spells as `{ threads: "send", mergeQueue: ["enqueue"] }`. */
const permissionsOfObject = (value: ReadonlyArray<Token>): ReadonlyArray<string> => {
  if (value.length < 2 || !isPunct(value[0], "{") || closing(value, 0) !== value.length - 1) {
    return ["computed"];
  }
  const found: Array<string> = [];
  for (const entry of splitTopLevel(value, 1, value.length - 1)) {
    const key = entry[0];
    const words = wordsOf(entry.slice(2));
    if (
      key === undefined ||
      key.kind !== "id" ||
      (key.text !== "threads" && key.text !== "mergeQueue") ||
      !isPunct(entry[1], ":") ||
      words === undefined
    ) {
      return ["computed"];
    }
    for (const word of words) found.push(`${key.text}:${word}`);
  }
  return found;
};

/** The permissions a `workflow` call's options declare, from its tokens. */
const permissionsOfOptions = (options: ReadonlyArray<Token> | undefined): ReadonlyArray<string> => {
  if (options === undefined) return [];
  if (
    options.length < 2 ||
    !isPunct(options[0], "{") ||
    closing(options, 0) !== options.length - 1
  ) {
    return ["computed"];
  }
  const declared: Array<ReadonlyArray<string>> = [];
  for (const entry of splitTopLevel(options, 1, options.length - 1)) {
    const first = entry[0]!;
    if (isPunct(first, "[") || isPunct(first, "...") || first.kind === "template")
      return ["computed"];
    if (first.kind === "str") {
      // A quoted `permissions` key is a declaration the plain reading would not see.
      if (first.text === "permissions") return ["computed"];
      continue;
    }
    if (isWord(first, "permissions")) {
      if (!isPunct(entry[1], ":")) return ["computed"];
      declared.push(permissionsOfObject(entry.slice(2)));
      continue;
    }
    // `get permissions() {…}`, `async permissions() {…}`: the key is not the first word.
    if (entry.slice(0, 3).some((token) => isWord(token, "permissions"))) return ["computed"];
  }
  // A second declaration overrides the first, and which one wins is not for this reading to say.
  if (declared.length > 1) return ["computed"];
  return declared[0] ?? [];
};

/** The tokens of each argument of the call whose `(` is at `open`; undefined when it never closes. */
const argumentsOf = (tokens: ReadonlyArray<Token>, open: number) => {
  const end = closing(tokens, open);
  return end === -1 ? undefined : splitTopLevel(tokens, open + 1, end);
};

/** What a call's argument names when it is one plain identifier, as `computed` otherwise. */
const identifierOf = (argument: ReadonlyArray<Token> | undefined): string =>
  argument !== undefined && argument.length === 1 && argument[0]!.kind === "id"
    ? argument[0]!.text
    : "computed";

const WORKFLOW_VERBS = new Set(["workflow", "invoke"]);

/**
 * Reads `code`, JavaScript with its imports blanked out, for what its `workflow(...)` calls
 * declare and which other workflows it may start. Spellings it cannot follow, such as the
 * workflow function renamed, reached by a computed key or passed around as a value, are reported
 * as `computed`.
 */
export const readWorkflowCalls = (code: string): WorkflowCalls => {
  const tokens = tokenize(code);
  const permissions = new Set<string>();
  const starts = new Set<string>();
  const defines: Array<readonly [string, string]> = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const next = tokens[index + 1];
    if (
      (token.kind === "str" && WORKFLOW_VERBS.has(token.text)) ||
      (token.kind === "str" && token.text === "start")
    ) {
      // `Houston["workflow"](…)` reaches the same function by a spelling no call pattern sees.
      if (isPunct(tokens[index - 1], "[") && isPunct(next, "]")) {
        permissions.add("computed");
        starts.add("computed");
      }
      continue;
    }
    if (token.kind !== "id") continue;
    if (token.text === "workflow") {
      if (!isPunct(next, "(")) {
        // \`const make = workflow\`, \`{ workflow: make }\`: the function under another name.
        permissions.add("computed");
        starts.add("computed");
        continue;
      }
      const call = argumentsOf(tokens, index + 1);
      if (call === undefined) {
        permissions.add("computed");
        continue;
      }
      for (const word of permissionsOfOptions(call[1])) permissions.add(word);
      const name = call[0];
      // `const X = workflow("name", …)` and `const X = Houston.workflow("name", …)`.
      let before = index - 1;
      while (isPunct(tokens[before], ".") && tokens[before - 1]?.kind === "id") before -= 2;
      const bound = tokens[before - 1];
      if (
        isPunct(tokens[before], "=") &&
        bound?.kind === "id" &&
        name !== undefined &&
        name.length === 1 &&
        name[0]!.kind === "str"
      ) {
        defines.push([bound.text, name[0]!.text]);
      }
      continue;
    }
    if (token.text === "invoke" || (token.text === "start" && isPunct(next, "("))) {
      if (!isPunct(next, "(")) {
        starts.add("computed");
        continue;
      }
      const call = argumentsOf(tokens, index + 1);
      if (call === undefined) {
        starts.add("computed");
        continue;
      }
      // `invoke(name, definition, payload)` and `start(definition, payload, options)`; a call
      // of another `start`, such as a timer's, has fewer arguments than these.
      if (token.text === "start" && call.length < 2) continue;
      starts.add(identifierOf(call[token.text === "invoke" ? 1 : 0]));
    }
  }
  return {
    permissions: [...permissions].toSorted(),
    starts: [...starts].toSorted(),
    defines,
  };
};
