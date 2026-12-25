import { assert, describe, it } from "@effect/vitest";

import {
  HOUSTON_DEVICE_TOOL_INSTRUCTIONS,
  HOUSTON_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  HOUSTON_LEAN_ORCHESTRATION_INSTRUCTIONS,
  HOUSTON_ORCHESTRATION_INSTRUCTIONS,
  HOUSTON_ORCHESTRATION_SECTIONS,
  houstonAcpPromptWithInstructions,
  houstonOrchestrationPrompt,
  houstonOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { LEAN_MCP_TOOL_NAMES } from "./mcpToolProfile.ts";

// Long-running work and a cold child both pay for a full context re-read.
const ORCHESTRATION_RULES = [
  "finishes in this turn with no command likely to run over a few minutes (a test suite or build). Use `delegate_task` otherwise,",
  "re-check is a new `delegate_task` (brief, findings, objections), never a `houston_thread_send`;",
  "so is new work for a child idle over an hour (give it that child's last summary).",
];

describe("Houston orchestration instructions", () => {
  it("send long-running work and work for an idle child to a new delegate, for every provider", () => {
    const deliveries = {
      "system prompt": houstonOrchestrationSystemPrompt(true, false) ?? "",
      "first prompt": houstonOrchestrationPrompt({
        prompt: "Run the suite.",
        hasHoustonMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      }),
      "ACP prompt": houstonAcpPromptWithInstructions({
        prompt: "Run the suite.",
        state: { interactionMode: "default", hasHoustonMcp: true, hasDeviceTools: false },
      }),
    };
    for (const [delivery, text] of Object.entries(deliveries)) {
      for (const rule of ORCHESTRATION_RULES) assert.include(text, rule, delivery);
    }
  });
  it("tell a parent not to cancel or relaunch a delegate waiting out a usage limit", () => {
    const deliveries = [
      houstonOrchestrationSystemPrompt(true, false) ?? "",
      houstonOrchestrationPrompt({
        prompt: "Run the suite.",
        hasHoustonMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      }),
      houstonAcpPromptWithInstructions({
        prompt: "Run the suite.",
        state: { interactionMode: "default", hasHoustonMcp: true, hasDeviceTools: false },
      }),
    ];
    for (const text of deliveries) {
      assert.include(
        text,
        "A delegate waiting for a usage-limit reset resumes itself; do not cancel or relaunch it.",
      );
    }
  });
});

describe("Houston question instructions", () => {
  it("tell every provider to ask through its question tool, not in plain text", () => {
    const deliveries = {
      "system prompt": houstonOrchestrationSystemPrompt(true, false) ?? "",
      "first prompt": houstonOrchestrationPrompt({
        prompt: "Pick a name.",
        hasHoustonMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      }),
      "ACP prompt": houstonAcpPromptWithInstructions({
        prompt: "Pick a name.",
        state: { interactionMode: "default", hasHoustonMcp: true, hasDeviceTools: false },
      }),
      "lean instructions": HOUSTON_LEAN_ORCHESTRATION_INSTRUCTIONS,
    };
    for (const [delivery, text] of Object.entries(deliveries)) {
      assert.include(text, "ask through the question tool your provider offers", delivery);
      assert.include(text, "instead of ending your turn with a plain-text question", delivery);
    }
  });

  it("send questions about Houston itself to the help tool, in the lean profile too", () => {
    const rule = "call `houston_help_search` and give the path it returns, not one from memory.";
    assert.include(HOUSTON_ORCHESTRATION_INSTRUCTIONS, rule);
    assert.include(HOUSTON_LEAN_ORCHESTRATION_INSTRUCTIONS, rule);
    assert.include(LEAN_MCP_TOOL_NAMES, "houston_help_search");
  });

  it("keep every section under the 4,000-byte limit Codex truncates at", () => {
    for (const section of HOUSTON_ORCHESTRATION_SECTIONS) {
      assert.isBelow(Buffer.byteLength(section), 4000, section.slice(0, 40));
    }
  });
});

describe("Houston device instructions", () => {
  it("route device work through device_open and give Claude the line that loads the tools", () => {
    for (const intent of ["`device_list`", "`device_open`", "`agent-device`", "ssh", "`hostId`"]) {
      assert.include(HOUSTON_DEVICE_TOOL_INSTRUCTIONS, intent);
    }
    assert.notInclude(HOUSTON_DEVICE_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__houston__device_list,mcp__houston__device_open,mcp__houston__device_screenshot,mcp__houston__device_close`.";
    assert.include(HOUSTON_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      HOUSTON_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      HOUSTON_DEVICE_TOOL_INSTRUCTIONS,
    );
  });

  it("open the app before the returned command's snapshots, screenshots and input", () => {
    assert.include(
      HOUSTON_DEVICE_TOOL_INSTRUCTIONS,
      "its snapshots, screenshots and input need `open <app>` first,",
    );
  });

  it("keep the failure rule from taking over or closing a session another thread holds", () => {
    // agent-device's DEVICE_IN_USE advice is to rerun with the owner's --session or close it first.
    assert.include(
      HOUSTON_DEVICE_TOOL_INSTRUCTIONS,
      "follow its advice once, but never reuse or close another session; if it still fails,",
    );
  });

  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(houstonOrchestrationSystemPrompt(true, true), HOUSTON_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(houstonOrchestrationSystemPrompt(true, false), "## Houston devices");
    assert.isUndefined(houstonOrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      houstonOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasHoustonMcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), HOUSTON_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## Houston devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      houstonOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasHoustonMcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), HOUSTON_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), HOUSTON_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasHoustonMcp: true,
      hasDeviceTools: false,
    } as const;
    const withDevices = houstonAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, HOUSTON_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      houstonAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(
      houstonAcpPromptWithInstructions({ prompt: "Hi.", state }),
      "## Houston devices",
    );
  });
});
