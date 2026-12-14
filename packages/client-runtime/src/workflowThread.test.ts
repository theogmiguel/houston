import type {
  HoustonWorkflowApprovals,
  HoustonWorkflowFileApproval,
  WorkflowQuestion,
  WorkflowRun,
} from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveWorkflowNeeds,
  openApprovalRequests,
  readWorkflowQuestion,
  threadWorkflowItems,
  workflowRunAgentsSummary,
} from "./workflowThread.ts";

const approval = (
  name: string,
  request: { requestedBy: string | null; expiresAt: string; stale?: boolean } | null,
): HoustonWorkflowFileApproval => ({
  name,
  state: "pending",
  hash: `hash-${name}`,
  files: [name],
  approvedHash: null,
  approvedAt: null,
  runtimeModes: [],
  permissions: [],
  offMachine: [],
  enabled: true,
  pendingRequest:
    request === null
      ? null
      : {
          name,
          hash: `hash-${name}`,
          code: "ABCD-EFGH",
          requestedAt: "2026-12-14T09:58:00Z",
          expiresAt: request.expiresAt,
          requestedBy: request.requestedBy,
          thenStart: null,
          stale: request.stale ?? false,
        },
});

const approvals = (files: HoustonWorkflowFileApproval[]): HoustonWorkflowApprovals => ({
  directory: "/workflows",
  files,
});

const run = (runId: string, patch: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId,
  workflow: "release",
  version: 1,
  title: "release",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-12-14T09:59:00Z",
  updatedAt: "2026-12-14T09:59:30Z",
  endedAt: null,
  ...patch,
});

const FUTURE = "2026-12-14T10:08:00Z";
const PAST = "2026-12-14T09:59:59Z";

describe("openApprovalRequests", () => {
  it("lists what the server lists, whatever this clock says, stale requests included", () => {
    const listed = openApprovalRequests(
      approvals([
        approval("a.ts", { requestedBy: "t1", expiresAt: FUTURE }),
        // The server's clock ends a request and announces it; this client does not second-guess it.
        approval("b.ts", { requestedBy: "t1", expiresAt: PAST }),
        approval("c.ts", null),
        approval("d.ts", { requestedBy: "t1", expiresAt: FUTURE, stale: true }),
      ]),
    );
    expect(listed.map((entry) => [entry.approval.name, entry.request.stale])).toEqual([
      ["a.ts", false],
      ["b.ts", false],
      ["d.ts", true],
    ]);
    expect(openApprovalRequests(null)).toEqual([]);
  });
});

describe("threadWorkflowItems", () => {
  it("keeps one thread's requests and runs, in the order they happened", () => {
    const items = threadWorkflowItems({
      threadId: "t1",
      approvals: approvals([
        approval("a.ts", { requestedBy: "t1", expiresAt: FUTURE }),
        approval("b.ts", { requestedBy: "t2", expiresAt: FUTURE }),
        approval("c.ts", { requestedBy: null, expiresAt: FUTURE }),
      ]),
      runs: [
        run("r1", { originThreadId: "t1", startedAt: "2026-12-14T09:50:00Z" }),
        run("r2", { originThreadId: "t2" }),
        run("r3"),
      ],
    });
    expect(items.map((item) => item.id)).toEqual([
      "workflow-run:r1",
      "workflow-approval:a.ts:hash-a.ts",
    ]);
  });
});

describe("workflowRunAgentsSummary", () => {
  it("counts agent steps only, as the Claude workflow row does", () => {
    expect(
      workflowRunAgentsSummary([
        { kind: "agent", status: "running" },
        { kind: "agent", status: "completed" },
        { kind: "agent", status: "completed" },
        { kind: "wait", status: "running" },
      ]),
    ).toBe("3 agents · 1 working · 2 done");
    expect(workflowRunAgentsSummary([{ kind: "wait", status: "running" }])).toBeNull();
    expect(workflowRunAgentsSummary([{ kind: "agent", status: "failed" }])).toBe(
      "1 agent · 1 failed",
    );
  });
});

const question = (patch: Partial<WorkflowQuestion> = {}): WorkflowQuestion => ({
  runId: "r1",
  name: "ship-it",
  request: {
    title: "Ship it?",
    choices: ["ship", "hold"],
    choiceDetails: [{ value: "hold", requireReason: true, description: "Why wait" }],
    links: [
      { label: "PR", url: "https://github.com/a/b/pull/1" },
      { label: "bad", url: "javascript:alert(1)" },
    ],
  },
  askedAt: "2026-12-14T09:59:40Z",
  thread: null,
  ...patch,
});

describe("readWorkflowQuestion", () => {
  it("reads choices, their reasons and web links, and drops anything else", () => {
    expect(readWorkflowQuestion(question())).toEqual({
      title: "Ship it?",
      choices: [
        { id: "ship", description: null, requireReason: false },
        { id: "hold", description: "Why wait", requireReason: true },
      ],
      links: [{ label: "PR", url: "https://github.com/a/b/pull/1" }],
    });
  });

  it("falls back to the question's name and bounds long text", () => {
    expect(readWorkflowQuestion(question({ request: "nonsense" }))).toEqual({
      title: "ship-it",
      choices: [],
      links: [],
    });
    const long = readWorkflowQuestion(question({ request: { title: "x".repeat(500) } }));
    expect(long.title).toHaveLength(240);
    expect(long.title.endsWith("…")).toBe(true);
  });
});

describe("deriveWorkflowNeeds", () => {
  it("collects approval requests, open questions and paused runs, oldest first", () => {
    const needs = deriveWorkflowNeeds({
      approvals: approvals([approval("a.ts", { requestedBy: "t1", expiresAt: FUTURE })]),
      snapshot: {
        runs: [
          run("r1", { originThreadId: "t9" }),
          run("r2", { status: "paused", updatedAt: "2026-12-14T09:57:00Z", originThreadId: "t2" }),
        ],
        questions: [question()],
      },
    });
    expect(needs.map((need) => [need.key, need.threadId])).toEqual([
      ["paused:r2", "t2"],
      ["approval:a.ts:hash-a.ts", "t1"],
      ["question:r1:ship-it", "t9"],
    ]);
  });

  it("is empty while nothing has loaded", () => {
    expect(deriveWorkflowNeeds({ approvals: null, snapshot: null })).toEqual([]);
  });
});
