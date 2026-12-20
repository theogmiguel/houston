// @effect-diagnostics nodeBuiltinImport:off - reads the repository's docs/user from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  HELP_SECTION_MAX_CHARS,
  buildHelpIndex,
  helpTerms,
  parseHelpDocument,
  searchHelpIndex,
  settingsPathsIn,
  type HelpSection,
} from "./helpDocs.ts";

const USER_DOCS = NodePath.resolve(import.meta.dirname, "../../../../../docs/user");

const realSections = (): ReadonlyArray<HelpSection> =>
  NodeFS.readdirSync(USER_DOCS)
    .filter((name) => name.endsWith(".md"))
    .toSorted()
    .flatMap((name) =>
      parseHelpDocument(
        name.slice(0, -3),
        NodeFS.readFileSync(NodePath.join(USER_DOCS, name), "utf8"),
      ),
    );

describe("parseHelpDocument", () => {
  it("keeps the heading path, ignores headings in code fences and names Settings paths", () => {
    const sections = parseHelpDocument(
      "demo",
      [
        "# Demo page",
        "Intro line.",
        "## Alpha",
        "### Beta",
        "Turn it on in **Settings → General →\nNotifications** now.",
        "```",
        "# not a heading",
        "```",
        "## Gamma",
        "Other text.",
      ].join("\n"),
    );
    expect(sections.map(({ section }) => section)).toEqual([
      "Demo page",
      "Demo page ▸ Alpha ▸ Beta",
      "Demo page ▸ Gamma",
    ]);
    expect(sections[1]?.settingsPaths).toEqual(["Settings ▸ General ▸ Notifications"]);
    expect(sections[1]?.text).toContain("# not a heading");
  });

  it("splits a long section under the cap and repeats a table's header on every piece", () => {
    const rows = Array.from({ length: 120 }, (_, i) => `| \`Ctrl+${i}\` | Command number ${i} |`);
    const sections = parseHelpDocument(
      "keys",
      ["# Keys", "| Shortcut | Command |", "| --- | --- |", ...rows].join("\n"),
    );
    expect(sections.length).toBeGreaterThan(1);
    for (const { text } of sections) {
      expect(text.length).toBeLessThanOrEqual(HELP_SECTION_MAX_CHARS);
      expect(text.startsWith("| Shortcut | Command |\n| --- | --- |")).toBe(true);
    }
    expect(
      sections.flatMap(({ text }) => text.split("\n")).filter((l) => l.includes("Ctrl+")),
    ).toHaveLength(120);
  });
});

describe("parseHelpDocument edge cases", () => {
  it("names only the headings that exist when a heading skips a level", () => {
    const sections = parseHelpDocument("skip", ["# Title", "### Detail", "Body."].join("\n"));
    expect(sections.map(({ section }) => section)).toEqual(["Title ▸ Detail"]);
  });

  it("keeps a fenced code block with blank lines in one piece", () => {
    const filler = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ${"word ".repeat(12)}`);
    const code = ["```sh", "first command", "", "second command", "```"].join("\n");
    const sections = parseHelpDocument(
      "fence",
      ["# Fence", filler.join("\n\n"), code, filler.join("\n\n")].join("\n\n"),
    );
    expect(sections.length).toBeGreaterThan(1);
    for (const { text } of sections) {
      const fences = text.split("\n").filter((line) => line.startsWith("```")).length;
      expect(fences % 2).toBe(0);
    }
    expect(sections.some(({ text }) => text.includes("first command\n\nsecond command"))).toBe(
      true,
    );
  });
});

describe("helpTerms", () => {
  it("splits camelCase names, drops filler words and stems plurals", () => {
    expect(helpTerms("How do I turn on defaultAutoPull notifications?")).toEqual([
      "turn",
      "default",
      "auto",
      "pull",
      "defaultautopull",
      "notific",
    ]);
  });
});

describe("settingsPathsIn", () => {
  it("lists each bold Settings path once, with one arrow style", () => {
    expect(
      settingsPathsIn("**Settings ▸ A ▸ B** and **Settings → A → B** and **Settings ▸ C**"),
    ).toEqual(["Settings ▸ A ▸ B", "Settings ▸ C"]);
  });
});

// The four "where is it?" questions that motivated the tool, answered from the real docs.
describe("searching the shipped user docs", () => {
  const index = buildHelpIndex(realSections());
  const top = (query: string, limit = 3) => searchHelpIndex(index, query, limit);

  it("finds how to move a workspace up or down", () => {
    const text = top("how do I move a workspace up or down")
      .map((s) => s.text)
      .join("\n");
    expect(text).toContain("Move workspace up");
    expect(text).toContain("drag a workspace heading");
    expect(text).toContain("Cmd+Option+Shift+I");
  });

  it("finds the setting that notifies when a thread finishes, and that it is off by default", () => {
    const [first] = top("notify me when a thread finishes");
    expect(first?.settingsPaths).toContain("Settings ▸ General ▸ Notifications");
    expect(first?.text).toContain("off by default");
    expect(first?.text).toContain("In-app notifications");
  });

  it("finds Fill the window with its shortcut", () => {
    const text = top("fill window alt+cmd+F full screen thread")
      .map((s) => s.text)
      .join("\n");
    expect(text).toContain("Fill the window");
    expect(text).toContain("Cmd+Option+F");
  });

  it("finds automatic pull by its setting name or its label", () => {
    for (const query of ["defaultAutoPull", "automatically pull the default branch"]) {
      const [first] = top(query);
      expect(first?.text, query).toContain("Automatically pull");
      expect(first?.settingsPaths, query).toContain(
        "Settings ▸ Source control ▸ Pull requests ▸ Automatically pull",
      );
    }
  });

  it("returns nothing for words no page uses", () => {
    expect(top("zzzqqq xylophone")).toEqual([]);
    expect(top("   ")).toEqual([]);
  });

  it("never returns more than the limit or a section over the cap", () => {
    const found = top("settings", 4);
    expect(found).toHaveLength(4);
    for (const { text } of found) expect(text.length).toBeLessThanOrEqual(HELP_SECTION_MAX_CHARS);
  });
});
