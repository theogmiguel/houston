import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";

import {
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolItemForDisplay,
  workEntriesViewedImagePaths,
  workEntryCommandDescription,
  workEntryFileLabel,
  type WorkLogPresentationEntry,
  workEntryIndicatesToolFailure,
  workEntryDisplayIndicatesToolFailure,
} from "./presentation.js";

function commandItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    ...fields,
  };
}

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
    [{ output: `${"x".repeat(32_768)} command not found` }, false],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
      expect(JSON.stringify(toolItemForDisplay(structuredPayload))).not.toContain('"output":');
    },
  );

  it.each([
    "logs/app.log:12: Error: ENOENT: no such file or directory",
    "fixtures/ci.txt:3: Process exited with exit code 2",
  ])("trusts a zero exit code over failure text in the output and command: %s", (output) => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      command: 'rg -n "ENOENT|exit code" logs fixtures',
      structuredPayload: commandItem({ output, exitCode: 0, outputIndicatesFailure: true }),
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("ignores failure phrases in reasoning text", () => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      toolLifecycleStatus: "completed",
      detail: "That exit code 2 is just from listing the deleted directory, which is expected.",
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("does not treat error text in a command as rendered failure", () => {
    const entry = {
      ...base,
      label: "Ran command",
      tone: "tool",
      toolLifecycleStatus: "completed",
      command: 'rg "file not found"',
      detail: "Found 3 matches",
    } satisfies WorkLogPresentationEntry;

    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);

    expect(workEntryIndicatesToolFailure(entry)).toBe(true);
    expect(workEntryDisplayIndicatesToolFailure({ ...entry, detail: "File not found" })).toBe(true);
  });
});

describe("resolveWorkEntryToolPresentation", () => {
  it("shows returned MCP errors as failures even in the live activity row", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "houston.houston_project_clone",
      toolLifecycleStatus: "inProgress",
      itemType: "dynamic_tool",
      toolData: { output: { isError: true } },
    };
    expect(resolveWorkEntryToolPresentation(entry)?.displayName).toBe(
      "Failed to clone a repository",
    );
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(true);
    const childFailure = {
      ...entry,
      label: "houston.task_status",
      toolLifecycleStatus: "completed" as const,
      toolData: { output: { taskId: "child", status: "failed", summary: "command not found" } },
    };
    expect(workEntryDisplayIndicatesToolFailure(childFailure)).toBe(false);
  });
  it.each([
    "mcp__houston__preview_click",
    "mcp__houston_code__preview_click",
    "mcp__houston__preview_click",
    "houston.preview_click",
    "houston · preview_click completed",
    "houston_code/preview_click",
    "preview_click",
  ])("recognizes browser tool names across providers: %s", (label) => {
    expect(resolveWorkEntryToolPresentation({ label })).toEqual({
      displayName: "Clicking in the preview browser",
      icon: "browser",
    });
  });

  it("uses structured MCP identity when the provider supplies a custom title", () => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "Tool call complete",
        toolTitle: "Inspect the current page",
        toolData: { server: "houston", tool: "preview_snapshot", result: { title: "Example" } },
      }),
    ).toEqual({ displayName: "Taking a snapshot of the preview page", icon: "browser" });
  });

  it("uses the summary's state only when the provider omitted a lifecycle status", () => {
    const entry = { label: "houston.preview_click" };
    expect(resolveWorkEntryToolPresentation(entry, "inProgress")?.displayName).toBe(
      "Clicking in the preview browser",
    );
    expect(resolveWorkEntryToolPresentation(entry, "completed")?.displayName).toBe(
      "Clicked in the preview browser",
    );
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "completed" }, "inProgress")
        ?.displayName,
    ).toBe("Clicked in the preview browser");
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "failed" }, "completed")
        ?.displayName,
    ).toBe("Failed to click in the preview browser");
  });

  it.each([
    ["https://github.com/acme/web/pull/7", "PR #7"],
    ["https://gitlab.com/acme/web/-/merge_requests/7", "MR #7"],
  ])("names a linked change request with its host's term (%s)", (url, target) => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "houston.link_pull_request",
        toolLifecycleStatus: "completed",
        toolData: { arguments: { url } },
      })?.displayName,
    ).toMatch(new RegExp(` ${target}$`));
  });

  it("does not brand unknown tools or another server's matching tool name", () => {
    for (const label of [
      "mcp__github__preview_click",
      "houston.unknown_tool",
      "houston.toString",
      "Search files",
    ]) {
      expect(resolveWorkEntryToolPresentation({ label })).toBeNull();
    }
    expect(
      resolveWorkEntryToolPresentation({
        label: "preview_click",
        toolData: { server: "another-server", tool: "preview_click" },
      }),
    ).toBeNull();
  });
});

