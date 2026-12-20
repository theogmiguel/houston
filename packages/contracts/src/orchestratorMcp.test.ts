import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpDelegateTaskResult,
} from "./orchestratorMcp.ts";

const decodeDelegateTaskInput = Schema.decodeUnknownSync(OrchestratorMcpDelegateTaskInput);
const decodeDelegateTaskResult = Schema.decodeUnknownSync(OrchestratorMcpDelegateTaskResult);

describe("orchestrator MCP contracts", () => {
  it("decodes a connectors list in the record form of target.options into one value", () => {
    const request = decodeDelegateTaskInput({
      task: "Read the chat.",
      target: { options: { connectors: ["Slack", "Google Drive"], effort: "high" } },
    });
    expect(request.target?.options).toEqual([
      { id: "connectors", value: "Slack,Google Drive" },
      { id: "effort", value: "high" },
    ]);
  });

  it('decodes connectors: "all" as a plain option value', () => {
    const request = decodeDelegateTaskInput({
      task: "Read the chat.",
      target: { options: { connectors: "all" } },
    });
    expect(request.target?.options).toEqual([{ id: "connectors", value: "all" }]);
  });

  it("refuses a connector name that holds the list separator, quoting it", () => {
    expect(() =>
      decodeDelegateTaskInput({
        task: "Read the chat.",
        target: { options: { connectors: ["Slack, Notion"] } },
      }),
    ).toThrow(/cannot contain ",".*"Slack, Notion"/s);
  });

  it("refuses a list under any option id but connectors, naming the id", () => {
    expect(() =>
      decodeDelegateTaskInput({
        task: "Read the chat.",
        target: { options: { someStringOption: ["a", "b"] } },
      }),
    ).toThrow(/Only target\.options\.connectors takes a list.*"someStringOption"/s);
  });

  it("decodes cross-provider delegated task requests and durable results", () => {
    const request = decodeDelegateTaskInput({
      task: "Inspect the workspace and report the result.",
      target: {
        providerInstanceId: "claudeAgent",
        model: "claude-sonnet-4-6",
      },
      mode: "wait",
      timeoutMs: 5_000,
      clientRequestId: "delegate-1",
      runtimeMode: "inherit",
      interactionMode: "inherit",
    });
    const result = decodeDelegateTaskResult({
      taskId: "node-task-1",
      childThreadId: "thread-child-1",
      childRunId: "run-child-1",
      childNodeId: "node-task-1",
      status: "completed",
      workState: "result_available",
      hasPendingChildRuns: false,
      providerInstanceId: "claudeAgent",
      model: "claude-sonnet-4-6",
      summary: "Workspace inspected.",
      resultContextTransferId: "context-transfer-result-1",
      latestTerminalRunId: "run-child-1",
      latestTerminalStatus: "completed",
      latestTerminalSummary: "Workspace inspected.",
      latestTerminalResultContextTransferId: "context-transfer-result-1",
      hasPendingQuestion: false,
      pendingApproval: null,
      waitTimedOut: false,
    });

    expect(request.target?.providerInstanceId).toBe("claudeAgent");
    expect(result.status).toBe("completed");
    expect(result.summary).toBe("Workspace inspected.");
    expect(result.pendingApproval).toBeNull();
    const pendingApproval = {
      requestId: "request-approval-1",
      kind: "command",
      runId: "run-child-1",
    };
    expect(
      decodeDelegateTaskResult({
        ...result,
        pendingApproval: { ...pendingApproval, input: { command: "private command" } },
      }).pendingApproval,
    ).toEqual(pendingApproval);
    expect(() =>
      decodeDelegateTaskResult({
        ...result,
        pendingApproval: { ...pendingApproval, kind: "user_input" },
      }),
    ).toThrow();
  });
});
