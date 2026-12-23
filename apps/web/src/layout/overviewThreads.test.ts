import { describe, expect, it } from "vite-plus/test";

import { buildLayout } from "./layoutFixtures";
import { selectFocusedTab } from "./layoutModel";
import { nextNeedingTab, overviewTone } from "./overviewThreads";

describe("overviewTone", () => {
  it("rings a thread that waits or failed, and no other", () => {
    expect(
      ["approval", "input", "request", "needs", "limited"].map((kind) =>
        overviewTone(kind as never),
      ),
    ).toEqual(Array(5).fill("waiting"));
    expect(overviewTone("failed")).toBe("failed");
    expect(["running", "ready", "idle"].map((kind) => overviewTone(kind as never))).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("nextNeedingTab", () => {
  const layout = buildLayout([[[["a"]], [["b", "c"]]], [[["d"]]]]);
  const needing = (...ids: string[]) => nextNeedingTab(layout, (tab) => ids.includes(tab.id));

  it("starts after the focused pane, reaches hidden tabs and other workspaces, and wraps", () => {
    expect(selectFocusedTab(layout)?.id).toBe("a");
    expect(needing("c", "d")).toBe("c");
    expect(needing("d")).toBe("d");
    expect(needing("a")).toBe("a");
    expect(needing()).toBeNull();
  });
});
