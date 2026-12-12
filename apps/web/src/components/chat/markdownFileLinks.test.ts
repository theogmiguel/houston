import { describe, expect, it } from "vite-plus/test";

import { fileLinkSourcesKey } from "./markdownFileLinks";
import { splitMarkdownBlocks } from "./markdownStreamBlocks";

describe("fileLinkSourcesKey", () => {
  it("keys a caller's blocks like the whole text, without splitting it again", () => {
    const text = [
      "Step one edits [a](src/a.ts) and `src/b.ts`.",
      "Step two edits [c](src/c.ts).",
    ].join("\n\n");
    const blocks = splitMarkdownBlocks(text);
    expect(blocks).not.toBeNull();
    expect(fileLinkSourcesKey(text, false, undefined, undefined, blocks)).toBe(
      fileLinkSourcesKey(text, false, undefined, undefined, null),
    );
  });
});
