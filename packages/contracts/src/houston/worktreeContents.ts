import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";

/** A count and the first few names, relative to the worktree. Never file contents. */
export const HoustonWorktreeContentsGroup = Schema.Struct({
  count: NonNegativeInt,
  names: Schema.Array(Schema.String),
});
export type HoustonWorktreeContentsGroup = typeof HoustonWorktreeContentsGroup.Type;

export const HoustonWorktreeContentsInput = Schema.Struct({
  /** A folder a thread uses; other folders are refused. */
  path: TrimmedNonEmptyString,
});
export type HoustonWorktreeContentsInput = typeof HoustonWorktreeContentsInput.Type;

/** What deleting a worktree would take with it. */
export const HoustonWorktreeContents = Schema.Struct({
  changed: HoustonWorktreeContentsGroup,
  untracked: HoustonWorktreeContentsGroup,
  ignored: HoustonWorktreeContentsGroup,
  nestedRepositories: HoustonWorktreeContentsGroup,
  commitsOnNoBranch: NonNegativeInt,
  /** False when part of the folder could not be read, so zero counts do not mean empty. */
  complete: Schema.Boolean,
});
export type HoustonWorktreeContents = typeof HoustonWorktreeContents.Type;

export class HoustonWorktreeContentsError extends Schema.TaggedError<HoustonWorktreeContentsError>()(
  "HoustonWorktreeContentsError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}
