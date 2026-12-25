import type { HoustonSkillBody, ProviderDriverKind, ServerProvider } from "@houston-app/contracts";
import { isFileSkillPath, wrapSkillBlock } from "@houston-app/shared/composerSkillBlock";

import type { Translate } from "~/i18n/useT";
import { searchProviderSkills } from "../../providerSkillSearch";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

const TRAILING_WHITESPACE = /\s+$/u;

/** The `:` menu lists the provider's file-backed skills that match what follows the colon. */
export function skillExpandMenuItems(input: {
  readonly skills: ServerProvider["skills"];
  readonly provider: ProviderDriverKind;
  readonly query: string;
  readonly t: Translate;
}): ComposerCommandItem[] {
  const readable = input.skills.filter((skill) => isFileSkillPath(skill.path));
  return searchProviderSkills(readable, input.query).map((skill) => ({
    id: `skill-expand:${input.provider}:${skill.name}`,
    type: "skill-expand" as const,
    provider: input.provider,
    skill,
    label: `:${skill.name}`,
    description:
      skill.shortDescription ??
      skill.description ??
      (skill.scope ? input.t("{scope} skill", { scope: skill.scope }) : ""),
  }));
}

/** Sizes in the truncation notice are whole KB so the limit reads the same everywhere it shows. */
export function formatSkillKilobytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("en-US")} KB`;
}

/** The sentence that tells the reader, and the agent, that a skill was cut. */
export function skillTruncationNotice(skill: Pick<HoustonSkillBody, "totalBytes" | "limitBytes">) {
  return `Truncated at ${formatSkillKilobytes(skill.limitBytes)}; the skill file is ${formatSkillKilobytes(skill.totalBytes)}.`;
}

/** What an expanded skill adds to the prompt: its body, with the truncation notice when it was cut. */
export function skillExpansionText(skill: HoustonSkillBody): string {
  const body = skill.body.replace(TRAILING_WHITESPACE, "");
  return skill.truncated ? `${body}\n\n[${skillTruncationNotice(skill)}]` : body;
}

/**
 * The prompt text that replaces the `:` token. A block starts its own line, and the caret lands on
 * a fresh line after it. With the rich composer off there is no block to collapse, so the text
 * goes in as it is.
 */
export function skillExpansionReplacement(input: {
  readonly skill: HoustonSkillBody;
  readonly textBefore: string;
  readonly asBlock: boolean;
}): string {
  const text = skillExpansionText(input.skill);
  if (!input.asBlock) return `${text}\n`;
  const lead = input.textBefore.length === 0 || input.textBefore.endsWith("\n") ? "" : "\n";
  return `${lead}${wrapSkillBlock(input.skill.name, text)}\n`;
}
