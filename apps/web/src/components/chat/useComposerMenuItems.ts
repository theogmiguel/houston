import {
  matchComposerEnvironmentItems,
  matchComposerThreadItems,
} from "@houston-app/client-runtime/composerThreadItems";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import type {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  PullRequestListInput,
  ScopedThreadRef,
  ServerProvider,
  ThreadId,
  ThreadPullRequestLink,
} from "@houston-app/contracts";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@houston-app/shared/composerPullRequestMatches";
import { formatProviderSkillDisplayName } from "@houston-app/shared/inlineSkills";

import type { ComposerTrigger } from "../../composer-logic";
import type { DraftId } from "../../composerDraftStore";
import { basenameOfPath } from "../../pierre-icons";
import { useT } from "../../i18n/useT";
import { useEnvironmentModelPreferences } from "../../hooks/useSettings";
import {
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@houston-app/client-runtime/providerSkills";
import type { ComposerPathSearchTarget } from "@houston-app/client-runtime/state/threads";
import { searchProviderSkills } from "../../providerSkillSearch";
import {
  useProjects,
  useThreadCheckpointSummaries,
  useVisibleThreadShells,
} from "~/state/entities";
import { useEnvironmentIdentities, useEnvironmentMachines } from "~/state/environments";
import { offersLinkedEnvironmentsAtom } from "~/state/peerLinks";
import {
  pullRequestEnvironment,
  usePullRequestList,
  type EnvironmentQueryTarget,
} from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useComposerPathSearch, useDebouncedValue, useThreadSearch } from "~/state/queries";
import {
  matchesPullRequestQuery,
  rankPullRequestMatches,
} from "../pullRequest/pullRequestList.logic";
import type { TerminalCommandEntry } from "../../composerTerminalCommands";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { matchComposerModelItems } from "./composerModelMentions";
import { skillExpandMenuItems } from "./composerSkillExpansion";
import type { ModelEsque } from "./providerIconUtils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  builtInSlashCommandItems,
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
  terminalCommandSlashItems,
} from "./composerSlashCommandSearch";
import {
  recentMentionModels,
  recentMentionThreads,
  threadChangedPaths,
} from "./composerMentionDefaults";

const COMPOSER_PULL_REQUEST_LIST_LIMIT = 99;
const COMPOSER_PULL_REQUEST_RESULT_LIMIT = 12;
const SKILL_SOURCE_LABEL: Record<ProviderSkillSourceKind, string> = {
  app: "App",
  repo: "Repo",
  project: "Project",
  personal: "Personal",
  system: "System",
  other: "Provider",
};
const EMPTY_PULL_REQUEST_LIST_TARGETS: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>> =
  [];

