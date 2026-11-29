import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ServerProvider,
  ServerSettings,
} from "@houston-app/contracts";
import type { HoustonBot } from "@houston-app/contracts/houston/bots";
import type { EnvironmentProject } from "@houston-app/client-runtime/state/shell";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@houston-app/shared/usageLimits";

import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";

export interface QuickComposerProjectOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
}

export interface QuickComposerBotOption {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly defaultProjectKey: string | null;
  /** Every project the bot may work in, as composer keys. */
  readonly projectKeys: ReadonlyArray<string>;
  readonly limitedUntil: string | null;
}

export interface QuickComposerImage {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly previewUrl: string;
  readonly file: File;
}

export interface QuickComposerSubmitInput {
  readonly prompt: string;
  readonly images: ReadonlyArray<QuickComposerImage>;
}

export type QuickComposerSubmitResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

export function quickComposerProjectKey(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): string {
  return `${environmentId}:${projectId}`;
}

export function resolveQuickComposerStart(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly project: EnvironmentProject | null;
  readonly now: number;
}):
  | {
      readonly ok: true;
      readonly modelSelection: ModelSelection;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
    }
  | { readonly ok: false; readonly message: string } {
  const resolved = resolveProjectSettings(input.settings, input.projectId, input.project);
  const defaultSelection =
    resolved.settings.defaultModelSelection ??
    resolveProjectDefaultProviderModelSelection(
      input.providers,
      resolved.settings,
      input.projectId,
    );
  const resolution = resolveNewThreadModelSelection({
    defaultSelection,
    fallbackSelection: resolved.settings.fallbackModelSelection,
    providers: input.providers,
    settings: resolved.settings,
    projectId: input.projectId,
    now: input.now,
  });
  if (resolution.selection === null) {
    return {
      ok: false,
      message: "No model is ready for this project. Set up a provider in Settings > Providers.",
    };
  }
  return {
    ok: true,
    modelSelection: resolution.selection,
    runtimeMode: resolved.settings.defaultRuntimeMode,
    interactionMode: "default",
  };
}

/** The picker's bots: only switched-on bots of an environment with labs on, each with its projects. */
export function quickComposerBotOptions(input: {
  readonly bots: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly bot: HoustonBot;
  }>;
  readonly projects: ReadonlyArray<QuickComposerProjectOption>;
}): ReadonlyArray<QuickComposerBotOption> {
  return input.bots
    .filter(({ bot }) => bot.enabled)
    .map(({ environmentId, bot }) => {
      const projectKeys = [bot.defaultProjectId, ...bot.otherProjectIds].map((projectId) =>
        quickComposerProjectKey(environmentId, projectId),
      );
      const available = projectKeys.filter((key) =>
        input.projects.some((project) => project.key === key),
      );
      return {
        id: bot.id,
        environmentId,
        name: bot.name,
        defaultProjectKey: available[0] ?? null,
        projectKeys: available,
        limitedUntil: bot.limitedUntil ?? null,
      };
    })
    .filter((bot) => bot.defaultProjectKey !== null)
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

/** The projects a bot may use, in the order the composer lists them. */
export function quickComposerProjectsForBot(
  projects: ReadonlyArray<QuickComposerProjectOption>,
  bot: QuickComposerBotOption | null,
): ReadonlyArray<QuickComposerProjectOption> {
  if (bot === null) return projects;
  const allowed = new Set(bot.projectKeys);
  return projects.filter((project) => allowed.has(project.key));
}

/** "limited until 3:45 PM", or null when the account is not limited. */
export function formatLimitedUntil(
  limitedUntil: string | null,
  now: number = Date.now(),
): string | null {
  if (limitedUntil === null) return null;
  const at = Date.parse(limitedUntil);
  if (!Number.isFinite(at)) return null;
  const time = new Intl.DateTimeFormat(undefined, {
    ...(at - now > 24 * 60 * 60_000 ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(at));
  return `limited until ${time}`;
}

/** Why a click cannot go to the picked bot; never an ordinary thread in its place. */
export function quickComposerBotRefusal(input: {
  readonly botSelected: boolean;
  readonly botMissing: boolean;
  readonly prompt: string;
  readonly imageCount: number;
}): string | null {
  if (input.botMissing) {
    return "The bot you picked is no longer available. Pick it again, or choose No bot.";
  }
  if (input.botSelected && input.prompt.trim().length === 0 && input.imageCount > 0) {
    return "A bot needs a message to answer. Images alone are not enough.";
  }
  return null;
}
