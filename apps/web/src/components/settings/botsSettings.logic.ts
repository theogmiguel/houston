import type { ModelSelection, RuntimeMode } from "@houston-app/contracts";
import { HOUSTON_BOT_LIMITS } from "@houston-app/contracts/houston/bots";
import type { HoustonBot, HoustonBotSaveInput } from "@houston-app/contracts/houston/bots";

import { SETTINGS_NAV_GROUPS, type SettingsPath } from "./settingsSearch";

export interface BotDraft {
  readonly name: string;
  readonly mark: string;
  readonly job: string;
  readonly instructions: string;
  readonly defaultProjectId: string;
  readonly otherProjectIds: ReadonlyArray<string>;
  readonly modelSelection: ModelSelection;
  readonly askedMode: RuntimeMode;
  readonly unattendedFullAccess: boolean;
  readonly maxAtOnce: number;
  readonly maxStartsPerDay: number;
  readonly maxMinutes: number;
}

export const EMPTY_BOT_DRAFT: BotDraft = {
  name: "",
  mark: "",
  job: "",
  instructions: "",
  defaultProjectId: "",
  otherProjectIds: [],
  modelSelection: { instanceId: "" as ModelSelection["instanceId"], model: "" },
  askedMode: "auto",
  unattendedFullAccess: false,
  maxAtOnce: 1,
  maxStartsPerDay: 6,
  maxMinutes: 20,
};

export function botDraftFrom(
  bot: HoustonBot,
  instructions: string,
  projects: ReadonlyArray<string>,
): BotDraft {
  return {
    name: bot.name,
    mark: bot.mark,
    job: bot.job,
    instructions,
    defaultProjectId: projects.includes(bot.defaultProjectId)
      ? bot.defaultProjectId
      : (projects[0] ?? bot.defaultProjectId),
    otherProjectIds: bot.otherProjectIds,
    modelSelection: bot.modelSelection,
    askedMode: bot.askedMode,
    unattendedFullAccess: bot.unattendedFullAccess,
    maxAtOnce: bot.maxAtOnce,
    maxStartsPerDay: bot.maxStartsPerDay,
    maxMinutes: bot.maxMinutes,
  };
}

/** What the editor tells the owner before a save; the server checks the same bounds. */
export function validateBotDraft(draft: BotDraft): ReadonlyArray<string> {
  const errors: Array<string> = [];
  if (draft.name.trim().length === 0) errors.push("A bot needs a name.");
  if (draft.name.length > HOUSTON_BOT_LIMITS.nameChars) {
    errors.push(
      `The name is ${draft.name.length} characters; the limit is ${HOUSTON_BOT_LIMITS.nameChars}.`,
    );
  }
  if (draft.mark.length > HOUSTON_BOT_LIMITS.markChars) {
    errors.push(
      `The mark is ${draft.mark.length} characters; the limit is ${HOUSTON_BOT_LIMITS.markChars}.`,
    );
  }
  if (draft.job.length > HOUSTON_BOT_LIMITS.jobChars) {
    errors.push(
      `The job line is ${draft.job.length} characters; the limit is ${HOUSTON_BOT_LIMITS.jobChars}.`,
    );
  }
  if (draft.instructions.length > HOUSTON_BOT_LIMITS.instructionsChars) {
    errors.push(
      `The instructions are ${draft.instructions.length} characters; the limit is ${HOUSTON_BOT_LIMITS.instructionsChars}.`,
    );
  }
  if (draft.defaultProjectId.length === 0) errors.push("Choose the bot's default project.");
  if (draft.modelSelection.instanceId.length === 0 || draft.modelSelection.model.length === 0) {
    errors.push("Choose the bot's account and model.");
  }
  for (const [label, value, bounds] of [
    ["Runs at once", draft.maxAtOnce, HOUSTON_BOT_LIMITS.atOnce],
    ["Self-started runs a day", draft.maxStartsPerDay, HOUSTON_BOT_LIMITS.startsPerDay],
    ["Minutes per run", draft.maxMinutes, HOUSTON_BOT_LIMITS.minutes],
  ] as const) {
    if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) {
      errors.push(`${label} must be ${bounds.min} to ${bounds.max}.`);
    }
  }
  if (draft.otherProjectIds.includes(draft.defaultProjectId)) {
    errors.push("The default project does not need to be listed among the other projects.");
  }
  return errors;
}

export function botSaveInput(
  draft: BotDraft,
  target: { readonly botId: string; readonly expectedRevision: number } | null,
): HoustonBotSaveInput {
  return {
    target,
    name: draft.name,
    mark: draft.mark,
    job: draft.job,
    instructions: draft.instructions,
    defaultProjectId: draft.defaultProjectId as HoustonBotSaveInput["defaultProjectId"],
    otherProjectIds: draft.otherProjectIds.filter(
      (projectId) => projectId !== draft.defaultProjectId,
    ) as unknown as HoustonBotSaveInput["otherProjectIds"],
    modelSelection: draft.modelSelection,
    askedMode: draft.askedMode,
    unattendedFullAccess: draft.unattendedFullAccess,
    maxAtOnce: draft.maxAtOnce,
    maxStartsPerDay: draft.maxStartsPerDay,
    maxMinutes: draft.maxMinutes,
  };
}

