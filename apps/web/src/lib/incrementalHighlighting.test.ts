import { toHtml } from "hast-util-to-html";
import { disposeHighlighter, getSharedHighlighter, type DiffsHighlighter } from "@pierre/diffs";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  createIncrementalHighlightedDocument,
  highlightCodeToHast,
} from "./incrementalHighlighting";

const markdown = unified().use(remarkParse).use(remarkRehype);

/** The code a still-open fence hands the code block while `content` has streamed into it. */
function fencedCode(content: string): string {
  const tree = markdown.runSync(markdown.parse(`~~~~\n${content}`));
  const pre = tree.children[0];
  const code = pre?.type === "element" ? pre.children[0] : undefined;
  const text = code?.type === "element" ? code.children[0] : undefined;
  return text?.type === "text" ? text.value : "";
}

function lineNodes(document: ReturnType<typeof highlightCodeToHast>) {
  const pre = document.children[0];
  const code = pre?.type === "element" ? pre.children[0] : undefined;
  return code?.type === "element" ? code.children.filter((node) => node.type === "element") : [];
}

function countTokenizers(highlighter: DiffsHighlighter) {
  const create = highlighter.createStreamTokenizer.bind(highlighter);
  const disposals: Array<ReturnType<typeof vi.spyOn>> = [];
  const spy = vi.spyOn(highlighter, "createStreamTokenizer").mockImplementation((options) => {
    const tokenizer = create(options);
    disposals.push(vi.spyOn(tokenizer, "dispose"));
    return tokenizer;
  });
  return { spy, disposals };
}

// The highlights lexer styles the open line differently once a line break follows it.
const restyledByLineBreak = {
  typescript: 'import * as Context from "effect/Context";\nimport { a } from "./a";\n',
  markdown: "#\n## heading\n*\n",
  bash: 'echo "set: \\\n  value"\n',
} as const;

// What the chat actually streams: the fence's text always ends in a line break.
const pipelineSamples = (samples: Record<string, string>) => [
  ...Object.entries(samples),
  ...Object.entries(restyledByLineBreak),
  ["typescript", "const a = 1;\n\n\nconst b = `\n\nx`;\n\n"],
  ["typescript", "/* multi\r\nline */\r\nconst x = 1;\r\n"],
];

const samples = {
  typescript: "/* multi\nline comment */\nconst x = `template\n${1 + 2}`;\nconst re = /abc/;\n",
  python: '#!/usr/bin/python\nx = """multi\nline"""\nprint(x)\n',
  bash: "#!/bin/bash\ncat <<EOF\nhello\nEOF\necho hi\n",
  html: "<script>\nconst x = 1;\n</script>\n<style>\np {color:red;}\n</style>\n",
  markdown: "# heading\n\n```ts\nconst a = 1;\n```\n\ntext\n",
  rust: 'fn main() {\n let x = r#"multi\nline"#;\n}\n',
  tsx: 'const element = <div\n className="x">\n{value}\n</div>;\n',
  json: '{\n "value": [1,\n 2, 3]\n}\n',
  yaml: "key: |\n  multiline\n  value\nnext: true\n",
  css: '/* comment\n continued */\np::before {\n content: "text";\n}\n',
  sql: "SELECT 'multi\nline'\nFROM table_name;\n",
} as const;

const highlighterOptions = {
  langs: Object.keys(samples) as Array<keyof typeof samples>,
  themes: ["pierre-dark", "pierre-light"],
};

