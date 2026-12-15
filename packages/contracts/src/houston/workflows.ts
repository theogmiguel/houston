import * as Schema from "effect/Schema";

import { WorkflowDefinitionProblem } from "../workflow.ts";

/**
 * Where a workflow file stands with the person who owns this machine. A file runs only as the
 * exact content they approved: `pending` never ran, and `changed` keeps running the version they
 * approved until they approve the new one.
 */
export const HoustonWorkflowApprovalState = Schema.Literals(["approved", "pending", "changed"]);
export type HoustonWorkflowApprovalState = typeof HoustonWorkflowApprovalState.Type;

export const HoustonWorkflowFileApproval = Schema.Struct({
  /** The file's name in the workflows folder. */
  name: Schema.String,
  state: HoustonWorkflowApprovalState,
  /** SHA-256 of the file and the helper files it imports, as they are on disk now. */
  hash: Schema.String,
  /** What the hash covers, relative to the workflows folder, the file itself first. */
  files: Schema.Array(Schema.String),
  /** The hash that runs, when one was approved. */
  approvedHash: Schema.NullOr(Schema.String),
  approvedAt: Schema.NullOr(Schema.String),
});
export type HoustonWorkflowFileApproval = typeof HoustonWorkflowFileApproval.Type;

export const HoustonWorkflowApprovals = Schema.Struct({
  directory: Schema.String,
  files: Schema.Array(HoustonWorkflowFileApproval),
});
export type HoustonWorkflowApprovals = typeof HoustonWorkflowApprovals.Type;

export const HoustonWorkflowApprovalsInput = Schema.Struct({});

/** One file's bundle as it is on disk and as it was approved, for a person to compare. */
export const HoustonWorkflowApprovalDetailInput = Schema.Struct({ name: Schema.String });
export const HoustonWorkflowBundleFile = Schema.Struct({
  path: Schema.String,
  source: Schema.String,
});
export type HoustonWorkflowBundleFile = typeof HoustonWorkflowBundleFile.Type;
export const HoustonWorkflowApprovalDetail = Schema.Struct({
  approval: HoustonWorkflowFileApproval,
  current: Schema.Array(HoustonWorkflowBundleFile),
  approved: Schema.NullOr(Schema.Array(HoustonWorkflowBundleFile)),
});
export type HoustonWorkflowApprovalDetail = typeof HoustonWorkflowApprovalDetail.Type;

/** `hash` is the one the person saw, so a file that changed since is refused, not approved unseen. */
export const HoustonWorkflowApproveInput = Schema.Struct({
  name: Schema.String,
  hash: Schema.String,
});
export const HoustonWorkflowRevokeInput = Schema.Struct({ name: Schema.String });
export const HoustonWorkflowApprovalResult = Schema.Struct({
  /** The approval was recorded or removed. */
  changed: Schema.Boolean,
  /** Why the file does not run yet, once the change is made. Empty when it runs. */
  problems: Schema.Array(WorkflowDefinitionProblem),
});
export type HoustonWorkflowApprovalResult = typeof HoustonWorkflowApprovalResult.Type;

export class HoustonWorkflowApprovalError extends Schema.TaggedError<HoustonWorkflowApprovalError>()(
  "HoustonWorkflowApprovalError",
  { message: Schema.String },
) {}
