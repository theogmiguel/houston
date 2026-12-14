import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { WorkflowDefinitionProblem } from "../workflow.ts";

/**
 * Where a workflow file stands with the person who owns this machine. A file runs only as the
 * exact content they approved: `pending` never ran, `changed` keeps running the version they
 * approved until they approve the new one, and `revoked` was approved once and no longer runs
 * until they approve it again.
 */
export const HoustonWorkflowApprovalState = Schema.Literals([
  "approved",
  "pending",
  "changed",
  "revoked",
]);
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
  /** The thread whose MCP credential asked, where the app shows the request; null from the CLI. */
  requestedBy: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /**
   * The workflow the file defines that the server starts, from `requestedBy`, with `input`, once a
   * person approves. The person sees both before they approve.
   */
  thenStart: Schema.NullOr(
    Schema.Struct({
      workflow: Schema.String,
      input: Schema.NullOr(Schema.Json).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /**
   * The file is no longer the bundle the request covers. It cannot be confirmed; the requester
   * asks again, and a person may drop it.
   */
  stale: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type HoustonWorkflowApprovalRequest = typeof HoustonWorkflowApprovalRequest.Type;

/**
 * Every reach outside the machine a file's approval lists, read from its text: `webhook` serves
 * a URL anything can post to; `github:write` changes issues or pull requests; `mergeQueue` lines
 * pull requests up to land; `network` imports a network module or calls `fetch`; `processes`
 * imports a module that starts other programs; `computed` is a spelling that cannot be read.
 */
export const HOUSTON_WORKFLOW_OFF_MACHINE = [
  "webhook",
  "github:write",
  "mergeQueue",
  "network",
  "processes",
  "computed",
] as const;
export type HoustonWorkflowOffMachine = (typeof HOUSTON_WORKFLOW_OFF_MACHINE)[number];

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
  /**
   * What approving the file lets it do off this machine, read from its text: values of
   * `HOUSTON_WORKFLOW_OFF_MACHINE`. A server newer than the client may send one this lacks.
   */
  offMachine: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** A person can switch a file off without taking its approval away. */
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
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
  /** Where the request is shown, and from where `thenStart` runs. */
  requestedBy: Schema.optional(Schema.String),
  /** Start this workflow when a person approves; the key makes a retried start one run. */
  thenStart: Schema.optional(
    Schema.Struct({
      workflow: Schema.String,
      input: Schema.optional(Schema.Json),
      idempotencyKey: Schema.String,
    }),
  ),
});
export const HoustonWorkflowApprovalRequested = Schema.Struct({
  request: HoustonWorkflowApprovalRequest,
  files: Schema.Array(Schema.String),
  runtimeModes: Schema.Array(Schema.String),
  permissions: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  offMachine: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  warnings: Schema.Array(Schema.String),
});
export type HoustonWorkflowApprovalRequested = typeof HoustonWorkflowApprovalRequested.Type;

/**
 * A person's confirmation. `hash` is the bundle they read: a file that changed since is refused.
 * With the `code` a requester printed, it confirms that request, which a terminal-scope client
 * can do for a request made from a terminal. Without a `code`, the person is confirming in the
 * app what they read there, so a request is not needed; a request for the file is spent.
 */
export const HoustonWorkflowApproveInput = Schema.Struct({
  name: Schema.String,
  hash: Schema.String,
  code: Schema.optional(Schema.String),
});
export const HoustonWorkflowRevokeInput = Schema.Struct({ name: Schema.String });
/**
 * A person's refusal of a pending request; the file keeps whatever approval it had. With `code`,
 * it refuses the request that code names and leaves a newer one for the file alone.
 */
export const HoustonWorkflowDenyInput = Schema.Struct({
  name: Schema.String,
  code: Schema.optional(Schema.String),
});
export const HoustonWorkflowSetEnabledInput = Schema.Struct({
  name: Schema.String,
  enabled: Schema.Boolean,
});
export const HoustonWorkflowApprovalResult = Schema.Struct({
  /** The approval was recorded or removed. */
  changed: Schema.Boolean,
  /** Why the file does not run yet, once the change is made. Empty when it runs. */
  problems: Schema.Array(WorkflowDefinitionProblem),
  /** The run the approved request asked to start, when it started. */
  started: Schema.optional(Schema.Struct({ runId: Schema.String })),
  /** Why the run the request asked to start did not start. */
  startProblem: Schema.optional(Schema.String),
});
export type HoustonWorkflowApprovalResult = typeof HoustonWorkflowApprovalResult.Type;

export class HoustonWorkflowApprovalError extends Schema.TaggedError<HoustonWorkflowApprovalError>()(
  "HoustonWorkflowApprovalError",
  { message: Schema.String },
) {}