export interface InstructionDiffLine {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

/** A line difference of two instruction texts, as an editor shows it. */
export function diffInstructionLines(
  before: string,
  after: string,
): ReadonlyArray<InstructionDiffLine> {
  const left = before.split("\n");
  const right = after.split("\n");
  // Longest common subsequence of lines; instructions are bounded to 16,000 characters.
  const table = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i]![j] =
        left[i] === right[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const lines: Array<InstructionDiffLine> = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      lines.push({ kind: "same", text: left[i]! });
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      lines.push({ kind: "removed", text: left[i]! });
      i += 1;
    } else {
      lines.push({ kind: "added", text: right[j]! });
      j += 1;
    }
  }
  for (; i < left.length; i += 1) lines.push({ kind: "removed", text: left[i]! });
  for (; j < right.length; j += 1) lines.push({ kind: "added", text: right[j]! });
  return lines;
}

/** The two revisions a comparison starts with: the newest against the one before it. */
export function initialComparison(revisions: ReadonlyArray<{ readonly n: number }>): {
  readonly from: number | null;
  readonly to: number | null;
} {
  if (revisions.length === 0) return { from: null, to: null };
  return { from: revisions[1]?.n ?? revisions[0]!.n, to: revisions[0]!.n };
}

export interface BotAccountChoice {
  readonly instanceId: string;
  readonly driverKind: string;
  readonly models: ReadonlyArray<{ readonly slug: string }>;
}

/** A bot's account is a Claude account; this is the only driver that may be offered by default. */
export const CLAUDE_BOT_DRIVER = "claudeAgent";

export function claudeBotAccounts<T extends BotAccountChoice>(
  entries: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return entries.filter((entry) => entry.driverKind === CLAUDE_BOT_DRIVER);
}

/** The accounts the editor offers: every Claude account, and the current one if it is not. */
export function botAccountOptions<T extends BotAccountChoice>(
  entries: ReadonlyArray<T>,
  currentId: string | null,
): ReadonlyArray<T> {
  const claude = claudeBotAccounts(entries);
  if (currentId === null || claude.some((entry) => entry.instanceId === currentId)) return claude;
  const current = entries.find((entry) => entry.instanceId === currentId);
  return current === undefined ? claude : [...claude, current];
}

/** A new bot starts on the first Claude account and its first model, never a non-Claude entry. */
export function newBotDraft(
  projectIds: ReadonlyArray<string>,
  accounts: ReadonlyArray<BotAccountChoice>,
): BotDraft {
  const account = claudeBotAccounts(accounts)[0];
  return {
    ...EMPTY_BOT_DRAFT,
    defaultProjectId: projectIds[0] ?? "",
    modelSelection: {
      instanceId: (account?.instanceId ?? "") as ModelSelection["instanceId"],
      model: account?.models[0]?.slug ?? "",
    },
  };
}

/** Settings sections, with Bots only while Labs ▸ Bots is on. */
export function settingsNavGroupsFor(botsEnabled: boolean): typeof SETTINGS_NAV_GROUPS {
  if (botsEnabled) return SETTINGS_NAV_GROUPS;
  return SETTINGS_NAV_GROUPS.map((group) => ({
    ...group,
    paths: group.paths.filter((path: SettingsPath) => path !== "/settings/bots"),
  }));
}

export const RUNTIME_MODE_LABELS: Readonly<Record<RuntimeMode, string>> = {
  "approval-required": "Ask before changes",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

/** A selected value's name, or the value itself when the list no longer has it. */
export function botAccountLabel(
  entries: ReadonlyArray<{ readonly instanceId: string; readonly displayName: string }>,
  instanceId: string,
): string {
  const label = entries.find((entry) => entry.instanceId === instanceId)?.displayName.trim();
  return label ? label : instanceId;
}

export function botModelLabel(
  options: ReadonlyArray<{ readonly slug: string; readonly name: string }>,
  slug: string,
): string {
  const label = options.find((option) => option.slug === slug)?.name.trim();
  return label ? label : slug;
}

export function botEffortLabel(
  options: ReadonlyArray<{ readonly id: string; readonly label: string }>,
  id: string,
): string {
  const label = options.find((option) => option.id === id)?.label.trim();
  return label ? label : id;
}

export function botModeLabel(mode: string): string {
  return RUNTIME_MODE_LABELS[mode as RuntimeMode] ?? mode;
}

export function botProjectLabel(
  projects: ReadonlyArray<{ readonly id: string; readonly title: string }>,
  projectId: string,
): string {
  const label = projects.find((project) => project.id === projectId)?.title.trim();
  return label ? label : projectId;
}