describe.each(["shiki-wasm", "highlights"] as const)(
  "incremental code highlighting (%s)",
  (engine) => {
    beforeAll(() => disposeHighlighter());
    afterAll(() => disposeHighlighter());
    it.each(Object.entries(samples))(
      "matches full HTML at every streaming prefix in %s",
      async (language, code) => {
        const highlighter = await getSharedHighlighter({
          ...highlighterOptions,
          preferredHighlighter: engine,
        });
        for (const theme of ["pierre-dark", "pierre-light"] as const) {
          const highlight = createIncrementalHighlightedDocument(highlighter, language, theme);
          for (let end = 0; end <= code.length; end++) {
            const text = code.slice(0, end);
            expect(toHtml(highlight(text)), `${theme}, prefix ${end}`).toBe(
              highlighter.codeToHtml(text, { lang: language, theme }),
            );
          }
          highlight.dispose();
        }
      },
    );

    it("resets after edits and truncation, including edits to a completed line", async () => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      const highlight = createIncrementalHighlightedDocument(
        highlighter,
        "typescript",
        "pierre-dark",
      );
      const inputs = [
        "/* open\ncomment\n",
        "/* open\ncomment\n*/\nconst x = 1;",
        "const edited = 2;\nconst x = 1;",
        "const edited = 2;\nconst x = 10;",
        "const edited = 2;\n",
        "",
        "\n\n\nconst fresh = true;\n",
      ];
      for (const text of inputs) {
        expect(toHtml(highlight(text))).toBe(
          highlighter.codeToHtml(text, { lang: "typescript", theme: "pierre-dark" }),
        );
      }
      highlight.dispose();
    });

    // MarkdownCodeBlock creates the document outside its plain-text fallback.
    it("creates a document for a language the highlighter has not loaded", async () => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      expect(() =>
        createIncrementalHighlightedDocument(highlighter, "cobol", "pierre-dark").dispose(),
      ).not.toThrow();
    });

    it("preserves partial CRLF and CR line endings", async () => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      const highlight = createIncrementalHighlightedDocument(
        highlighter,
        "typescript",
        "pierre-dark",
      );
      const code = "/* multi\r\nline */\r\nconst x = 1;\r\n";
      for (let end = 0; end <= code.length; end++) {
        const text = code.slice(0, end);
        expect(toHtml(highlight(text))).toBe(
          highlighter.codeToHtml(text, { lang: "typescript", theme: "pierre-dark" }),
        );
      }
    });

    it("matches full HTML and keeps completed lines while a fenced block streams", async () => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      for (const [language = "", content = ""] of pipelineSamples(samples)) {
        for (const theme of ["pierre-dark", "pierre-light"] as const) {
          const highlight = createIncrementalHighlightedDocument(highlighter, language, theme);
          let previous: ReturnType<typeof lineNodes> = [];
          for (let end = 0; end <= content.length; end++) {
            const code = fencedCode(content.slice(0, end));
            const document = highlight(code);
            const where = `${language} ${theme}, prefix ${end}`;
            expect(toHtml(document), where).toBe(
              highlighter.codeToHtml(code, { lang: language, theme }),
            );
            const lines = lineNodes(document);
            if (!content.includes("\r")) {
              // All but the open line and the empty line its line break leaves.
              for (let index = 0; index < previous.length - 2; index++) {
                expect(lines[index], `${where}, line ${index}`).toBe(previous[index]);
              }
            }
            previous = lines;
          }
          // The stream ending renders the same code once more.
          const code = fencedCode(content);
          expect(toHtml(highlight(code))).toBe(
            highlighter.codeToHtml(code, { lang: language, theme }),
          );
          highlight.dispose();
        }
      }
    });

    it("keeps one tokenizer across a long fenced stream and disposes it", async () => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      const { spy, disposals } = countTokenizers(highlighter);
      try {
        const highlight = createIncrementalHighlightedDocument(
          highlighter,
          "typescript",
          "pierre-dark",
        );
        // Past the length where the highlights tokenizer trims the lines it retains.
        const lines = Array.from({ length: 1_100 }, (_, index) => `const value${index} = "x";`);
        let code = "";
        for (let count = 1; count <= lines.length; count++) {
          code = `${lines.slice(0, count).join("\n")}\n`;
          highlight(code.slice(0, -5) + "\n");
          highlight(code);
        }
        expect(toHtml(highlight(code))).toBe(
          highlighter.codeToHtml(code, { lang: "typescript", theme: "pierre-dark" }),
        );
        expect(spy).toHaveBeenCalledTimes(1);
        highlight.dispose();
        expect(disposals[0]).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });

    it("rebuilds after a fenced block is edited, and disposes the replaced tokenizer", async () => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      const { spy, disposals } = countTokenizers(highlighter);
      try {
        const highlight = createIncrementalHighlightedDocument(
          highlighter,
          "typescript",
          "pierre-dark",
        );
        for (const code of [
          "/* open\ncomment\n",
          "/* open\ncomment\n*/\nconst x = 1;\n",
          "const edited = 2;\nconst x = 1;\n",
          "const edited = 2;\n",
          "const edited = 2;",
          "\n",
          "",
        ]) {
          expect(toHtml(highlight(code)), JSON.stringify(code)).toBe(
            highlighter.codeToHtml(code, { lang: "typescript", theme: "pierre-dark" }),
          );
        }
        highlight.dispose();
        expect(spy.mock.calls.length).toBeGreaterThan(1);
        for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });

    it.each(["ansi", "cobol"])("renders fenced %s as a full highlight does", async (language) => {
      const highlighter = await getSharedHighlighter({
        ...highlighterOptions,
        preferredHighlighter: engine,
      });
      const highlight = createIncrementalHighlightedDocument(highlighter, language, "pierre-dark");
      const render = (run: () => ReturnType<typeof highlightCodeToHast>) => {
        try {
          return toHtml(run());
        } catch (error) {
          return String(error);
        }
      };
      for (const code of ["\u001b[31mred\n", "\u001b[31mred\u001b[0m plain\nnext\n"]) {
        expect(render(() => highlight(code))).toBe(
          render(() => highlightCodeToHast(highlighter, code, language, "pierre-dark")),
        );
      }
      highlight.dispose();
    });
  },
);