/** Builds the @, /, $ and # suggestion lists, running the searches each trigger needs. */
export function useComposerMenuItems({
  composerTrigger,
  environmentId,
  linkedEnvironments,
  gitCwd,
  activeThreadId,
  pullRequestProjectId,
  pullRequestRepository,
  threadPullRequests,
  planModeUiEnabled,
  sideChatAvailable,
  sideChatDisabledReason,
  freshSessionAvailable,
  compactSlashCommandAvailable,
  activeProjectId,
  selectedProvider,
  selectedProviderSkills,
  selectedProviderSlashCommands,
  terminalCommandEntries,
  showSkillsInSlashMenu,
  workspaceSkillsScanning,
  questionAttachmentTarget,
  modelMentions,
}: {
  readonly composerTrigger: ComposerTrigger | null;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly gitCwd: string | null;
  readonly activeThreadId: ThreadId | null;
  readonly pullRequestProjectId: ProjectId | null;
  readonly pullRequestRepository: string | null;
  readonly threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly planModeUiEnabled: boolean;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly freshSessionAvailable: boolean;
  readonly compactSlashCommandAvailable: boolean;
  readonly activeProjectId: ProjectId | null;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedProviderSkills: ServerProvider["skills"];
  readonly selectedProviderSlashCommands: ServerProvider["slashCommands"];
  readonly terminalCommandEntries: ReadonlyArray<TerminalCommandEntry>;
  readonly showSkillsInSlashMenu: boolean;
  readonly workspaceSkillsScanning: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly modelMentions: {
    readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  };
}) {
  const t = useT();
  // Thread mentions rank by recency as of when the composer mounted.
  const [now] = useState(() => Date.now());
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const pathTriggerQuery = composerTrigger?.kind === "path" ? composerTrigger.query : "";
  const pullRequestTriggerQuery =
    composerTrigger?.kind === "pull-request" ? composerTrigger.query : "";
  const pullRequestTextQuery =
    composerTriggerKind === "pull-request" &&
    pullRequestTriggerQuery.length > 0 &&
    !/^\d+$/u.test(pullRequestTriggerQuery)
      ? pullRequestTriggerQuery
      : null;
  const debouncedPullRequestTextQuery = useDebouncedValue(pullRequestTextQuery, 180);
  const settledPullRequestTextQuery =
    pullRequestTextQuery === debouncedPullRequestTextQuery ? pullRequestTextQuery : null;
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useVisibleThreadShells(isPathTrigger);
  const projects = useProjects();
  // Bare `@` lists what this thread changed, so its checkpoints are read only then.
  const isBarePathTrigger = isPathTrigger && pathTriggerQuery.length === 0;
  const checkpointSummaries = useThreadCheckpointSummaries(
    isBarePathTrigger && activeThreadId !== null
      ? { environmentId, threadId: activeThreadId }
      : null,
  );
  const { favorites } = useEnvironmentModelPreferences(environmentId);
  // Mounts older settled threads matching the mention, which shells may leave out.
  useThreadSearch(isPathTrigger ? [environmentId] : [], pathTriggerQuery, { titlesOnly: true });
  // The user's machines feed `@` machine matches; the catalog summary is cheap and stable.
  const environmentIdentities = useEnvironmentIdentities();
  const environmentMachines = useEnvironmentMachines();
  const offersMachines = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const mentionableEnvironments = environmentIdentities.map((identity) => ({
    ...identity,
    machine: environmentMachines.get(identity.environmentId) ?? ("server" as const),
  }));
  const workspaceEntries = useComposerPathSearch({
    environmentId,
    cwd: isPathTrigger ? gitCwd : null,
    query: isPathTrigger ? pathTriggerQuery : null,
  });
  // A new search has no rows until it answers; the last answer stays up so the list does not jump.
  const [answered, setAnswered] = useState<Pick<
    typeof workspaceEntries,
    "entries" | "searchedTarget"
  > | null>(null);
  const answer =
    !isPathTrigger || pathTriggerQuery.length === 0
      ? null
      : workspaceEntries.isPending && workspaceEntries.entries.length === 0
        ? answered
        : workspaceEntries;
  if (answer === null) {
    if (answered !== null) setAnswered(null);
  } else if (answer !== answered && answer.entries !== answered?.entries) {
    setAnswered({ entries: answer.entries, searchedTarget: answer.searchedTarget });
  }

  const pullRequestListTargets =
    composerTriggerKind !== "pull-request" ||
    pullRequestProjectId === null ||
    (pullRequestTextQuery !== null && settledPullRequestTextQuery === null)
      ? EMPTY_PULL_REQUEST_LIST_TARGETS
      : [
          {
            environmentId,
            input: {
              state: "all" as const,
              projectId: pullRequestProjectId,
              limit: COMPOSER_PULL_REQUEST_LIST_LIMIT,
              ...(settledPullRequestTextQuery === null
                ? {}
                : { query: settledPullRequestTextQuery }),
            },
          },
        ];
  const pullRequestLookup = usePullRequestList(pullRequestListTargets);
  const pullRequestTriggerNumber = (() => {
    if (composerTrigger?.kind !== "pull-request" || composerTrigger.query.length === 0) {
      return null;
    }
    const number = Number(composerTrigger.query);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  })();
  const debouncedPullRequestNumber = useDebouncedValue(pullRequestTriggerNumber, 180);
  const settledPullRequestNumber =
    pullRequestTriggerNumber === debouncedPullRequestNumber ? pullRequestTriggerNumber : null;
  const recentHasExactPullRequest =
    settledPullRequestNumber !== null &&
    pullRequestLookup.data?.entries.some(
      (entry) =>
        entry.projectId === pullRequestProjectId &&
        entry.repository.trim().toLowerCase() === pullRequestRepository?.trim().toLowerCase() &&
        entry.number === settledPullRequestNumber,
    ) === true;
  const exactPullRequestLookup = useEnvironmentQuery(
    settledPullRequestNumber === null ||
      pullRequestProjectId === null ||
      pullRequestRepository === null ||
      recentHasExactPullRequest
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: {
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            number: settledPullRequestNumber,
          },
        }),
  );

  const linkedPullRequests =
    pullRequestProjectId === null
      ? []
      : composerPullRequestsFromLinks(threadPullRequests ?? [], pullRequestProjectId);

  const items = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "path") {
      const query = composerTrigger.query;
      const match = query.length > 0 ? { match: query } : {};
      const projectName = (ref: ScopedThreadRef) => {
        const shell = environmentThreadShells.find(
          (candidate) =>
            candidate.environmentId === ref.environmentId && candidate.id === ref.threadId,
        );
        const project = projects.find(
          (candidate) =>
            candidate.environmentId === ref.environmentId && candidate.id === shell?.projectId,
        );
        const machine =
          ref.environmentId === environmentId
            ? undefined
            : linkedEnvironments.get(ref.environmentId);
        return [project?.title, machine === undefined ? undefined : t("on {machine}", { machine })]
          .filter(Boolean)
          .join(" ");
      };
      const fileItem = (
        path: string,
        pathKind: "file" | "directory",
        searchTarget: ComposerPathSearchTarget,
        group: string,
      ): ComposerCommandItem => ({
        id: `path:${pathKind}:${path}`,
        type: "path",
        path,
        pathKind,
        searchTarget,
        label: basenameOfPath(path),
        description: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
        group,
        ...match,
      });
      const threadItem = (
        item: ReturnType<typeof matchComposerThreadItems>[number],
        group: string,
      ): ComposerCommandItem => ({
        ...item,
        description: projectName(item.thread),
        group,
        ...match,
      });
      const modelItems = (
        query.length === 0
          ? recentMentionModels({ ...modelMentions, favorites })
          : matchComposerModelItems({ ...modelMentions, query })
      ).map((item, _, all) => ({
        ...item,
        // The icon already names the provider, unless two rows would read the same.
        description: all.some((other) => other !== item && other.label === item.label)
          ? item.description
          : "",
        group: t("Models"),
        ...match,
      }));
      if (query.length === 0) {
        const changedTarget = { environmentId, cwd: gitCwd, query: "" };
        return [
          ...threadChangedPaths(checkpointSummaries).map((path) =>
            fileItem(path, "file", changedTarget, t("Changed in this thread")),
          ),
          ...recentMentionThreads({
            shells: environmentThreadShells,
            environmentId,
            linkedEnvironments,
            excludeThreadId: activeThreadId,
          }).map((item) => threadItem(item, t("Recent threads"))),
          ...modelItems,
        ];
      }
      return [
        ...(answer?.entries ?? []).map((entry) =>
          fileItem(entry.path, entry.kind, answer!.searchedTarget, t("Files")),
        ),
        ...matchComposerThreadItems({
          shells: environmentThreadShells,
          environmentId,
          linkedEnvironments,
          excludeThreadId: activeThreadId,
          query,
          now,
        }).map((item) => threadItem(item, t("Threads"))),
        // An answer to an agent's question carries thread links, not machines.
        ...(questionAttachmentTarget === null && offersMachines
          ? matchComposerEnvironmentItems({
              environments: mentionableEnvironments,
              environmentId,
              query,
            }).map((item) => ({ ...item, description: "", group: t("Machines"), ...match }))
          : []),
        ...modelItems,
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const builtInCommands = builtInSlashCommandItems({
        planModeUiEnabled,
        sideChatAvailable,
        sideChatDisabledReason,
        claudeInChrome: selectedProvider === "claudeAgent",
        resumeAvailable: activeProjectId !== null,
        freshSessionAvailable,
      }).map((item) => ({ ...item, description: t(item.description) }));
      const terminalCommandItems = terminalCommandSlashItems(terminalCommandEntries).map(
        (item) => ({
          ...item,
          description: t(item.description),
        }),
      );
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        showSkillsInSlashMenu,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        selectedProviderSlashCommands,
        slashMenuSkills,
      ).map((command) => ({
        id: `provider-slash-command:${selectedProvider}:${command.name}`,
        type: "provider-slash-command" as const,
        provider: selectedProvider,
        command,
        label: `/${command.name}`,
        description: command.description ?? command.input?.hint ?? t("Run provider command"),
      }));
      const query = composerTrigger.query.trim().toLowerCase();
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? t("{scope} skill", { scope: skill.scope }) : ""),
      }));
      // Houston's `/clear` replaces the provider's, which would clear a session Houston still treats as live.
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          (item.command.name !== "compact" || compactSlashCommandAvailable) &&
          (item.command.name !== "clear" || !freshSessionAvailable),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [
          ...builtInCommands,
          ...terminalCommandItems,
          ...visibleProviderSlashCommandItems,
          ...skillItems,
        ],
        composerTrigger.rangeStart === 0,
      );
      const found = searchSlashCommandItems(slashCommandItems, query);
      return query ? found.map((item) => ({ ...item, match: query })) : found;
    }
    if (composerTrigger.kind === "skill") {
      const skills = searchProviderSkills(selectedProviderSkills, composerTrigger.query);
      const names = skills.map(formatProviderSkillDisplayName);
      return skills.map((skill, index) => {
        const label = names[index]!;
        const shared = names.indexOf(label) !== names.lastIndexOf(label);
        return {
          id: `skill:${selectedProvider}:${skill.name}${shared ? `:${skill.path}` : ""}`,
          type: "skill" as const,
          provider: selectedProvider,
          skill,
          label,
          description:
            skill.shortDescription ??
            skill.description ??
            (skill.scope ? t("{scope} skill", { scope: skill.scope }) : t("Run provider skill")),
          // Two skills of one name need their source to be told apart.
          ...(shared ? { end: t(SKILL_SOURCE_LABEL[resolveProviderSkillSourceKind(skill)]) } : {}),
          ...(composerTrigger.query ? { match: composerTrigger.query } : {}),
        };
      });
    }
    if (composerTrigger.kind === "skill-expand") {
      return skillExpandMenuItems({
        skills: selectedProviderSkills,
        provider: selectedProvider,
        query: composerTrigger.query,
        t,
      });
    }
    if (
      composerTrigger.kind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null
    ) {
      const exactPullRequest =
        exactPullRequestLookup.data?.number === pullRequestTriggerNumber
          ? [exactPullRequestLookup.data]
          : [];
      const matches = /^\d*$/u.test(composerTrigger.query)
        ? filterComposerPullRequestMatches({
            entries: [...exactPullRequest, ...(pullRequestLookup.data?.entries ?? [])],
            linked: linkedPullRequests,
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          })
        : withLinkedComposerPullRequestsFirst({
            matches: rankPullRequestMatches(
              (pullRequestLookup.data?.entries ?? []).filter((entry) => {
                if (
                  entry.projectId !== pullRequestProjectId ||
                  entry.repository.trim().toLowerCase() !==
                    pullRequestRepository.trim().toLowerCase()
                ) {
                  return false;
                }
                const provider = pullRequestLookup.data?.providers.find(
                  (candidate) => candidate.host === entry.host,
                );
                return (
                  provider?.searchesOnHost === true ||
                  matchesPullRequestQuery(entry, composerTrigger.query)
                );
              }),
              composerTrigger.query,
            ),
            linked: linkedPullRequests,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          });
      return matches.map((pullRequest) => ({
        id: `pull-request:${pullRequest.projectId}:${pullRequest.repository}:${pullRequest.number}`,
        type: "pull-request",
        pullRequest: {
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.url,
          headBranch: pullRequest.headBranch,
          baseBranch: pullRequest.baseBranch,
          state: pullRequest.state,
          isDraft: pullRequest.isDraft,
        },
        label: `#${pullRequest.number}`,
        description:
          pullRequest.repository.trim().toLowerCase() === pullRequestRepository.trim().toLowerCase()
            ? pullRequest.title
            : `${pullRequest.repository} · ${pullRequest.title}`,
        ...(linkedPullRequests.some(
          (linked) =>
            linked.number === pullRequest.number &&
            linked.repository.trim().toLowerCase() === pullRequest.repository.trim().toLowerCase(),
        )
          ? { end: t("this thread") }
          : {}),
      }));
    }
    return [];
  })();
  const isLoading =
    (composerTriggerKind === "path" && pathTriggerQuery.length > 0 && workspaceEntries.isPending) ||
    ((composerTriggerKind === "skill" ||
      composerTriggerKind === "skill-expand" ||
      composerTriggerKind === "slash-command") &&
      workspaceSkillsScanning) ||
    (composerTriggerKind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null &&
      (pullRequestLookup.isPending ||
        pullRequestTextQuery !== debouncedPullRequestTextQuery ||
        pullRequestTriggerNumber !== debouncedPullRequestNumber ||
        exactPullRequestLookup.isPending));
  const emptyState = (() => {
    const query = composerTrigger?.query ?? "";
    if (composerTriggerKind === "skill") {
      return query
        ? t("No skill matches “{query}”.", { query })
        : t("No skills found. Try / to browse provider commands.");
    }
    if (composerTriggerKind === "skill-expand") {
      return t("No local skills found.");
    }
    if (composerTriggerKind === "pull-request") {
      if (pullRequestProjectId === null || pullRequestRepository === null) {
        return t("Pull requests are not available for this project.");
      }
      if (
        pullRequestLookup.error !== null ||
        pullRequestLookup.data?.errors.some((error) => error.projectId === pullRequestProjectId)
      ) {
        return t("Pull requests could not be read for this project.");
      }
      return query
        ? t("No pull request matches “{query}”.", { query })
        : t("No pull requests found in this repository.");
    }
    if (composerTriggerKind === "path") {
      return query
        ? t("No file, thread or model matches “{query}”.", { query })
        : t("No matching files or folders.");
    }
    return query ? t("No command matches “{query}”.", { query }) : t("No matching command.");
  })();

  return { items, isLoading, emptyState };
}