describe("step labels", () => {
  const step = (fields: Partial<WorkLogPresentationEntry>): WorkLogPresentationEntry => ({
    id: "step",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Step",
    tone: "tool",
    toolLifecycleStatus: "completed",
    ...fields,
  });

  it.each([
    ["completed", {}, "Run the tests"],
    ["completed", { exitCode: 1 }, "Failed · Run the tests"],
    ["inProgress", {}, "Running · Run the tests"],
    ["declined", {}, "Declined · Run the tests"],
    ["stopped", {}, "Stopped · Run the tests"],
  ] as const)("says what a %s command does (%j)", (toolLifecycleStatus, fields, label) => {
    const structuredPayload = commandItem({ description: " Run the tests ", ...fields });
    const entry = step({ itemType: "command_execution", toolLifecycleStatus, structuredPayload });
    expect(workEntryCommandDescription(entry)).toBe(label);
  });

  it("leaves a command without a description to its command line", () => {
    const entry = step({ itemType: "command_execution", structuredPayload: commandItem() });
    expect(workEntryCommandDescription(entry)).toBeUndefined();
  });

  const {
    type: _type,
    input: _input,
    ...base
  } = commandItem() as Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
  it.each([
    ["create", "completed", "Created src/a.ts"],
    ["edit", "completed", "Edited src/a.ts"],
    ["edit", "inProgress", "Editing src/a.ts"],
    ["create", "failed", "Failed to create src/a.ts"],
    ["delete", "completed", undefined],
    [undefined, "completed", undefined],
  ] as const)("names a %s file step that is %s", (operation, toolLifecycleStatus, label) => {
    const entry = step({
      itemType: "file_change",
      toolLifecycleStatus,
      changedFiles: ["src/a.ts"],
      structuredPayload: {
        ...base,
        type: "file_change",
        fileName: "src/a.ts",
        ...(operation === undefined ? {} : { operation }),
      },
    });
    expect(workEntryFileLabel(entry)).toBe(label);
  });

  it("counts each file read once and keeps file searches apart from code searches", () => {
    const read = (id: string, path: string) =>
      step({ id, requestKind: "file-read", toolData: { input: { file_path: path } } });
    const glob = step({
      id: "glob",
      itemType: "file_search",
      structuredPayload: {
        ...base,
        type: "file_search",
        title: "Searched files **/*.ts",
        pattern: "**/*.ts",
      },
    });
    expect(summarizeToolGroup([read("1", "/a.ts"), read("2", "/a.ts"), glob]).summary).toBe(
      "Read 1 file and searched files",
    );
  });

  it("lists each image the agent opened once, and none from a read that failed or is running", () => {
    const view = (viewedImagePath: string, toolLifecycleStatus = "completed" as const) =>
      step({ viewedImagePath, toolLifecycleStatus });
    expect(
      workEntriesViewedImagePaths([
        view("/repo/a.png"),
        view("/repo/a.png"),
        view("/repo/b.png", "failed" as never),
        view("/repo/c.png", "inProgress" as never),
        view("/repo/d.png"),
      ]),
    ).toEqual(["/repo/a.png", "/repo/d.png"]);
  });
});
