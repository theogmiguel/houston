// Streaming markdown benchmark: grows ChatMarkdown by ~40-char deltas and
// reports total/last-delta ms for three shapes. Directional, not a gate.
/* oxlint-disable houston/no-wall-clock-in-tests -- This benchmark times real streaming renders, not a test milestone. */

import { describe, expect, it } from "vite-plus/test";

import ChatMarkdown from "../ChatMarkdown";
import { render } from "../../../test/render";

const DELTAS = 20;
const LAST_WORD = (caseName: string) => `delta-${caseName}-${DELTAS - 1}`;

interface Case {
  readonly key: "A" | "B" | "C";
  readonly name: string;
  readonly start: string;
  readonly delta: (index: number) => string;
}

const CASES: ReadonlyArray<Case> = [
  {
    key: "A",
    name: "A-many-paragraphs",
    start: "First paragraph.\n\nSecond paragraph with `inline code`.\n\n",
    delta: (index) =>
      `Paragraph ${index} has a [link](https://example.com/${index}) and ${"more words ".repeat(2)}${index === DELTAS - 1 ? LAST_WORD("A") : ""}.\n\n`,
  },
  {
    key: "B",
    name: "B-one-paragraph",
    start: "A single unbroken paragraph that keeps growing",
    // Sized so the final delta crosses a throttled display step (the shown prefix
    // advances 768 -> 1024 chars on it); otherwise `last_delta_ms` would time a
    // rerender in which the displayed text did not change.
    delta: (index) =>
      ` with more words for step ${index} and a few more words${index === DELTAS - 1 ? ` ${LAST_WORD("B")}` : ""}`,
  },
  {
    key: "C",
    name: "C-long-table",
    start: "| step | status | detail |\n| --- | --- | --- |\n",
    delta: (index) =>
      `| ${index} | ok | ${"cell detail ".repeat(3)}${index === DELTAS - 1 ? LAST_WORD("C") : ""} |\n`,
  },
];

describe("streaming markdown", () => {
  it("reports total and last-delta render time for three shapes", async () => {
    for (const testCase of CASES) {
      const container = document.createElement("div");
      container.style.cssText = "width: 900px;";
      let text = testCase.start;
      await using screen = await render(<ChatMarkdown text={text} cwd={undefined} isStreaming />, {
        container,
      });
      // Warm the parser and fonts once, as a live reply would after the first paint.
      await document.fonts.ready;

      const startedAt = performance.now();
      let lastDeltaMs = 0;
      for (let index = 0; index < DELTAS; index += 1) {
        text += testCase.delta(index);
        const deltaStartedAt = performance.now();
        await screen.rerender(<ChatMarkdown text={text} cwd={undefined} isStreaming />);
        lastDeltaMs = performance.now() - deltaStartedAt;
      }
      const totalMs = performance.now() - startedAt;

      // While streaming, the last block displays a rounded-down prefix by design; the
      // stream's end renders the exact text, so end it before checking the final delta.
      await screen.rerender(<ChatMarkdown text={text} cwd={undefined} isStreaming={false} />);
      await expect
        .element(screen.getByText(LAST_WORD(testCase.key), { exact: false }))
        .toBeVisible();
      console.log(
        `PERF markdown-stream case=${testCase.name} deltas=${DELTAS} ` +
          `total_ms=${totalMs.toFixed(1)} last_delta_ms=${lastDeltaMs.toFixed(1)} ` +
          `chars=${text.length}`,
      );
    }
  });
});
