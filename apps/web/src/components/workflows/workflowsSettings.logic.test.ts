import { describe, expect, it } from "vite-plus/test";

import {
  fileTriggers,
  needsReview,
  validateWorkflowsSettingsSearch,
  WORKFLOW_FILE_STATE_LABEL,
} from "./workflowsSettings.logic";

describe("validateWorkflowsSettingsSearch", () => {
  it("keeps a file name and drops anything else", () => {
    expect(validateWorkflowsSettingsSearch({ workflowFile: "release.ts" })).toEqual({
      workflowFile: "release.ts",
    });
    expect(validateWorkflowsSettingsSearch({ workflowFile: "" })).toEqual({});
    expect(validateWorkflowsSettingsSearch({ workflowFile: 3 })).toEqual({});
    expect(validateWorkflowsSettingsSearch({})).toEqual({});
  });
});

describe("fileTriggers", () => {
  const summaries = [
    { name: "release", version: 3, triggers: ["webhook release", "daily at 09:00"] },
    { name: "triage", version: 1, triggers: ["webhook issues"] },
    { name: "manual", version: 1, triggers: [] },
  ];

  it("lists the triggers of the workflows a file defines, once each", () => {
    expect(fileTriggers(["release@3", "manual@1"], summaries)).toEqual([
      "webhook release",
      "daily at 09:00",
    ]);
  });

  it("is empty for a file that defines nothing registered", () => {
    expect(fileTriggers([], summaries)).toEqual([]);
    expect(fileTriggers(["unknown@1"], summaries)).toEqual([]);
  });
});

describe("file state", () => {
  it("asks for a decision on every state but approved", () => {
    expect(needsReview("approved")).toBe(false);
    expect(needsReview("changed")).toBe(true);
    expect(needsReview("pending")).toBe(true);
    expect(needsReview("revoked")).toBe(true);
  });

  it("names each state in words a person uses", () => {
    expect(WORKFLOW_FILE_STATE_LABEL).toEqual({
      approved: "Approved",
      changed: "Changed, needs review",
      pending: "Not approved",
      revoked: "Approval revoked",
    });
  });
});
