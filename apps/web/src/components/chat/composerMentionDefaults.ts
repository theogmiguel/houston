import type {
  ComposerThreadCandidate,
  ComposerThreadItem,
} from "@houston-app/client-runtime/composerThreadItems";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type ProviderInstanceId,
  type ThreadId,
} from "@houston-app/contracts";

import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import type { TurnDiffSummary } from "../../types";
import { providerModelKey } from "../../modelOrdering";
import { composerModelItem } from "./composerModelMentions";
import type { ModelEsque } from "./providerIconUtils";

// What a bare `@` offers before anything is typed: a glance, not a listing, so each kind is short
// enough for all three headings to show without scrolling.
const CHANGED_FILE_LIMIT = 3;
const RECENT_THREAD_LIMIT = 2;
const RECENT_MODEL_LIMIT = 2;

/** Files the thread changed, newest turn first. */
export function threadChangedPaths(summaries: ReadonlyArray<TurnDiffSummary>): string[] {
  const paths = new Set<string>();
  for (let index = summaries.length - 1; index >= 0; index -= 1) {
    for (const file of summaries[index]!.files) {
      paths.add(file.path);
      if (paths.size === CHANGED_FILE_LIMIT) return [...paths];
    }
  }
  return [...paths];
}

/** The threads a mention could name, newest activity first. */
export function recentMentionThreads(input: {
  readonly shells: ReadonlyArray<ComposerThreadCandidate>;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly excludeThreadId: ThreadId | null;
}): ComposerThreadItem[] {
  const recency = (shell: ComposerThreadCandidate) =>
    String(shell.latestUserMessageAt ?? shell.updatedAt);
  return input.shells
    .filter(
      (shell) =>
        (shell.environmentId === input.environmentId ||
          input.linkedEnvironments.has(shell.environmentId)) &&
        shell.id !== input.excludeThreadId &&
        shell.archivedAt === null &&
        isListedThreadLineage(shell.lineage),
    )
    .toSorted((a, b) => recency(b).localeCompare(recency(a)))
    .slice(0, RECENT_THREAD_LIMIT)
    .map((shell) => ({
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread",
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: "",
    }));
}

/** Favourite models first, then each ready provider's first model. */
export function recentMentionModels(input: {
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly favorites: ReadonlyArray<{ provider: ProviderInstanceId; model: string }>;
}) {
  const offered = input.instanceEntries
    .filter(isProviderInstancePickerReady)
    .flatMap((entry) =>
      (input.modelOptionsByInstance.get(entry.instanceId) ?? [])
        .filter((option) => !option.isLegacy && !option.isUnavailable)
        .map((option) => ({ entry, option })),
    );
  const keys = new Set(input.favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  const favorites = offered.filter(({ entry, option }) =>
    keys.has(providerModelKey(entry.instanceId, option.slug)),
  );
  const firsts = offered.filter(
    ({ entry }, index) => offered.findIndex((other) => other.entry === entry) === index,
  );
  return [...new Set([...favorites, ...firsts])]
    .slice(0, RECENT_MODEL_LIMIT)
    .map(({ entry, option }) => composerModelItem(entry, option));
}
