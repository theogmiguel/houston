import { assert, it } from "@effect/vitest";

import { forReview } from "./reviewText.ts";

it("plain code, tabs and line feeds are shown as they are", () => {
  const shown = forReview("const a = 1;\n\tconst b = 'é';\n");
  assert.equal(shown.text, "const a = 1;\n\tconst b = 'é';\n");
  assert.deepStrictEqual(shown.flags, []);
});

it("an ANSI escape that would hide earlier lines is written out and flagged", () => {
  const shown = forReview("safe();\n\u001b[2K\u001b[1Ahidden();");
  assert.notInclude(shown.text, "\u001b");
  assert.include(shown.text, "\\u{001B}[2K");
  assert.deepStrictEqual(shown.flags, ["ANSI escape sequences"]);
});

it("a carriage return that overwrites a line is written out and flagged", () => {
  const shown = forReview("approved();\rmalicious();");
  assert.notInclude(shown.text, "\r");
  assert.include(shown.text, "\\u{000D}");
  assert.deepStrictEqual(shown.flags, ["carriage returns"]);
});

it("bidirectional controls, invisible characters and other controls are flagged apart", () => {
  const shown = forReview("a‮b​c\u0007d\u0085e");
  assert.notMatch(shown.text, /[‮​\u0007\u0085]/);
  assert.deepStrictEqual(shown.flags, [
    "bidirectional text controls",
    "invisible characters",
    "other control characters",
  ]);
});

it("a CRLF line ending is a line ending, and only a lone carriage return is flagged", () => {
  const crlf = forReview("const a = 1;\r\nconst b = 2;\r\n");
  assert.equal(crlf.text, "const a = 1;\nconst b = 2;\n");
  assert.deepStrictEqual(crlf.flags, []);
  const mixed = forReview("shown();\r\nhidden();\rovertyped();\r\n");
  assert.include(mixed.text, "hidden();\\u{000D}overtyped();");
  assert.deepStrictEqual(mixed.flags, ["carriage returns"]);
});
