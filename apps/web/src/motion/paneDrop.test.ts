import { describe, expect, it } from "vite-plus/test";

import { forgetPaneDrop, notePaneDrop, takePaneDrop } from "./paneDrop";

describe("paneDrop", () => {
  it("reports a noted drop once, then clears", () => {
    notePaneDrop({ anchorId: "a", side: "left" });
    expect(takePaneDrop()).toMatchObject({ anchorId: "a", side: "left" });
    expect(takePaneDrop()).toBeNull();
  });

  it("forgets a drop the layout did not take", () => {
    notePaneDrop({ anchorId: null, side: "right" });
    forgetPaneDrop();
    expect(takePaneDrop()).toBeNull();
  });
});
