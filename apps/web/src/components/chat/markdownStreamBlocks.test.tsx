import {
  CHAT_MARKDOWN_REHYPE_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS,
} from "@houston-app/shared/markdownPipeline";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { describe, expect, it } from "vite-plus/test";

import { CODING_ANSWERS } from "./markdownStreamBlocks.fixture";
import {
  displayedBlockLength,
  headingIdsMayCollide,
  nextStreamedMarkdownDisplay,
  splitMarkdownBlocks,
  streamedMarkdownDisplay,
  type StreamedMarkdownState,
} from "./markdownStreamBlocks";

// Whitespace between top-level blocks collapses in the rendered message.
const html = (source: string) =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={CHAT_MARKDOWN_REMARK_PLUGINS}
      rehypePlugins={CHAT_MARKDOWN_REHYPE_PLUGINS}
    >
      {source}
    </ReactMarkdown>,
  )
    .replace(/>\s+</g, "><")
    .trim();

describe("splitMarkdownBlocks", () => {
  it.each([
    "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
    "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
    "1. first\n\n2. second\n\nText\n\n3) restarted",
    "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
    "> quote\n\n> another quote\n\n> [!NOTE]\n> alert",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
    "para\n\n    indented code\n\nnext",
    "Setext\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
    "- a\n\n  ```\n  x\n\n```\n\nb",
    "- a\n\n  ```\n  x\n\ny\n\n  ```\n\nb",
  ])("renders each block as the whole text renders it, at every streamed prefix: %j", (text) => {
    for (let end = 0; end <= text.length; end++) {
      const source = text.slice(0, end);
      const blocks = splitMarkdownBlocks(source);
      expect(blocks?.join("")).toBe(source);
      expect(blocks!.map(html).join("")).toBe(html(source));
    }
  });

  it("splits only between closed blocks", () => {
    expect(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf")).toEqual([
      "a\n\n",
      "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
      "f",
    ]);
  });

  it.each([
    "[ref]\n\n[ref]: /later",
    "a[^x]\n\n[^x]: note",
    "<details>\n\nbody\n\n</details>",
    ":::note\n\ncontent\n\n:::",
    "$$\na\n\nb\n$$",
    "a\r\n\r\nb",
    "See [the docs][1].\n\n> [1]: https://example.com/docs",
    "- ![logo][img]\n\n- [img]: https://example.com/a.png",
    "See [foo\nbar] now.\n\n[foo\nbar]: https://example.com/fb",
    "Start <b>bold\n\nstill bold</b> end",
    "Start <!-- a\n\nb --> end",
    "- a\n\n  ```\n  x\n\ny <em>open\n\nz</em>",
    '<span id="x">a</span>\n\n## A',
    "x <https://x.y/?q=`> <b>bold <https://x.y/?r=`>\n\nstill bold",
    "See https://x.y/?q=` <b>bold ` x\n\nstill bold",
    "See www.x.y/a-` <b>bold ` x\n\nstill bold",
    "- a\n\n  ```\n  x\n  \t```\n\n  [r]: https://example.com/r\n\n  ```\n\nSee [r].",
    "- a\n\n  ```\n  x\n  \t```\n\n  <b>bold\n\n  ```\n\nstill bold",
  ])("keeps text with document-wide syntax whole: %j", (text) => {
    expect(splitMarkdownBlocks(text)).toBeNull();
  });

  it("splits around inline HTML that is shown as text, and around HTML in a code fence", () => {
    expect(splitMarkdownBlocks("Start <b>bold\n\nstill bold</b> end", false)).toEqual([
      "Start <b>bold\n\n",
      "still bold</b> end",
    ]);
    expect(splitMarkdownBlocks("a\n\n```html\nx <b>y\n\nz</b>\n```\n\nb")).toEqual([
      "a\n\n",
      "```html\nx <b>y\n\nz</b>\n```\n\n",
      "b",
    ]);
  });
});

