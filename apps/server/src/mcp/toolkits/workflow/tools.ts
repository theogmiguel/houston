import {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalRequested,
  HoustonWorkflowApprovalResult,
  HoustonWorkflowApprovals,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
  WorkflowHook,
  WorkflowRunUsage,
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
    "Durable workflow runs on this server (not `houston_workflow_stop`, which stops a Claude sub-agent workflow). To run a workflow: write its file in the workflows folder, read it with `approval` (gives its `hash`), then `request_approval` with `file`, that `hash` and `workflow`, `input`, `idempotencyKey` to start once approved. A person approves with one click in this thread and you are told how the request ends; a file already approved at that hash starts at once, and a changed file asks again. start: `workflow`, `input`, `idempotencyKey` (same key, same run). list: runs newest first, filtered by `status`, `tag`, `subject`; page with `limit` and `before`. read: a run and its steps by `runId`. questions: what runs ask a person, by `kind`. resume: run a paused run's failed step again. cancel. approvals: where each file stands. In a thread, list, read and questions cover only runs this thread started, and resume and cancel only its own. Outside a thread also: hooks (URLs with their token withheld), store, store_set and store_delete (`key`, `value`), signal (`runId` and `wait`, or `workflow` and `channel`, with `value`; an answer is `{choice, reason?}`), withdraw (`runId`, `wait`, `reason`) and revoke_approval (`file`).",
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
    usage: Schema.optional(WorkflowRunUsage),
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
  // Approving a workflow file is not done here: this tool can only ask for an approval, which a
  // person confirms with their own client's session.
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileWorkflowsOff);

export const WorkflowToolkit = Toolkit.make(WorkflowTool);
