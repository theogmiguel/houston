import { describe, expect, it } from "vite-plus/test";

import { deriveThreadTitleSeed, threadTitleTextFromPrompt } from "./threadTitle.ts";

describe("threadTitleTextFromPrompt", () => {
  it("names a mentioned model by its slug, without the reference syntax", () => {
    expect(threadTitleTextFromPrompt("Delegate to model:codex/gpt-6.1-sol and report back")).toBe(
      "Delegate to gpt-6.1-sol and report back",
    );
    expect(
      threadTitleTextFromPrompt("model:opencode/anthropic/opus, then model:codex/gpt-5.4."),
    ).toBe("anthropic/opus, then gpt-5.4.");
  });
});

describe("thread titles carry no Markdown syntax", () => {
  it("titles a prompt that is mostly a skill by its words", () => {
    const prompt =
      "# Review checklist\n\n1. Read the diff end to end\n2. Run the **focused** tests\n\n```ts\nexpect(1).toBe(1);\n```";
    expect(threadTitleTextFromPrompt(prompt)).toBe(
      "Review checklist Read the diff end to end Run the focused tests expect(1).toBe(1);",
    );
    expect(
      deriveThreadTitleSeed({ text: prompt, attachments: [] }).startsWith("Review checklist Read"),
    ).toBe(true);
  });

  it.each([
    ["## Heading two", "Heading two"],
    ["> quoted *point*", "quoted point"],
    ["- [x] done item", "done item"],
    ["* bullet", "bullet"],
    ["3) third", "third"],
    ["see [the docs](https://x.dev/a_b) and ![logo](l.png)", "see the docs and logo"],
    ["run `pnpm test` now", "run pnpm test now"],
    ["__bold__ and _soft_ and ~~gone~~", "bold and soft and gone"],
    ["---\nafter the rule", "after the rule"],
    ["~~~\nbody\n~~~", "body"],
  ])("strips %j", (prompt, expected) => {
    expect(threadTitleTextFromPrompt(prompt)).toBe(expected);
  });

  it.each([
    "fix snake_case_names and my_var",
    "compute 2 * 3 * 4",
    "price is 5 - 3",
    "files in src/*.ts and src/**/*.ts",
    "ratio 1:2 #hashtag",
    "version 1.2.3 released",
  ])("leaves ordinary prose %j alone", (prompt) => {
    expect(threadTitleTextFromPrompt(prompt)).toBe(prompt);
  });
});
