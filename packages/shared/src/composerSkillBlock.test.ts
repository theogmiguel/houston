import { describe, expect, it } from "vite-plus/test";

import {
  detectSkillExpandTrigger,
  skillBlockLineCount,
  skillNameFromBlockInfo,
  unwrapSkillBlocks,
  wrapSkillBlock,
} from "./composerSkillBlock.ts";

describe("detectSkillExpandTrigger", () => {
  it.each([
    [":", ""],
    [":td", "td"],
    ["use :tdd", "tdd"],
    ["line one\n:ai-memory.x", "ai-memory.x"],
    ["Fix it :3", "3"],
  ])("opens for %j with query %j", (text, query) => {
    const trigger = detectSkillExpandTrigger(text, text.length);
    expect(trigger?.query).toBe(query);
    expect(text.slice(trigger!.rangeStart, trigger!.rangeEnd)).toBe(`:${query}`);
  });

  it.each([
    ["10:30", "a time"],
    ["at 10:30", "a time after a space"],
    ["https://x", "a URL"],
    ["see https:", "a URL scheme"],
    ["mailto:a", "a scheme"],
    ["a:b", "a colon inside a word"],
    [":smile:", "a closed emoji shortcode"],
    [":)", "an emoticon"],
    [":/", "an emoticon"],
    ["::", "two colons"],
    [":-)", "a nose emoticon"],
    ["Notion:create", "a plugin-qualified name typed in full"],
    ["`:td", "an unfinished code span"],
    ["`code` and `:td", "a second code span"],
    ["```\n:td", "a fenced block"],
    ["```skill:tdd\nbody\n:td", "an expanded skill body"],
    ["~~~\n:td", "a tilde fence"],
  ])("does not open for %s (%s)", (text) => {
    expect(detectSkillExpandTrigger(text, text.length)).toBeNull();
  });

  it("opens again after a fenced block closes", () => {
    const text = "```\ncode\n```\n:td";
    expect(detectSkillExpandTrigger(text, text.length)?.query).toBe("td");
  });

  it("opens after a closed code span on the same line", () => {
    const text = "`x` :td";
    expect(detectSkillExpandTrigger(text, text.length)?.query).toBe("td");
  });

  it("reads the word before the caret when text follows it", () => {
    expect(detectSkillExpandTrigger(":td tail", 3)).toEqual({
      query: "td",
      rangeStart: 0,
      rangeEnd: 3,
    });
  });

  it("clamps a caret outside the text", () => {
    expect(detectSkillExpandTrigger(":a", 99)?.query).toBe("a");
    expect(detectSkillExpandTrigger(":a", Number.NaN)?.query).toBe("a");
  });
});

describe("skill blocks", () => {
  it("wraps a body and unwraps it to the same text", () => {
    const body = "# TDD\n\nWrite the test first.";
    const wrapped = wrapSkillBlock("tdd", body);
    expect(wrapped).toBe("```skill:tdd\n# TDD\n\nWrite the test first.\n```");
    expect(unwrapSkillBlocks(`Before\n${wrapped}\nAfter`)).toBe(`Before\n${body}\nAfter`);
  });

  it("fences longer than any fence in the body", () => {
    const body = "Example:\n```ts\nconst a = 1;\n```\n````\nx\n````";
    const wrapped = wrapSkillBlock("tdd", body);
    expect(wrapped.startsWith("`````skill:tdd\n")).toBe(true);
    expect(unwrapSkillBlocks(wrapped)).toBe(body);
  });

  it("keeps plugin-qualified names", () => {
    expect(skillNameFromBlockInfo("skill:Notion:create-page")).toBe("Notion:create-page");
    expect(skillNameFromBlockInfo(" skill:tdd ")).toBe("tdd");
  });

  it.each(["skill:", "skill", "ts", "skill:a b", ""])("%j is not a skill block info", (info) => {
    expect(skillNameFromBlockInfo(info)).toBeNull();
  });

  it("leaves ordinary code blocks untouched", () => {
    const text = "```ts\nconst a = 1;\n```";
    expect(unwrapSkillBlocks(text)).toBe(text);
  });

  it("does not unwrap a skill fence inside an ordinary code block", () => {
    const text = "````md\n```skill:tdd\nbody\n```\n````";
    expect(unwrapSkillBlocks(text)).toBe(text);
  });

  it("unwraps several blocks and keeps the prose between them", () => {
    const text = `${wrapSkillBlock("a", "one")}\nmiddle\n${wrapSkillBlock("b", "two")}`;
    expect(unwrapSkillBlocks(text)).toBe("one\nmiddle\ntwo");
  });

  it("runs an unterminated block to the end of the text", () => {
    expect(unwrapSkillBlocks("hi\n```skill:tdd\nbody\nmore")).toBe("hi\nbody\nmore");
  });

  it("counts body lines", () => {
    expect(skillBlockLineCount("")).toBe(0);
    expect(skillBlockLineCount("a")).toBe(1);
    expect(skillBlockLineCount("a\nb\nc")).toBe(3);
  });
});
