import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { WorkflowDefinitionProblem } from "../workflow.ts";

/**
 * Where a workflow file stands with the person who owns this machine. A file runs only as the
 * exact content they approved: `pending` never ran, and `changed` keeps running the version they
 * approved until they approve the new one.
 */
export const HoustonWorkflowApprovalState = Schema.Literals(["approved", "pending", "changed"]);
export type HoustonWorkflowApprovalState = typeof HoustonWorkflowApprovalState.Type;

/**
 * An approval someone asked for and a person has not confirmed. The code is what the person
 * compares with the one the requester printed before they confirm it in the app.
 */
export const HoustonWorkflowApprovalRequest = Schema.Struct({
  name: Schema.String,
  /** The bundle the request covers: confirming it approves exactly this. */
  hash: Schema.String,
  /** One-time: confirming spends it, and it expires at `expiresAt`. */
  code: Schema.String,
  requestedAt: Schema.String,
  expiresAt: Schema.String,
});
export type HoustonWorkflowApprovalRequest = typeof HoustonWorkflowApprovalRequest.Type;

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
  /** The runtime modes the file's agent steps ask for, by literal, and `computed` when one is not. */
  runtimeModes: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * What the file declares it may do beyond its own run, such as `threads:send`, and `computed`
   * when a declaration is not spelled out in the file. `starts:<name>` lists a workflow the file
   * may start or invoke, and `starts:computed` one it does not name; the started workflow runs
   * with its own approved permissions. Approving the file approves these.
   */
  permissions: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** An approval someone asked for that waits on a person to confirm it. */
  pendingRequest: Schema.NullOr(HoustonWorkflowApprovalRequest).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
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
/** A file of a bundle as it is stored: its text exactly, for hashing and for running. */
export const HoustonWorkflowBundleFile = Schema.Struct({
  path: Schema.String,
  source: Schema.String,
});
export type HoustonWorkflowBundleFile = typeof HoustonWorkflowBundleFile.Type;
/**
 * A file of a bundle as a person reads it: every character a terminal or a window would act on
 * instead of showing (escape sequences, carriage returns, bidirectional controls) is written out
 * as `\u{…}`, and `flags` says which kinds the file held.
 */
export const HoustonWorkflowReviewFile = Schema.Struct({
  path: Schema.String,
  source: Schema.String,
  flags: Schema.Array(Schema.String),
});
export type HoustonWorkflowReviewFile = typeof HoustonWorkflowReviewFile.Type;
export const HoustonWorkflowApprovalDetail = Schema.Struct({
  approval: HoustonWorkflowFileApproval,
  current: Schema.Array(HoustonWorkflowReviewFile),
  approved: Schema.NullOr(Schema.Array(HoustonWorkflowReviewFile)),
  /** What the person should know before approving, such as hidden characters in a file. */
  warnings: Schema.Array(Schema.String),
});
export type HoustonWorkflowApprovalDetail = typeof HoustonWorkflowApprovalDetail.Type;

/**
 * Asks for the approval of `name` as the bundle `hash` names: the one the requester read. Nothing
 * runs; a person confirms the request in the app with the code it returns.
 */
export const HoustonWorkflowRequestApprovalInput = Schema.Struct({
  name: Schema.String,
  hash: Schema.String,
});
export const HoustonWorkflowApprovalRequested = Schema.Struct({
  request: HoustonWorkflowApprovalRequest,
  files: Schema.Array(Schema.String),
  runtimeModes: Schema.Array(Schema.String),
  permissions: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  warnings: Schema.Array(Schema.String),
});
export type HoustonWorkflowApprovalRequested = typeof HoustonWorkflowApprovalRequested.Type;

/**
 * A person's confirmation of a pending request. `hash` and `code` are the request's: a file that
 * changed since, a code that was not issued for it or one that was spent or expired is refused.
 */
export const HoustonWorkflowApproveInput = Schema.Struct({
  name: Schema.String,
  hash: Schema.String,
  code: Schema.String,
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
