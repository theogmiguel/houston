import { describe, expect, it } from "vite-plus/test";

import { summarizeFoldedLimits } from "./ThreadDetailsUsage.logic";

describe("summarizeFoldedLimits", () => {
  it("keeps every window up to three", () => {
    expect(summarizeFoldedLimits(["a", "b", "c"])).toEqual({ shown: ["a", "b", "c"], hidden: 0 });
    expect(summarizeFoldedLimits([])).toEqual({ shown: [], hidden: 0 });
  });

  it("keeps the first two and counts the rest past three", () => {
    expect(summarizeFoldedLimits(["a", "b", "c", "d", "e"])).toEqual({
      shown: ["a", "b"],
      hidden: 3,
    });
  });
});
