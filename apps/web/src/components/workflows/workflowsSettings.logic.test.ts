import { describe, expect, it } from "vite-plus/test";

import type { WorkflowRun } from "@houston-app/contracts";

import {
  fileBadge,
  fileDescription,
  fileTriggers,
  hasApproval,
  needsReview,
  recentRunsOfFile,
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

  it("keeps a run to open, so an open run has an address", () => {
    expect(validateWorkflowsSettingsSearch({ workflowRun: "run-1", workflowFile: "a.ts" })).toEqual(
      {
        workflowFile: "a.ts",
        workflowRun: "run-1",
      },
    );
    expect(validateWorkflowsSettingsSearch({ workflowRun: "" })).toEqual({});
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

describe("a file's badge and controls", () => {
  it("says Off for a switched-off file instead of a green Approved", () => {
    expect(fileBadge({ state: "approved", enabled: true })).toEqual({
      label: "Approved",
      variant: "success",
    });
    expect(fileBadge({ state: "approved", enabled: false })).toEqual({
      label: "Off",
      variant: "outline",
    });
    expect(fileBadge({ state: "changed", enabled: false }).label).toBe("Off");
    expect(fileBadge({ state: "changed", enabled: true })).toEqual({
      label: "Changed, needs review",
      variant: "warning",
    });
    expect(fileBadge({ state: "pending", enabled: false }).label).toBe("Not approved");
    expect(fileBadge({ state: "revoked", enabled: true }).label).toBe("Approval revoked");
  });

  it("keeps Revoke and the switch for every file whose approved version can run", () => {
    expect(hasApproval("approved")).toBe(true);
    expect(hasApproval("changed")).toBe(true);
    expect(hasApproval("pending")).toBe(false);
    expect(hasApproval("revoked")).toBe(false);
  });

  it("tells a changed file's old version is what runs, until it is reviewed", () => {
    expect(fileDescription({ state: "changed", enabled: true }, ["daily at 09:00"])).toBe(
      "daily at 09:00. The version you approved keeps running until you review the change.",
    );
    expect(fileDescription({ state: "changed", enabled: false }, [])).toBe(
      "Started by hand or by an agent. Changed since you approved it.",
    );
    expect(fileDescription({ state: "approved", enabled: true }, [])).toBe(
      "Started by hand or by an agent.",
    );
  });
});

describe("recentRunsOfFile", () => {
  const run = (runId: string, workflow: string, startedAt: string) =>
    ({ runId, workflow, startedAt }) as WorkflowRun;

  it("lists the newest runs of the workflows the file defines, whatever their thread", () => {
    const runs = [
      run("r1", "release", "2026-12-14T09:00:00Z"),
      run("r2", "triage", "2026-12-14T10:00:00Z"),
      run("r3", "release", "2026-12-14T11:00:00Z"),
      run("r4", "release", "2026-12-14T08:00:00Z"),
    ];
    expect(recentRunsOfFile(["release@2"], runs, 2).map((entry) => entry.runId)).toEqual([
      "r3",
      "r1",
    ]);
    expect(recentRunsOfFile([], runs, 2)).toEqual([]);
  });
});
