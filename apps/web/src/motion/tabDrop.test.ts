import { describe, expect, it } from "vite-plus/test";

import { forgetTabDrop, noteTabDrop, takeTabDrop } from "./tabDrop";

describe("tabDrop", () => {
  it("hands the release to the bar that holds the tab, once", () => {
    noteTabDrop("b", { left: 10, top: 20 });
    expect(takeTabDrop(["a"])).toBeNull();
    expect(takeTabDrop(["a", "b"])).toMatchObject({ tabId: "b", left: 10, top: 20 });
    expect(takeTabDrop(["b"])).toBeNull();
  });

  it("forgets a drop the layout did not take", () => {
    noteTabDrop("b", { left: 10, top: 20 });
    forgetTabDrop();
    expect(takeTabDrop(["b"])).toBeNull();
  });
});
