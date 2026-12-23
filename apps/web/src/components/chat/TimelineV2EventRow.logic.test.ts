import { describe, expect, it } from "vite-plus/test";

import { subagentStatusLabel } from "./TimelineV2EventRow.logic";

describe("subagentStatusLabel", () => {
  it("speaks the board's row states", () => {
    expect(subagentStatusLabel("completed")).toBe("Ready");
    expect(subagentStatusLabel("running")).toBe("Running");
    expect(subagentStatusLabel("failed")).toBe("Failed");
    expect(subagentStatusLabel("cancelled")).toBe("Stopped");
  });
});
