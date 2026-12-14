import { HOUSTON_WORKFLOW_OFF_MACHINE } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import { describeOffMachine, workflowNeedRowKey } from "./workflowPresentation";

describe("describeOffMachine", () => {
  it("says every kind a file's approval lists in words, not as its spelling", () => {
    for (const item of HOUSTON_WORKFLOW_OFF_MACHINE) {
      expect(describeOffMachine(item)).not.toBe(item);
    }
  });

  it("describes what a file importing a network or process module reaches", () => {
    expect(describeOffMachine("network")).toMatch(/network/i);
    expect(describeOffMachine("processes")).toMatch(/program/i);
  });

  it("shows a value a newer server adds as it is spelled", () => {
    expect(describeOffMachine("telepathy")).toBe("telepathy");
    expect(describeOffMachine("toString")).toBe("toString");
  });
});

describe("workflowNeedRowKey", () => {
  it("tells apart the same file and hash waiting on two machines", () => {
    const need = "approval:deploy.ts:H1";
    expect(workflowNeedRowKey("local", need)).not.toBe(workflowNeedRowKey("vps", need));
    expect(workflowNeedRowKey("vps", need)).toBe(workflowNeedRowKey("vps", need));
  });
});
