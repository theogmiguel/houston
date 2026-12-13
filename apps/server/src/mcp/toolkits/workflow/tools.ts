import {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalRequested,
  HoustonWorkflowApprovalResult,
  HoustonWorkflowApprovals,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
  WorkflowHook,
} from "@houston-app/contracts";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import { WorkflowRun, WorkflowRunStatus, WorkflowStep } from "../../../workflows/WorkflowStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Stands where a hook URL's secret token was. */
export const TOKEN_WITHHELD = "[withheld]";

export const WORKFLOW_READ_ACTIONS = [
  "list",
  "read",
  "questions",
  "store",
  "approvals",
  "approval",
] as const;

// Wait names, store keys and channels match exactly, so they keep their spaces.
const ExactName = Schema.String.check(
  Schema.makeFilter((name: string) => name.trim().length > 0, { expected: "a non-blank string" }),
);

const WorkflowTool = Tool.make("houston_workflow_run", {
  description:
    "Durable workflow runs on this server (not `houston_workflow_stop`, which stops a Claude sub-agent workflow). start: `workflow`, `input`, `idempotencyKey` (same key, same run). list: runs, newest first, by `status`, `tag` and `subject` (the web address or thread id a run is about); page with `limit` and `before` (the last run's id), and `more` says whether older runs follow (a page lists a skipped run no other run invoked only by `status`). read: one run and its steps. questions: what runs ask a person, by `kind`. hooks: the workflows' hook URLs, with each secret token withheld. store: what workflows keep, under keys starting with `key`; store_set a `key` to `value`; store_delete. signal: wake a wait with `value`, addressed by `runId` and `wait`, or by `workflow` and `channel`; answers a question as `{choice, reason?}`. withdraw: end the question `wait` of `runId` unanswered, with an optional `reason`; its run goes on as if the question timed out. resume: run a paused run's failed step again. cancel. approvals: where each workflow file stands (pending, approved, changed), and any approval waiting on a person. approval: one `file` as a person must read it, with its hash. request_approval: `file` and the `hash` you read; records a request and returns a one-time code, and approves nothing: a person confirms it in the Houston app. revoke_approval: `file`.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...WORKFLOW_READ_ACTIONS,
      "hooks",
      "start",
      "signal",
      "resume",
      "cancel",
      "withdraw",
      "store_set",
      "store_delete",
      "request_approval",
      "revoke_approval",
    ]),
    file: Schema.optional(TrimmedNonEmptyString),
    hash: Schema.optional(TrimmedNonEmptyString),
    workflow: Schema.optional(TrimmedNonEmptyString),
    input: Schema.optional(Schema.Json),
    idempotencyKey: Schema.optional(TrimmedNonEmptyString),
    runId: Schema.optional(TrimmedNonEmptyString),
    status: Schema.optional(WorkflowRunStatus),
    tag: Schema.optional(ExactName),
    subject: Schema.optional(ExactName),
    kind: Schema.optional(ExactName),
    wait: Schema.optional(ExactName),
    key: Schema.optional(ExactName),
    channel: Schema.optional(ExactName),
    value: Schema.optional(Schema.Json),
    signalId: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description: "Reuse it to retry the same signal. A new signal gets a new id.",
      }),
    ),
    reason: Schema.optional(Schema.String),
    before: Schema.optional(TrimmedNonEmptyString),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  success: Schema.Struct({
    run: Schema.optional(WorkflowRun),
    steps: Schema.optional(Schema.Array(WorkflowStep)),
    runs: Schema.optional(Schema.Array(WorkflowRun)),
    more: Schema.optional(Schema.Boolean),
    questions: Schema.optional(Schema.Array(Workflows.WorkflowQuestion)),
    hooks: Schema.optional(Schema.Array(WorkflowHook)),
    entries: Schema.optional(
      Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Json })),
    ),
    delivery: Schema.optional(Schema.Literals(["delivered", "buffered"])),
    alreadyDelivered: Schema.optional(Schema.Boolean),
    withdrawal: Schema.optional(Schema.Literals(["withdrawn", "not_open"])),
    approvals: Schema.optional(HoustonWorkflowApprovals),
    approval: Schema.optional(HoustonWorkflowApprovalDetail),
    approvalRequest: Schema.optional(HoustonWorkflowApprovalRequested),
    approvalRevoked: Schema.optional(HoustonWorkflowApprovalResult),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Workflows.Workflows,
    WorkflowRuntime.WorkflowDefinitions,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Workflow runs")
  .annotate(Tool.Destructive, true)
  // Outside clients and the CLI drive workflows. An agent in a thread reaches them through the
  // CLI, so the tool costs no thread any context. Approving a workflow file is not done here: this
  // tool can only ask for an approval, which a person confirms with their own client's session.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const WorkflowToolkit = Toolkit.make(WorkflowTool);
