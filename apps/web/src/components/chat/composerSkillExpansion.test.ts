import { describe, expect, it } from "vite-plus/test";
import { unwrapSkillBlocks } from "@houston-app/shared/composerSkillBlock";

import {
  formatSkillKilobytes,
  skillExpandMenuItems,
  skillExpansionReplacement,
  skillExpansionText,
  skillTruncationNotice,
} from "./composerSkillExpansion";

const skill = (overrides: Partial<Parameters<typeof skillExpansionText>[0]> = {}) => ({
  name: "tdd",
  body: "# TDD\n\nTest first.\n",
  totalBytes: 40,
  limitBytes: 65_536,
  truncated: false,
  ...overrides,
});

describe("skill expansion text", () => {
  it("is the body when nothing was cut", () => {
    expect(skillExpansionText(skill())).toBe("# TDD\n\nTest first.");
  });

  it("ends with the limit and the file size when the body was cut", () => {
    const cut = skill({ truncated: true, totalBytes: 120_000 });
    expect(skillExpansionText(cut)).toBe(
      "# TDD\n\nTest first.\n\n[Truncated at 64 KB; the skill file is 117 KB.]",
    );
    expect(skillTruncationNotice(cut)).toContain("64 KB");
  });

  it("rounds a small size up to one KB", () => {
    expect(formatSkillKilobytes(10)).toBe("1 KB");
  });
});

describe("skill expansion replacement", () => {
  it("wraps a block that unwraps to the body", () => {
    const replacement = skillExpansionReplacement({
      skill: skill(),
      textBefore: "",
      asBlock: true,
    });
    expect(replacement.startsWith("```skill:tdd\n")).toBe(true);
    expect(replacement.endsWith("\n```\n")).toBe(true);
    expect(unwrapSkillBlocks(replacement)).toBe("# TDD\n\nTest first.\n");
  });

  it("starts the block on its own line after prose", () => {
    const replacement = skillExpansionReplacement({
      skill: skill(),
      textBefore: "Use ",
      asBlock: true,
    });
    expect(replacement.startsWith("\n```skill:tdd")).toBe(true);
  });

  it("does not add a blank line after a newline", () => {
    const replacement = skillExpansionReplacement({
      skill: skill(),
      textBefore: "Use it\n",
      asBlock: true,
    });
    expect(replacement.startsWith("```skill:tdd")).toBe(true);
  });

  it("inserts plain text when blocks are unavailable", () => {
    expect(skillExpansionReplacement({ skill: skill(), textBefore: "x", asBlock: false })).toBe(
      "# TDD\n\nTest first.\n",
    );
  });
});

describe("skill expand menu", () => {
  it("leaves out skills that have no file to read, such as ACP registry skills", () => {
    const items = skillExpandMenuItems({
      skills: [
        { name: "tdd", path: "/home/u/.claude/skills/tdd/SKILL.md", enabled: true },
        { name: "triage", path: "C:\\Users\\u\\skills\\triage\\SKILL.md", enabled: true },
        { name: "remote", path: "acp://skill/remote", enabled: true },
      ],
      provider: "claudeAgent" as never,
      query: "",
      t: ((text: string) => text) as never,
    });
    expect(items.map((item) => item.label)).toEqual([":tdd", ":triage"]);
  });
});