describe("splitMarkdownBlocks on coding answers", () => {
  const blockCount = (text: string) =>
    text.split(/\n[ \t]*\n/).filter((block) => block.trim() !== "").length;
  const answers = CODING_ANSWERS.filter((text) => blockCount(text) >= 4);

  it("splits at least 90 % of answers with four or more blocks, streaming and finished", () => {
    expect(answers.length).toBeGreaterThanOrEqual(15);
    const streamed = answers.filter((text) => (splitMarkdownBlocks(text)?.length ?? 0) > 1);
    const finished = streamed.filter((text) => !headingIdsMayCollide(text));
    expect(streamed.length / answers.length).toBeGreaterThanOrEqual(0.9);
    expect(finished.length / answers.length).toBeGreaterThanOrEqual(0.9);
  });

  it.each(CODING_ANSWERS)("renders each block as the whole answer renders it: %j", (text) => {
    const blocks = splitMarkdownBlocks(text) ?? [text];
    expect(blocks.join("")).toBe(text);
    expect(blocks.map(html).join("")).toBe(html(text));
  });
});

describe("streamedMarkdownDisplay", () => {
  const CASES = {
    "A many paragraphs": Array.from(
      { length: 24 },
      (_, index) =>
        `Step ${index} edits [file ${index}](src/file${index}.ts), then **checks** the result.`,
    ).join("\n\n"),
    "B one long paragraph": Array.from(
      { length: 160 },
      (_, index) => `Word ${index} links to [file ${index % 7}](src/file${index % 7}.ts) here.`,
    ).join(" "),
    "C long table": [
      "| File | Status | Notes |",
      "| --- | --- | --- |",
      ...Array.from(
        { length: 60 },
        (_, index) => `| [file ${index}](src/file${index}.ts) | ready | row ${index} |`,
      ),
    ].join("\n"),
  };

  it.each(Object.entries(CASES))("ends %s on the same full parse as one shot", (_name, text) => {
    let shown = "";
    for (let end = 40; end < text.length; end += 40) {
      const display = streamedMarkdownDisplay(text.slice(0, end), true);
      expect(text.startsWith(display.text)).toBe(true);
      // Each commit extends the text already on screen.
      expect(display.text.startsWith(shown)).toBe(true);
      shown = display.text;
      expect(display.blocks?.join("")).toBe(display.text);
    }
    const finished = streamedMarkdownDisplay(text, false);
    expect(finished.text).toBe(text);
    expect(finished.blocks).toEqual(splitMarkdownBlocks(text));
    expect(finished.blocks!.map(html).join("")).toBe(html(text));
  });

  it("renders each committed chunk as the whole chunk renders it", () => {
    const text = CASES["C long table"];
    for (const end of [600, 1500, 2600, 5000]) {
      const display = streamedMarkdownDisplay(text.slice(0, end), true);
      expect(display.blocks!.map(html).join("")).toBe(html(display.text));
    }
  });

  it("advances a long growing block in chunks, and keeps short blocks immediate", () => {
    expect(displayedBlockLength(0)).toBe(0);
    expect(displayedBlockLength(300)).toBe(300);
    expect(displayedBlockLength(512)).toBe(512);
    expect(displayedBlockLength(600)).toBe(512);
    expect(displayedBlockLength(768)).toBe(768);
    expect(displayedBlockLength(2048)).toBe(2048);
    expect(displayedBlockLength(2049)).toBe(2048);
    expect(displayedBlockLength(6000)).toBe(5120);
    let previous = 0;
    for (let length = 0; length <= 20_000; length++) {
      const shown = displayedBlockLength(length);
      expect(shown).toBeGreaterThanOrEqual(previous);
      expect(shown).toBeLessThanOrEqual(length);
      previous = shown;
    }
    const long = "word ".repeat(1200);
    expect(streamedMarkdownDisplay(long, true).text.length).toBe(5120);
    expect(streamedMarkdownDisplay("short", true).text).toBe("short");
  });

  it("keeps unsafe text whole", () => {
    const text = "[ref]\n\n[ref]: src/file.ts";
    expect(streamedMarkdownDisplay(text, true)).toEqual({ text, blocks: null });
  });

  it("never cuts a surrogate pair at a chunk boundary", () => {
    // The emoji starts at the 512-character commit point, so a raw slice would show half of it.
    const text = `${"a".repeat(511)}😀${"b".repeat(100)}`;
    expect(displayedBlockLength(text.length)).toBe(512);
    const display = streamedMarkdownDisplay(text, true);
    expect(display.text).toBe("a".repeat(511));
    expect(display.blocks!.join("")).toBe(display.text);
    // The next commit point includes the whole character, not a lone surrogate.
    const later = streamedMarkdownDisplay(`${text}${"c".repeat(200)}`, true);
    expect(later.text.includes("😀")).toBe(true);
    expect(/[\uD800-\uDBFF]$/.test(later.text)).toBe(false);
  });
});

