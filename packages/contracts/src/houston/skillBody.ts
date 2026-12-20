import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

/**
 * Largest skill body the composer expands, in bytes. A skill is a prompt-sized document;
 * 64 KiB holds the longest skills in common use and leaves room for a second expansion under
 * the provider turn's 120,000-character input cap.
 */
export const HOUSTON_SKILL_BODY_MAX_BYTES = 65_536;

export const HoustonSkillBodyInput = Schema.Struct({
  /** The provider instance whose skill list names the skill. */
  instanceId: ProviderInstanceId,
  /** The folder the thread runs in, for providers that scan skills per folder. */
  cwd: Schema.optionalKey(TrimmedNonEmptyString),
  /** The skill's name as the provider lists it. The server resolves the file from its own scan. */
  name: TrimmedNonEmptyString,
});
export type HoustonSkillBodyInput = typeof HoustonSkillBodyInput.Type;

export const HoustonSkillBody = Schema.Struct({
  name: TrimmedNonEmptyString,
  /** The skill file without its frontmatter, cut at `limitBytes` when it is longer. */
  body: Schema.String,
  /** Size of the skill file on disk, frontmatter included. */
  totalBytes: NonNegativeInt,
  limitBytes: PositiveInt,
  truncated: Schema.Boolean,
});
export type HoustonSkillBody = typeof HoustonSkillBody.Type;

export const HoustonSkillBodyErrorKind = Schema.Literals([
  "unknown-skill",
  "not-a-file",
  "unreadable",
  /** The provider lists the skill without a file behind it, so there is no body to read. */
  "unsupported-provider",
]);
export type HoustonSkillBodyErrorKind = typeof HoustonSkillBodyErrorKind.Type;

/** `message` names the skill, the provider instance and what was expected. */
export class HoustonSkillBodyError extends Schema.TaggedError<HoustonSkillBodyError>()(
  "HoustonSkillBodyError",
  {
    kind: HoustonSkillBodyErrorKind,
    message: Schema.String,
  },
) {}