describe("nextStreamedMarkdownDisplay", () => {
  // The text on screen only grows while the source is extended, as a reply streams. A split that
  // flips from null to non-null (HTML inside an unpaired code span) used to truncate it.
  const replay = (text: string, step: number) => {
    let state: StreamedMarkdownState | null = null;
    let shown = "";
    for (let end = step; end <= text.length; end += step) {
      const source = text.slice(0, end);
      const next = nextStreamedMarkdownDisplay(
        state,
        source,
        true,
        streamedMarkdownDisplay(source, true),
      );
      state = next.state;
      const display = next.display!;
      expect(display.text.length).toBeGreaterThanOrEqual(shown.length);
      expect(source.startsWith(display.text)).toBe(true);
      if (display.blocks !== null) expect(display.blocks.join("")).toBe(display.text);
      shown = display.text;
    }
    // The stream's end drops the clamp and renders the exact text.
    const finished = nextStreamedMarkdownDisplay(
      state,
      text,
      false,
      streamedMarkdownDisplay(text, false),
    );
    expect(finished.display!.text).toBe(text);
    expect(finished.state).toBeNull();
  };

  it.each([
    ["HTML in a code span with a delayed closer", `\`<b> ${"word ".repeat(600)}\``],
    ["a repeated short span", "Use `<b>bold</b>` code here. ".repeat(40)],
    // The emoji completes exactly at the 768-char commit point, where a raw slice backs off.
    ["emoji at a chunk boundary", `${"a".repeat(767)}😀 🇺🇸 👨‍👩‍👧 👍🏽 é `.repeat(3)],
  ])("never retracts %s", (_name, text) => {
    replay(text, 1);
  });
});

describe("headingIdsMayCollide", () => {
  it.each([
    ["## Setup\n\ntext\n\n## Setup", true],
    ["## Setup\n\n## setup!", true],
    ["## Fix 1\n\n## Fix-1", true],
    ["## [Link](x)\n\n## Other", true],
    ["## A &amp; B", true],
    // An element id needs raw HTML, which keeps the text whole before ids are compared.
    ['<span id="x">a</span>\n\n## A', false],
    ["Title\n---\n\n## Other", true],
    ["> ## Quoted\n\n- ## Listed\n\n## Quoted", true],
    ["## One\n\n## Two\n\n### Three", false],
    ["```sh\n# install\n```\n\n```sh\n# install\n```\n\n## Install steps", false],
    ["## Setup\n\nText\n\n```md\n```js\nx\n```\n\n## Setup", true],
    ["No headings at all.\n\n---\n\nAfter a break.", false],
    ["- a\n\n  ```\n  x\n  \t```\n\n  ## Setup\n\n  ```\n\n## Setup", true],
  ])("%j: %s", (text, collides) => {
    expect(headingIdsMayCollide(text)).toBe(collides);
  });
});
