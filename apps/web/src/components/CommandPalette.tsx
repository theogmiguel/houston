import { threadPullRequestLinkMode } from "@houston-app/client-runtime/thread-pull-request-compatibility";
import { visibleThreadPullRequests } from "@houston-app/shared/threadPullRequests";

import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@houston-app/client-runtime/environment";
import {
  canCreateProjectInEnvironment,
  getCloneDestinationBrowsePath,
  getCloneDestinationPath,
  getCloneDirectoryLeafName,
  getCloneDirectoryPath,
  getDefaultCloneUrl,
  getNewProjectPathPreview,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  getNewProjectRepository,
  githubIncompleteOwnerRepositoryMessage,
  normalizePastedCloneUrl,
  addProjectRemoteSourceProvider,
  type AddProjectRemoteSource,
} from "@houston-app/client-runtime/operations/projects";
import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { connectionStatusText } from "@houston-app/client-runtime/connection";
import { resolveThreadReferenceCopyTarget } from "@houston-app/client-runtime/thread-reference";
import {
  canPreloadBrowsePath,
  createBrowseNavigationCoordinator,
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
  getFilesystemBrowseTabCompletion,
  isFilesystemNameQuery,
} from "@houston-app/client-runtime/state/filesystem";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  type DesktopWslState,
  type EnvironmentId,
  type FilesystemBrowseResult,
  type HoustonProjectFolderMatch,
  type HoustonProjectFolderPlace,
  HOUSTON_PROJECT_FOLDER_SEARCH_LIMITS,
  type ProjectId,
  SourceControlProviderKind,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  resolveEnvironmentMachineKind,
} from "@houston-app/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BugIcon,
  AppWindowIcon,
  ChartNoAxesColumnIcon,
  CheckIcon,
  CpuIcon,
  ChevronRightIcon,
  CornerLeftUpIcon,
  FileSearchIcon,
  WaypointsIcon,
  FolderGit2Icon,
  FolderIcon,
  PauseIcon,
  EyeOffIcon,
  FolderPlusIcon,
  LayoutGridIcon,
  ListChecksIcon,
  MessageSquareDashedIcon,
  LinkIcon,
  MessageSquareIcon,
  PaletteIcon,
  PlusIcon,
  RotateCcwIcon,
  SettingsIcon,
  MonitorIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  TextSearchIcon,
  TrashIcon,
} from "lucide-react";
import { openThreadFind } from "./chat/threadFindStore";
import { AddEnvironmentDialog } from "./settings/AddEnvironmentDialog";
import { LinkedSearchStatus } from "./ui/command-result-meta";
import {
  useDeferredValue,
  useEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { useAtomValue } from "@effect/atom-react";

import { useDesktopLocalBootstraps } from "../connection/useDesktopLocalBootstraps";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useOpenPanelPullRequestUrl } from "../hooks/useOpenPanelPullRequestUrl";
import { copyThreadReference } from "../lib/copyThreadReference";
import { queueWorkspaceFocusFromPalette } from "../lib/workspaceFocus";
import {
  composerPromptLink,
  copyPromptLink,
  promptLinkRepositoryOf,
} from "./promptLinks/copyPromptLink";
import { composerRequiresModifier } from "../composer-logic";
import { useClientSettings } from "../hooks/useSettings";
import { useDebouncedValue } from "../state/queries";
import { useT } from "~/i18n/useT";
import { isRunningCustomFrontend } from "~/lib/customFrontend";
import { useStableCallback } from "../hooks/useStableCallback";
import { readLocalApi } from "../localApi";
import {
  desktopLocalBackendId,
  isDesktopLocalConnectionTarget,
  isWslBackendId,
} from "../connection/desktopLocal";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useAtomCommand } from "../state/use-atom-command";
import {
  mergeQueueEnvironment,
  useMergeQueueEntry,
  useMergeQueueSnapshot,
} from "../state/mergeQueue";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { useScratchProject } from "../hooks/useScratchProject";
import { useStartTriage } from "../hooks/useStartTriage";
import { pickTriageEnvironment } from "../lib/triageTarget";
import { useNewProject } from "../hooks/useNewProject";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { reportProjectFailure, useProjectPin } from "../hooks/useProjectGroupUpdate";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useAllTasksSnapshot } from "../state/tasks";
import {
  useAnyEnvironmentHiding,
  useEnvironmentThreadRefs,
  useHiddenThreadKeys,
  useProjects,
  useServerConfigs,
  useVisibleThreadShells,
  waitForProject,
} from "../state/entities";
import { visibleLinkedThreads } from "@houston-app/client-runtime/state/threads";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import {
  appendBrowsePathSegment,
  ensureBrowseDirectoryPath,
  findProjectByPath,
  getBrowseDirectoryPath,
  hasTrailingPathSeparator,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isScratchProject,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} from "@houston-app/client-runtime/state/projects";
import { resolvePastedPath } from "@houston-app/shared/path";
import {
  PULL_REQUESTS_PANEL_REF,
  selectSelectedRightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import {
  getLatestThreadForProject,
  sortThreads,
} from "@houston-app/client-runtime/state/thread-sort";
import {
  getLocalFileManagerName,
  isMacPlatform,
  isWindowsPlatform,
  newProjectId,
} from "../lib/utils";
import { buildThreadRouteParams } from "../threadRoutes";
import { useAvailableSettingsSearchItems } from "./settings/useAvailableSettingsSearchItems";
import {
  applyWslEnvironmentConfiguration,
  parseWslUncPath,
  resolveProjectPickerTarget,
  resolveWslProjectSelection,
} from "../wslPaths";
import {
  resolveCommandPaletteProject,
  ADDON_ICON_CLASS,
  browseInputEndPaddingClass,
  buildAddProjectFolderGroups,
  buildBrowseGroups,
  commandPaletteEmptyStateMessage,
  availablePaletteActions,
  buildRootGroups,
  buildLinkedThreadActionItems,
  buildCommandPaletteRows,
  enumerateCommandPaletteItems,
  findHighlightedCommandPaletteItem,
  type CommandPaletteActionItem,
  type CommandPaletteOpenIntent,
  type CommandPaletteProject,
  type CommandPaletteReturnContext,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  filterCommandPaletteGroups,
  buildNestedSearchItems,
  filterPinnedBrowseEntries,
  getCommandPaletteInputPlaceholder,
  getCommandPaletteMode,
  ITEM_ICON_CLASS,
  RECENT_THREAD_LIMIT,
  createCommandPaletteSearchState,
  type CommandPaletteGroup,
  resolveAddProjectEntry,
  type AddProjectCloneFlow,
  type AddProjectEnvironmentOption,
  errorMessage,
  getEnvironmentBrowsePlatform,
  remoteProjectInputPlaceholder,
  reduceCommandPaletteSearchState,
  type SearchOverlayMode,
} from "./CommandPalette.logic";
import { resolveEnvironmentOptionLabel } from "./BranchToolbar.logic";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { clearEarlyCommandPaletteQuery, readEarlyCommandPaletteQuery } from "./CommandPaletteShell";
import {
  selectCommandPaletteClientSettings,
  useEnvironmentLookups,
  useProjectLookups,
  useSortedProjectGroups,
} from "./CommandPaletteLookups";
import {
  buildNewThreadInProjectItems,
  buildProjectSearchItems,
} from "./CommandPaletteProjectItems";
import {
  CommandPaletteSubmitButton,
  NewProjectPublishHostPicker,
  NewProjectSummary,
  RemoteRepositorySummary,
} from "./CommandPaletteAddProject";
import { remoteProjectSourceIcon, sourceControlHostIcon } from "../sourceControlPresentation";
import { openAddProjectDialog } from "./AddProjectDialog";
import { useCommandPaletteThreadItems } from "./CommandPaletteThreadItems";
import { useCommandPaletteThemeItems } from "./CommandPaletteThemeItems";
import {
  CommandPaletteFixedRows,
  CommandPaletteVirtualizedResults,
  scrollCommandPaletteRowIntoView,
} from "./CommandPaletteResults";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { Checkbox } from "./ui/checkbox";
import { Swap } from "./ui/swap";
import { ProjectFilePicker } from "./files/ProjectFilePicker";
import { openLinkPullRequestDialog } from "./pullRequest/LinkPullRequestDialog";
import { ProjectContentSearchDialog } from "./search/ProjectContentSearchDialog";
import { settingsForThisPlatform, settingsSearchItemLocation } from "./settings/settingsSearch";
import { primaryServerKeybindingsAtom } from "../state/server";
import {
  resolveShortcutCommand,
  shortcutContextForCommand,
  threadJumpIndexFromCommand,
} from "../keybindings";
import { CommandFooterAction, CommandScopeBar, CommandStatus } from "./ui/command";
import { Kbd } from "./ui/kbd";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { suggestAppAccessForRemote } from "./sourceControlAppAccessToast";
import { openUseInAnotherApp } from "./mcp/useInAnotherAppRequest";
import { pickableProjectGroups } from "@houston-app/client-runtime/state/project-grouping";
import { buildSidebarProjectPickerEntries } from "../sidebarProjectGrouping";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "~/components/pullRequest/pullRequestListPreferences";
import { readIssueListPreferences } from "~/components/issue/issueListPreferences";
import { IssueGlyph } from "~/components/issue/issuePresentation";
import { useActiveThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { buildLayoutPaletteItems } from "../layout/layoutPaletteItems";
import { useThreadActions } from "../hooks/useThreadActions";
import { runInNewLayoutTab, useLayoutStore } from "../layout/layoutStore";
import {
  hideLayoutWorkspaceAction,
  pinLayoutWorkspaceAction,
} from "../layout/layoutWorkspaceActions";
import { startNewWorkspaceAction } from "../layout/newWorkspaceNaming";
import type { DraftId } from "../composerDraftStore";
import { openDraftInWorkspace } from "../threads/openDraftInWorkspace";
import { threadRecentUse } from "@houston-app/shared/paletteSearch";

const EMPTY_BROWSE_ENTRIES: FilesystemBrowseResult["entries"] = [];
const NEW_THREAD_IN_GROUP = "projects";

/** The submenu an open intent starts in; its groups resolve while rendering. */
function openIntentView(intent: CommandPaletteOpenIntent | null): CommandPaletteView | null {
  switch (intent?.kind) {
    case "add-project":
      return {
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: [],
      };
    case "new-thread-in":
      return {
        addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: NEW_THREAD_IN_GROUP, label: "Projects", items: [] }],
      };
    case "change-theme":
      return {
        addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: "themes", label: "Change theme", items: [] }],
      };
    case "search":
    case undefined:
      return null;
  }
}

const NEW_THREAD_NO_PROJECT_VALUE = "new-thread-in:no-project";
const NEW_THREAD_ADD_PROJECT_VALUE = "new-thread-in:add-project";
const NEW_THREAD_FIXED_GROUP = "new-thread-in:fixed";

/** The palette's content for its mode; CommandPaletteShell loads it on demand. */
export function CommandPaletteBody(props: {
  readonly mode: SearchOverlayMode;
  readonly session: number;
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly openChildSearch: (
    mode: "files" | "content",
    context: CommandPaletteReturnContext,
  ) => void;
  readonly initialContext: CommandPaletteReturnContext | undefined;
}) {
  return props.mode === "files" ? (
    <ProjectFilePicker setOpen={props.setOpen} />
  ) : props.mode === "content" ? (
    <ProjectContentSearchDialog onOpenChange={props.setOpen} />
  ) : (
    <OpenCommandPaletteDialog
      key={props.session}
      openIntent={props.openIntent}
      setOpen={props.setOpen}
      openChildSearch={props.openChildSearch}
      initialContext={props.initialContext}
    />
  );
}

const NON_ALPHANUMERIC_RUN = /[^a-z0-9]+/u;

function OpenCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly openChildSearch: (
    mode: "files" | "content",
    context: CommandPaletteReturnContext,
  ) => void;
  readonly initialContext: CommandPaletteReturnContext | undefined;
}) {
  const t = useT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { openChildSearch, setOpen } = props;
  // Keyed by palette session: the intent and restored search only seed this
  // mount, and closing must not change what the closing palette shows.
  const cloneIntentHandled = useRef(false);
  const [earlyQuery] = useState(readEarlyCommandPaletteQuery);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- the early text seeded this mount; a later palette must start from its own intent.
  useEffect(() => clearEarlyCommandPaletteQuery(), []);
  const [initialSearch] = useState(
    () =>
      props.initialContext ?? {
        query: earlyQuery ?? (props.openIntent?.kind === "search" ? props.openIntent.query : ""),
        linkedThreadSearch: props.openIntent?.kind === "search" ? props.openIntent : null,
      },
  );
  const linkedThreadSearch = initialSearch.linkedThreadSearch;
  // Rows were captured when the palette opened; drop any hidden since then.
  const hiddenKeys = useHiddenThreadKeys();
  const linkedEnvironmentId = linkedThreadSearch?.linkedThreads?.environmentId ?? null;
  const hidingAnywhere = useAnyEnvironmentHiding();
  const linkedThreadRefs = useEnvironmentThreadRefs(linkedEnvironmentId);
  const [searchState, dispatchSearch] = useReducer(reduceCommandPaletteSearchState, null, () => {
    const view = props.initialContext ? null : openIntentView(props.openIntent);
    return view
      ? { query: earlyQuery ?? "", views: [{ view, parentQuery: "" }] }
      : createCommandPaletteSearchState(initialSearch.query);
  });
  const { query, views: viewStack } = searchState;
  const setQuery = (query: string) => dispatchSearch({ type: "query", query });
  const deferredQuery = useDeferredValue(query);
  const isActionsOnly = deferredQuery.startsWith(">");
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);
  const resultListRef = useRef<LegendListRef | null>(null);
  // A pushed view drops the typed highlight until the user moves it again.
  const highlightClearedRef = useRef(viewStack.length > 0);
  function clearTypedHighlight(): void {
    highlightClearedRef.current = true;
    setHighlightedItemValue(null);
  }
  const clientSettings = useClientSettings(selectCommandPaletteClientSettings);
  // The composer's send keys differ by this preference, so its settings rows name the active ones.
  const settingsComposerRequiresModifier = useClientSettings((settings) =>
    composerRequiresModifier(settings.sendShortcut, ""),
  );
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const { scratchEnvironmentId, scratchWorkspaceRootFor, startScratchThread } = useScratchProject();
  const startTriage = useStartTriage();
  const lookupRepository = useAtomQueryRunner(sourceControlEnvironment.repository, {
    reportFailure: false,
  });
  const loadBrowsePath = useAtomQueryRunner(filesystemEnvironment.browse, {
    reportFailure: false,
    reportDefect: false,
  });
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const stopThreadSession = useAtomCommand(threadEnvironment.stopSession, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const [linkedAddEnvironmentHost, setLinkedAddEnvironmentHost] = useState<string | null>(null);
  const [linkedAddEnvironmentError, setLinkedAddEnvironmentError] = useState<string | null>(null);
  const desktopLocalBootstraps = useDesktopLocalBootstraps();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const paletteRouteTarget = useActiveThreadRouteTarget();
  const focusedWorkspace = useLayoutStore((store) =>
    store.layout.workspaces.find((workspace) => workspace.id === store.layout.focusedWorkspaceId),
  );
  const visibleWorkspaceCount = useLayoutStore(
    (store) => store.layout.workspaces.filter((workspace) => workspace.hidden !== true).length,
  );
  // Opens a draft in the layout for a project that was just added.
  const openDraftForProject = async (environmentId: EnvironmentId, projectId: string) => {
    await handleNewThread(scopeProjectRef(environmentId, projectId as ProjectId));
  };
  const { confirmAndDeleteThread } = useThreadActions();
  const projects = useProjects();
  const hasRealProject = projects.some(
    (project) => project.isScratch !== true && project.archivedAt == null,
  );
  const taskBacklog = useAllTasksSnapshot();
  const referenceThreadRef =
    pathname === "/pull-requests"
      ? environments.some((environment) => environment.serverConfig !== null)
        ? PULL_REQUESTS_PANEL_REF
        : null
      : activeThread
        ? scopeThreadRef(activeThread.environmentId, activeThread.id)
        : null;
  const openPanelPullRequestUrl = useOpenPanelPullRequestUrl(referenceThreadRef);
  const selectedPanelSurface = useRightPanelStore((state) =>
    referenceThreadRef === null
      ? null
      : selectSelectedRightPanelSurface(state.byThreadKey, referenceThreadRef),
  );
  const queuePullRequest =
    selectedPanelSurface?.kind === "pull-request" ? selectedPanelSurface : null;
  // Without an open pull request the queue commands still act on the first project that has a repository.
  const contextualQueueProject =
    queuePullRequest ?? projects.find((project) => project.repositoryIdentity != null) ?? null;
  const queueEnvironmentId = (contextualQueueProject?.environmentId ??
    null) as EnvironmentId | null;
  const queueProjectId = (contextualQueueProject?.id ?? null) as ProjectId | null;
  const { entry: paletteQueueEntry } = useMergeQueueEntry(
    queueEnvironmentId,
    queueProjectId,
    queuePullRequest?.number ?? null,
  );
  const { snapshot: paletteQueueSnapshot } = useMergeQueueSnapshot(
    queueEnvironmentId,
    queueProjectId,
  );
  const hasMergeQueue = contextualQueueProject !== null && paletteQueueSnapshot !== null;
  const enqueueMergeQueue = useAtomCommand(mergeQueueEnvironment.enqueue, {
    reportFailure: false,
  });
  const pauseMergeQueue = useAtomCommand(mergeQueueEnvironment.pause, { reportFailure: false });
  const addPalettePullRequestToQueue = async () => {
    if (queuePullRequest === null || queueEnvironmentId === null) return;
    const result = await enqueueMergeQueue({
      environmentId: queueEnvironmentId,
      input: {
        projectId: queuePullRequest.projectId as ProjectId,
        pullRequest: queuePullRequest.number,
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: t("Could not add #{number} to the merge queue", {
          number: queuePullRequest.number,
        }),
        description: error instanceof Error ? error.message : t("The merge queue refused it."),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Added #{number} to the merge queue", { number: queuePullRequest.number }),
    });
  };
  const togglePaletteMergeQueuePause = async () => {
    if (queueEnvironmentId === null) return;
    const global = paletteQueueSnapshot?.globalPaused === true;
    const paused = paletteQueueSnapshot?.settings.paused === true;
    const result = await pauseMergeQueue({
      environmentId: queueEnvironmentId,
      input: global
        ? { paused: false }
        : queueProjectId === null
          ? { paused: !paused }
          : { projectId: queueProjectId, paused: !paused },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: t("Could not change the merge queue pause"),
        description: error instanceof Error ? error.message : t("Try again."),
      });
      return;
    }
    const message = (result.value as { readonly message?: string } | null)?.message;
    toastManager.add({ type: "success", title: message ?? t("Merge queue updated") });
  };
  const activeThreadServerConfig = useServerConfigs().get(
    activeThread?.environmentId ?? ("" as EnvironmentId),
  );
  const activeThreadReferenceCopyTarget =
    referenceThreadRef === null || (pathname === "/pull-requests" && !openPanelPullRequestUrl)
      ? null
      : resolveThreadReferenceCopyTarget({
          threadRef: referenceThreadRef,
          title: activeThread?.title ?? "",
          openPanelPullRequestUrl,
          pullRequests: activeThread?.pullRequests,
          linkedPullRequestUrl:
            activeThread?.linkedPullRequest?.url ?? activeThread?.branchPullRequest?.url ?? null,
        });
  const copyActiveThreadReference = async () => {
    if (activeThreadReferenceCopyTarget === null) return;
    await copyThreadReference(activeThreadReferenceCopyTarget);
  };
  const threads = useVisibleThreadShells();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const { changeThemeItem, changeAppearanceItem, themeEditorItem, themeOnScreenItem } =
    useCommandPaletteThemeItems();
  const currentView = viewStack.at(-1)?.view ?? null;
  const threadSearchQuery = currentView === null && !isActionsOnly ? deferredQuery : "";
  const [browseGeneration, setBrowseGeneration] = useState(0);
  const [browseNavigation] = useState(createBrowseNavigationCoordinator);
  const [addProjectEnvironmentId, setAddProjectEnvironmentId] = useState<EnvironmentId | null>(
    null,
  );
  const [isPickingProjectFolder, setIsPickingProjectFolder] = useState(false);
  const [addProjectCloneFlow, setAddProjectCloneFlow] = useState<AddProjectCloneFlow | null>(null);
  const [newProjectFlow, setNewProjectFlow] = useState<{
    readonly environmentId: EnvironmentId;
    readonly sourcesEnvironmentId: EnvironmentId | null;
  } | null>(null);
  const [newProjectPublishes, setNewProjectPublishes] = useState(false);
  const [newProjectPublishKind, setNewProjectPublishKind] =
    useState<SourceControlProviderKind | null>(null);
  const [isCreatingNewProject, setIsCreatingNewProject] = useState(false);
  // State lags a render behind, so a repeated Enter could start a second create.
  const newProjectSubmittingRef = useRef(false);
  const createNewProject = useNewProject();
  const cloneLookupGeneration = useRef(0);
  const [isRemoteProjectLookingUp, setIsRemoteProjectLookingUp] = useState(false);
  const [isRemoteProjectCloning, setIsRemoteProjectCloning] = useState(false);
  const { environmentLabelById, projectEnvironmentLocationById, isWslEnvironment } =
    useEnvironmentLookups();
  const projectGroups = useSortedProjectGroups(environmentLabelById, isWslEnvironment);
  const contextualProjectRef = resolveThreadActionProjectRef({
    activeDraftThread,
    activeThread: activeThread ?? undefined,
    defaultProjectRef,
    handleNewThread,
  });
  const projectPickerEntries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(projectGroups),
    preferredProjectRef: contextualProjectRef,
  });
  const pickerProjects = projectPickerEntries.map(({ group, targetProject }) => ({
    ...targetProject,
    displayName: group.displayName,
  }));
  const projectGroupByTargetKey = new Map(
    projectPickerEntries.map(({ group, targetProject }) => [
      `${targetProject.environmentId}:${targetProject.id}`,
      group,
    ]),
  );
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  // A row's target record can change when another machine's copy loads, so the kept
  // order follows the project group instead.
  const rowOrderKey = (prefix: string) => (item: CommandPaletteActionItem) =>
    projectGroupByTargetKey.get(item.value.slice(prefix.length + 1))?.projectKey ?? item.value;
  const projectPin = (project: CommandPaletteProject) => {
    const group = projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
    return group && canPinProjectGroup(group)
      ? {
          name: group.displayName,
          pinned: group.pinned,
          toggle: () => toggleProjectGroupPin(group),
        }
      : null;
  };

  const addProjectEnvironmentOptions = (() => {
    const options = environments
      .filter((environment) => canCreateProjectInEnvironment(environment.connection.phase))
      .map((environment): AddProjectEnvironmentOption => {
        const isPrimary = environment.entry.target._tag === "PrimaryConnectionTarget";
        return {
          environmentId: environment.environmentId,
          label: resolveEnvironmentOptionLabel({
            isPrimary,
            environmentId: environment.environmentId,
            runtimeLabel: environment.label,
          }),
          isPrimary,
          machine: resolveEnvironmentMachineKind(environment.serverConfig),
          isConnected: canCreateProjectInEnvironment(environment.connection.phase),
          status: connectionStatusText(environment.connection),
        };
      });

    options.sort((left, right) => {
      if (left.isPrimary !== right.isPrimary) {
        return left.isPrimary ? -1 : 1;
      }
      return left.label.localeCompare(right.label);
    });

    return options;
  })();
  const defaultAddProjectEnvironmentId =
    addProjectEnvironmentOptions.find((option) => option.isConnected)?.environmentId ?? null;
  const wslAddProjectEnvironmentOption =
    addProjectEnvironmentOptions.find((option) => {
      if (!option.isConnected) {
        return false;
      }
      const environment = environments.find(
        (candidate) => candidate.environmentId === option.environmentId,
      );
      return environment ? isWslBackendId(desktopLocalBackendId(environment.entry.target)) : false;
    }) ?? null;
  const browseEnvironmentId = addProjectEnvironmentId ?? defaultAddProjectEnvironmentId;
  const canCreateProject = useEnvironmentScope(browseEnvironmentId, AuthOrchestrationOperateScope);
  const browseEnvironment =
    environments.find((environment) => environment.environmentId === browseEnvironmentId) ?? null;
  const browseEnvironmentIsDesktopLocal =
    browseEnvironment !== null && isDesktopLocalConnectionTarget(browseEnvironment.entry.target);
  // pickFolder routes desktop-local environments by pool id, not catalog environmentId.
  const browseDesktopInstanceId = (() => {
    if (!browseEnvironmentIsDesktopLocal || browseEnvironment === null) {
      return null;
    }
    const displayUrl = browseEnvironment.displayUrl;
    if (displayUrl === null) {
      return null;
    }
    return (
      desktopLocalBootstraps.find((bootstrap) => bootstrap.httpBaseUrl === displayUrl)?.id ?? null
    );
  })();
  const sourceControlDiscovery = useEnvironmentQuery(
    browseEnvironmentId === null
      ? null
      : sourceControlEnvironment.discovery({
          environmentId: browseEnvironmentId,
          input: {},
        }),
  );
  const hasConnectedSourceControl = (
    sourceControlDiscovery.data?.sourceControlProviders ?? []
  ).some((provider) => provider.status === "available" && provider.auth.status === "authenticated");
  const browseEnvironmentPlatform = getEnvironmentBrowsePlatform(
    browseEnvironment?.serverConfig?.environment.platform.os,
  );
  const isRemoteProjectCloneFlow = addProjectCloneFlow !== null;
  const isRemoteProjectRepositoryStep = addProjectCloneFlow?.step === "repository";
  const pinnedCloneDirectoryName =
    addProjectCloneFlow?.step === "confirm"
      ? getCloneDirectoryLeafName(
          addProjectCloneFlow.remoteUrl,
          environments.find(
            (candidate) => candidate.environmentId === addProjectCloneFlow.environmentId,
          )?.serverConfig?.settings.hostFolderCloneLayout === true,
          addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.remoteUrl,
        )
      : "";
  const canBrowsePaths =
    browseEnvironmentId !== null && !isRemoteProjectRepositoryStep && newProjectFlow === null;
  const browsePath = getFilesystemBrowsePath(query, browseEnvironmentPlatform, canBrowsePaths);
  const isBrowsing = browsePath.isBrowsing;
  const browseDirectoryPath = browsePath.directoryPath;
  const paletteMode = getCommandPaletteMode({ currentView, isBrowsing });
  const getAddProjectInitialQueryForEnvironment = (environmentId: EnvironmentId | null): string => {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    const environmentSettings = environment?.serverConfig?.settings ?? null;
    const baseDirectory = environmentSettings?.addProjectBaseDirectory?.trim() ?? "";
    if (baseDirectory.length === 0) {
      return "~/";
    }
    return ensureBrowseDirectoryPath(baseDirectory);
  };

  const { projectByKey } = useProjectLookups();

  const activeThreadKey = activeThread
    ? scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id))
    : null;
  const supportsThreadFind =
    environments.find((environment) => environment.environmentId === activeThread?.environmentId)
      ?.serverConfig?.threadFind === true;
  const currentProjectEnvironmentId =
    activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null;
  const currentProjectId = activeThread?.projectId ?? activeDraftThread?.projectId ?? null;
  const scratchTargetEnvironmentId = scratchEnvironmentId(currentProjectEnvironmentId);
  const supportsTriage = (environmentId: EnvironmentId | null) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.environment.capabilities.triage === true;
  const triageEnvironmentId = pickTriageEnvironment({
    onScreen: currentProjectEnvironmentId,
    primary: primaryEnvironmentId,
    connected: environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
    supportsTriage,
  });
  const canTriage =
    useAtomValue(serverEnvironment.prepareTriage.permissionAtom(triageEnvironmentId)) &&
    supportsTriage(triageEnvironmentId);
  const triageProviderReady =
    triageEnvironmentId !== null &&
    (providersByEnvironment
      .get(triageEnvironmentId)
      ?.some(
        (provider) =>
          provider.enabled !== false &&
          (provider.readiness === undefined || provider.readiness.state === "ready"),
      ) ??
      false);
  const currentProject = resolveCommandPaletteProject(
    projectByKey,
    currentProjectEnvironmentId,
    currentProjectId,
  );
  const currentProjectCwd = currentProject?.workspaceRoot ?? null;
  const currentProjectCwdForBrowse =
    browseEnvironmentId && currentProjectEnvironmentId === browseEnvironmentId
      ? currentProjectCwd
      : null;
  const relativePathNeedsActiveProject =
    isExplicitRelativeProjectPath(query.trim()) && currentProjectCwdForBrowse === null;
  const browseAccess = useFilesystemReadAccess(browseEnvironmentId);
  const hasBrowseTarget =
    isBrowsing &&
    browsePath.directoryPath.length > 0 &&
    browseEnvironmentId !== null &&
    !relativePathNeedsActiveProject;
  const browseQuery = useEnvironmentQuery(
    browseAccess.canReadFiles && hasBrowseTarget
      ? filesystemEnvironment.browse({
          environmentId: browseEnvironmentId,
          input: {
            partialPath: browsePath.directoryPath,
            ...(currentProjectCwdForBrowse ? { cwd: currentProjectCwdForBrowse } : {}),
          },
        })
      : null,
  );
  const browseResult = browseQuery.data;
  const isBrowsePending = hasBrowseTarget && (browseAccess.isPending || browseQuery.isPending);
  const browseAccessError =
    hasBrowseTarget && !browseAccess.isPending && !browseAccess.canReadFiles
      ? (browseAccess.error ?? "This connection cannot browse host folders.")
      : null;
  const browseEntries = browseResult?.entries ?? EMPTY_BROWSE_ENTRIES;
  const { visibleEntries: visibleBrowseEntries, exactEntry: exactBrowseEntry } =
    pinnedCloneDirectoryName
      ? filterPinnedBrowseEntries({
          browseEntries,
          filterQuery: browsePath.filterQuery,
          pinnedDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        })
      : filterFilesystemBrowseEntries(browseEntries, browsePath.filterQuery);

  const isAddProjectBrowseView =
    canBrowsePaths &&
    addProjectEnvironmentId !== null &&
    currentView !== null &&
    currentView.groups.length === 0 &&
    addProjectCloneFlow === null &&
    newProjectFlow === null;
  const addProjectBaseDirectory =
    browseEnvironment?.serverConfig?.settings.addProjectBaseDirectory?.trim() ?? "";
  const addProjectProjectFolders =
    isAddProjectBrowseView && browseEnvironmentId !== null
      ? [
          ...new Set(
            projects
              .filter(
                (project) =>
                  project.environmentId === browseEnvironmentId &&
                  project.archivedAt == null &&
                  !isScratchProject(project, scratchWorkspaceRootFor(project.environmentId)),
              )
              .map((project) => project.workspaceRoot),
          ),
        ].slice(0, HOUSTON_PROJECT_FOLDER_SEARCH_LIMITS.roots)
      : [];
  const addProjectNameQuery = isAddProjectBrowseView ? query.trim() : "";
  const isAddProjectNameSearch =
    isAddProjectBrowseView && isFilesystemNameQuery(query, browseEnvironmentPlatform);
  const isAddProjectPlaces = isAddProjectBrowseView && addProjectNameQuery.length === 0;
  const isAddProjectFolderLookup = isAddProjectNameSearch || isAddProjectPlaces;
  const debouncedAddProjectNameQuery = useDebouncedValue(
    isAddProjectFolderLookup ? addProjectNameQuery : "",
    180,
  );
  const addProjectFolderSearchTarget =
    browseEnvironmentId !== null &&
    isAddProjectBrowseView &&
    isAddProjectFolderLookup &&
    browseAccess.canReadFiles
      ? filesystemEnvironment.searchFolders({
          environmentId: browseEnvironmentId,
          input: {
            query: debouncedAddProjectNameQuery,
            ...(addProjectBaseDirectory.length > 0
              ? { baseDirectory: addProjectBaseDirectory }
              : {}),
            projectFolders: addProjectProjectFolders,
          },
        })
      : null;
  const addProjectFolderSearchQuery = useEnvironmentQuery(addProjectFolderSearchTarget);
  const addProjectFolderSearch = addProjectFolderSearchQuery.data;
  const isAddProjectFolderSearchPending =
    isAddProjectNameSearch &&
    (debouncedAddProjectNameQuery !== addProjectNameQuery || addProjectFolderSearchQuery.isPending);
  const addProjectFolderSearchError = isAddProjectNameSearch
    ? addProjectFolderSearchQuery.error
    : null;

  const prefetchBrowsePath = async (
    partialPath: string,
    environmentId: EnvironmentId | null = browseEnvironmentId,
    cwd: string | null = currentProjectCwdForBrowse,
  ): Promise<void> => {
    if (!environmentId) {
      return;
    }
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    if (
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      !canPreloadBrowsePath(environment?.connection.phase)
    ) {
      return;
    }

    await loadBrowsePath({
      environmentId,
      input: {
        partialPath,
        ...(cwd ? { cwd } : {}),
      },
    });
  };

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- invalidates the browse navigation coordinator and in-flight clone lookups when the palette session unmounts
  useEffect(
    () => () => {
      browseNavigation.invalidate();
      // A replaced or closed session must not report its in-flight lookup.
      cloneLookupGeneration.current += 1;
      // The invalidation drops a flow the add-project intent started; a remount starts it again.
      cloneIntentHandled.current = false;
    },
    [browseNavigation],
  );

  const openProjectFromSearch = async (project: (typeof projects)[number]) => {
    const group = projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
    const groupedProjectKeys = group
      ? new Set(
          group.memberProjectRefs.map(
            (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
          ),
        )
      : null;
    const latestThread = groupedProjectKeys
      ? (sortThreads(
          threads.filter(
            (thread) =>
              thread.archivedAt === null &&
              groupedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`),
          ),
          clientSettings.sidebarThreadSortOrder,
        )[0] ?? null)
      : getLatestThreadForProject(
          threads.filter((thread) => thread.environmentId === project.environmentId),
          project.id,
          clientSettings.sidebarThreadSortOrder,
        );
    if (latestThread) {
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(latestThread.environmentId, latestThread.id)),
      });
      return;
    }

    await handleNewThread(scopeProjectRef(project.environmentId, project.id));
  };

  // Pinning from a row keeps rows in place while the palette is open.
  const projectSearchItems = useOrderWhileOpen(
    buildProjectSearchItems({
      projects: pickerProjects,
      projectGroupByTargetKey,
      locationByEnvironmentId: projectEnvironmentLocationById,
      runProject: openProjectFromSearch,
      pin: projectPin,
      isScratch: (project) =>
        isScratchProject(project, scratchWorkspaceRootFor(project.environmentId)),
    }),
    rowOrderKey("project"),
    true,
  );

  const newThreadIntent = props.openIntent?.kind === "new-thread-in" ? props.openIntent : null;
  const placeNewThread = async (
    start: () => Promise<{ readonly draftId: DraftId } | null>,
  ): Promise<void> => {
    if (newThreadIntent?.workspaceId !== undefined) {
      await openDraftInWorkspace(newThreadIntent.workspaceId, start);
    } else if (newThreadIntent?.newTab === true) {
      await runInNewLayoutTab(start);
    } else {
      await start();
    }
  };
  const newThreadAddProjectItem: CommandPaletteActionItem = {
    kind: "action",
    value: NEW_THREAD_ADD_PROJECT_VALUE,
    searchTerms: ["add project", "new project", "folder", "clone"],
    title: "Add project…",
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      setOpen(false);
      openAddProjectDialog();
    },
  };
  const openingOrderThreadItems = useOrderWhileOpen(
    (() => {
      const isScratch = (project: CommandPaletteProject) =>
        isScratchProject(project, scratchWorkspaceRootFor(project.environmentId));
      const projectItems = buildNewThreadInProjectItems({
        projects: pickerProjects.filter((project) => !isScratch(project)),
        projectGroupByTargetKey,
        locationByEnvironmentId: projectEnvironmentLocationById,
        pin: projectPin,
        runProject: (project) =>
          placeNewThread(() => {
            const group = projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
            const contextualRefBelongsToGroup =
              contextualProjectRef !== null &&
              group?.memberProjectRefs.some(
                (projectRef) =>
                  projectRef.environmentId === contextualProjectRef.environmentId &&
                  projectRef.projectId === contextualProjectRef.projectId,
              );
            return handleNewThread(
              contextualRefBelongsToGroup
                ? contextualProjectRef
                : scopeProjectRef(project.environmentId, project.id),
            );
          }),
      });
      return projectItems;
    })(),
    rowOrderKey("new-thread-in"),
    true,
  );
  // Jump shortcuts follow the rows as shown, so a pin cannot move a number to another row.
  const projectThreadItems = enumerateCommandPaletteItems(openingOrderThreadItems);
  // The actions under the project list: they stay in place while the projects scroll and filter.
  // Add project… leads so that a search with no match opens it on Enter.
  const newThreadFixedItems: CommandPaletteActionItem[] = [
    newThreadAddProjectItem,
    ...(scratchTargetEnvironmentId === null
      ? []
      : [
          {
            kind: "action" as const,
            value: NEW_THREAD_NO_PROJECT_VALUE,
            searchTerms: ["no project", "without project", "none"],
            title: "No project",
            icon: <MessageSquareDashedIcon className={ITEM_ICON_CLASS} />,
            shortcutCommand: "chat.newWithoutProject" as const,
            run: () => placeNewThread(() => startScratchThread(scratchTargetEnvironmentId)),
          },
        ]),
  ];

  const {
    threadItems: allThreadItems,
    threadMessageItems,
    linkedMachineItems,
    linkedSearch,
    now: searchNow,
    isSearchPending: isThreadSearchPending,
  } = useCommandPaletteThreadItems({
    activeThread: activeThread ?? null,
    threadSearchQuery,
    onRequestAddEnvironment: setLinkedAddEnvironmentHost,
  });
  // Recent means used recently: written in or opened, whichever is later. The
  // open thread would always lead that list, so it is left out.
  const activeThreadValue = activeThread
    ? `thread:${activeThread.environmentId}:${activeThread.id}`
    : null;
  const otherThreadItems = allThreadItems
    .filter((item) => item.value !== activeThreadValue)
    .toSorted(
      (left, right) =>
        (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
        (left.threadSearch ? threadRecentUse(left.threadSearch) : 0),
    );
  // Every thread that waits is listed; the recent ones follow, without repeating them.
  const needsYouItems = otherThreadItems.filter((item) => item.rowMeta?.needsYou);
  const recentThreadItems = otherThreadItems
    .filter((item) => !item.rowMeta?.needsYou)
    .slice(0, RECENT_THREAD_LIMIT);

  const pushPaletteView = useStableCallback((view: CommandPaletteView): void => {
    browseNavigation.invalidate();
    dispatchSearch({ type: "push", view });
    highlightClearedRef.current = true;
    setHighlightedItemValue(null);
  });

  function popView(): void {
    browseNavigation.invalidate();
    setAddProjectCloneFlow(null);
    setNewProjectFlow(null);
    if (viewStack.length <= 1) {
      setAddProjectEnvironmentId(null);
    } else if (newProjectFlow?.sourcesEnvironmentId) {
      setAddProjectEnvironmentId(newProjectFlow.sourcesEnvironmentId);
    }
    dispatchSearch({ type: "back" });
    setHighlightedItemValue(null);
  }

  function handleQueryChange(nextQuery: string): void {
    browseNavigation.invalidate();
    clearTypedHighlight();
    setQuery(canBrowsePaths ? resolvePastedPath(query, nextQuery) : nextQuery);
    if (nextQuery === "" && currentView?.initialQuery) {
      popView();
    }
  }

  const startAddProjectBrowse = async (environmentId: EnvironmentId): Promise<void> => {
    await browseNavigation.run(
      () => Promise.resolve(),
      () => {
        setAddProjectEnvironmentId(environmentId);
        setAddProjectCloneFlow(null);
        pushPaletteView({
          addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
          groups: [],
        });
      },
    );
  };

  const startAddProjectClone = (
    environmentId: EnvironmentId,
    source: AddProjectRemoteSource,
  ): void => {
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow({ step: "repository", environmentId, source });
    pushPaletteView({
      addonIcon: remoteProjectSourceIcon(source, ADDON_ICON_CLASS),
      groups: [],
      initialQuery: "",
    });
  };

  const newProjectsRootFor = (environmentId: EnvironmentId | null): string | null =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.newProjectsRoot ?? null;

  const startNewProject = (
    environmentId: EnvironmentId,
    sourcesEnvironmentId: EnvironmentId | null,
  ): void => {
    setAddProjectEnvironmentId(environmentId);
    setAddProjectCloneFlow(null);
    setNewProjectFlow({ environmentId, sourcesEnvironmentId });
    setNewProjectPublishes(false);
    setNewProjectPublishKind(null);
    pushPaletteView({
      addonIcon: <FolderGit2Icon className={ADDON_ICON_CLASS} />,
      groups: [],
    });
  };

  const buildEnvironmentItem = (
    option: AddProjectEnvironmentOption,
    value: string,
    run: (environmentId: EnvironmentId) => void,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value,
    searchTerms: [option.label, option.environmentId, option.isPrimary ? "this device" : ""],
    title: option.label,
    description: option.isConnected
      ? option.isPrimary
        ? t("This device")
        : option.environmentId
      : option.status,
    disabled: !option.isConnected,
    icon: <EnvironmentMachineIcon kind={option.machine} className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    run: async () => {
      run(option.environmentId);
    },
  });
  const newProjectEnvironmentOptions = addProjectEnvironmentOptions.filter(
    (option) => option.isConnected && newProjectsRootFor(option.environmentId) !== null,
  );

  const openConnectionSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/machines" });
  };
  const addProjectEntry = resolveAddProjectEntry(
    addProjectEnvironmentOptions,
    defaultAddProjectEnvironmentId,
  );

  const startAddProjectFlow = (environmentId: EnvironmentId): void => {
    const request = props.openIntent?.kind === "add-project" ? props.openIntent.request : undefined;
    if (request === undefined) return;
    setAddProjectEnvironmentId(environmentId);
    switch (request.action) {
      case "open-folder":
        void startAddProjectBrowse(environmentId);
        return;
      case "clone":
        startAddProjectClone(environmentId, request.source ?? "url");
        return;
      case "new-project": {
        const target =
          newProjectEnvironmentOptions.find((option) => option.environmentId === environmentId) ??
          newProjectEnvironmentOptions[0];
        if (target === undefined) {
          const environment = environments.find(
            (candidate) => candidate.environmentId === environmentId,
          );
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Cannot create a new project"),
              description: t("{environment} cannot create a new project.", {
                environment: environment?.label ?? t("The selected environment"),
              }),
            }),
          );
          return;
        }
        startNewProject(target.environmentId, environmentId);
        return;
      }
    }
  };

  const buildAddProjectEnvironmentGroups = (): ReadonlyArray<CommandPaletteGroup> => [
    {
      value: "environments",
      label: t("Environments"),
      items: addProjectEnvironmentOptions.map((option) =>
        buildEnvironmentItem(
          option,
          `action:add-project:environment:${option.environmentId}`,
          startAddProjectFlow,
        ),
      ),
    },
  ];

  // An Add project dialog action starts its flow directly; with more than one
  // environment the palette still asks which one first.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- runs once per add-project intent to place the palette in its flow
  useEffect(() => {
    if (cloneIntentHandled.current) return;
    if (props.openIntent?.kind !== "add-project") return;
    cloneIntentHandled.current = true;
    const request = props.openIntent.request;
    if (request === undefined) return;
    if (request.environmentId !== undefined) {
      // oxlint-disable-next-line react/set-state-in-effect -- Starts the requested flow for a chosen source.
      startAddProjectFlow(request.environmentId);
      return;
    }
    if (addProjectEntry.kind === "connect-environment") {
      openConnectionSettings();
      return;
    }
    if (addProjectEntry.kind === "choose-environment") {
      pushPaletteView({
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: buildAddProjectEnvironmentGroups(),
      });
      return;
    }
    startAddProjectFlow(addProjectEntry.environmentId);
  });

  const actionItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];
  actionItems.push(...buildLayoutPaletteItems());

  if (projects.length > 0) {
    const activeProjectTitle =
      projectPickerEntries.find((entry) => entry.isPreferred)?.group.displayName ??
      currentProject?.title ??
      null;

    if (activeProjectTitle) {
      actionItems.push({
        kind: "action",
        value: "action:new-thread",
        searchTerms: ["new thread", "chat", "create", "draft"],
        title: (
          <>
            New thread in <span className="font-semibold">{activeProjectTitle}</span>
          </>
        ),
        searchTitle: `New thread in ${activeProjectTitle}`,
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: "chat.newLocal",
        run: async () => {
          await startNewThreadFromContext({
            activeDraftThread,
            activeThread: activeThread ?? undefined,
            defaultProjectRef,
            handleNewThread,
          });
        },
      });
    }

    actionItems.push({
      kind: "submenu",
      value: "action:new-thread-in",
      searchTerms: ["new thread", "project", "pick", "choose", "select"],
      title: t("New thread in..."),
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
      groups: [{ value: NEW_THREAD_IN_GROUP, label: t("Projects"), items: projectThreadItems }],
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:workspace-new",
    searchTerms: ["new workspace", "workspace", "create", "layout"],
    title: t("New workspace"),
    icon: <LayoutGridIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      const refusal = startNewWorkspaceAction();
      if (refusal !== null) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("Cannot create a workspace"),
            description: refusal,
          }),
        );
      }
    },
  });
  if (focusedWorkspace !== undefined) {
    const workspace = focusedWorkspace;
    const pinned = workspace.pinnedAt != null;
    actionItems.push({
      kind: "action",
      value: "action:workspace-pin",
      searchTerms: ["workspace", "pin", "unpin", "favorite"],
      title: pinned ? t("Unpin workspace") : t("Pin workspace"),
      icon: pinned ? (
        <PinOffIcon className={ITEM_ICON_CLASS} />
      ) : (
        <PinIcon className={ITEM_ICON_CLASS} />
      ),
      run: async () => pinLayoutWorkspaceAction(workspace.id, !pinned),
    });
    if (visibleWorkspaceCount > 1) {
      actionItems.push({
        kind: "action",
        value: "action:workspace-hide",
        searchTerms: ["workspace", "hide", "visibility"],
        title: t("Hide workspace from the sidebar"),
        icon: <EyeOffIcon className={ITEM_ICON_CLASS} />,
        run: async () => hideLayoutWorkspaceAction(workspace.id, true),
      });
    }
  }
  const focusedThreadRef =
    paletteRouteTarget?.kind === "server" ? paletteRouteTarget.threadRef : null;
  if (focusedThreadRef !== null) {
    actionItems.push({
      kind: "action",
      value: "action:thread-delete",
      searchTerms: ["thread", "delete", "remove"],
      title: t("Delete focused thread"),
      icon: <TrashIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await confirmAndDeleteThread(focusedThreadRef);
      },
    });
  }

  if (scratchTargetEnvironmentId !== null) {
    actionItems.push({
      kind: "action",
      value: "action:new-thread-without-project",
      searchTerms: ["new thread", "no project", "without project", "none", "chat"],
      title: t("New thread without a project"),
      icon: <MessageSquareDashedIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.newWithoutProject",
      run: async () => {
        await startScratchThread(scratchTargetEnvironmentId);
      },
    });
  }

  if (triageEnvironmentId !== null && canTriage && triageProviderReady) {
    actionItems.push({
      kind: "action",
      value: "action:triage",
      searchTerms: ["triage", "bug", "issue", "report", "broken", "debug", "help", "support"],
      title: t("Triage an issue"),
      description: t("An agent investigates a Houston problem and helps file an issue"),
      icon: <BugIcon className={ITEM_ICON_CLASS} />,
      run: () => startTriage(triageEnvironmentId),
    });
  }

  if (activeThreadKey !== null && supportsThreadFind) {
    actionItems.push({
      kind: "action",
      value: "find-current-thread",
      title: t("Find in current thread"),
      searchTerms: ["find", "search", "messages", "plans"],
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.find",
      run: async () => {
        openThreadFind(activeThreadKey);
      },
    });
  }

  const promptLinkTarget = paletteRouteTarget
    ? paletteRouteTarget.kind === "server"
      ? paletteRouteTarget.threadRef
      : paletteRouteTarget.draftId
    : null;
  const promptLinkProjectRef = activeThread ?? activeDraftThread;
  const promptLinkInput =
    promptLinkTarget === null
      ? null
      : {
          target: promptLinkTarget,
          project: projects.find(
            (project) =>
              project.environmentId === promptLinkProjectRef?.environmentId &&
              project.id === promptLinkProjectRef.projectId,
          ),
          providers:
            (promptLinkProjectRef
              ? providersByEnvironment.get(promptLinkProjectRef.environmentId)
              : undefined) ?? [],
          threadModelSelection: activeThread?.modelSelection ?? null,
        };
  const plainPromptLink = promptLinkInput
    ? composerPromptLink({ ...promptLinkInput, withContext: false })
    : null;
  if (promptLinkInput !== null && plainPromptLink !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-prompt-link",
      searchTerms: ["copy", "share", "prompt", "link"],
      title: t("Copy prompt link"),
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      run: () => copyPromptLink(plainPromptLink),
    });
    if (promptLinkRepositoryOf(promptLinkInput.project) !== null) {
      const contextLink = composerPromptLink({ ...promptLinkInput, withContext: true });
      if (contextLink !== null) {
        actionItems.push({
          kind: "action",
          value: "action:copy-prompt-link-with-context",
          searchTerms: ["copy", "share", "prompt", "link", "repository", "model"],
          title: t("Copy prompt link with repo and model"),
          icon: <LinkIcon className={ITEM_ICON_CLASS} />,
          run: () => copyPromptLink(contextLink),
        });
      }
    }
  }

  if (activeThreadReferenceCopyTarget !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-thread-reference",
      searchTerms:
        activeThreadReferenceCopyTarget.kind === "pull-request"
          ? ["copy", "pull request", "link", "reference"]
          : ["copy", "thread", "thread id", "reference"],
      title:
        activeThreadReferenceCopyTarget.kind === "pull-request"
          ? t("Copy PR link")
          : t("Copy thread"),
      description: activeThreadReferenceCopyTarget.description,
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "thread.copyReference",
      run: copyActiveThreadReference,
    });
  }

  if (
    activeThread !== null &&
    threadPullRequestLinkMode(activeThreadServerConfig?.environment.capabilities) !== "unsupported"
  ) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:link-pull-request",
      searchTerms: ["link", "pull request", "pr", "attach", "stack"],
      title: t("Link pull request to thread"),
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        openLinkPullRequestDialog(threadRef);
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:open-thread-pull-requests",
      searchTerms: ["pull requests", "linked", "stack", "prs"],
      title: t("Show linked pull requests"),
      disabled: visibleThreadPullRequests(activeThread.pullRequests).length === 0,
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "pull-requests");
      },
    });
  }

  if (activeThread !== null) {
    const thread = activeThread;
    actionItems.push({
      kind: "action",
      value: "action:restart-agent-session",
      searchTerms: ["restart", "reset", "reload", "agent", "session", "skills", "plugins", "mcp"],
      title: t("Restart agent session"),
      icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const { environmentId } = thread;
        if (thread.runtime !== null) {
          const stopped = await stopThreadSession({
            environmentId,
            input: { threadId: thread.id },
          });
          if (stopped._tag === "Failure") throw squashAtomCommandFailure(stopped);
        }
        toastManager.add({
          type: "success",
          title: t("Agent session will restart"),
          description: t("Your next message starts a fresh session."),
        });
        const project = projectByKey.get(`${environmentId}:${thread.projectId}`);
        if (!project) return;
        const refreshed = await refreshProviders({
          environmentId,
          input: {
            instanceId: thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
            cwd: thread.worktreePath ?? project.workspaceRoot,
            fresh: true,
          },
        });
        if (refreshed._tag === "Failure") throw squashAtomCommandFailure(refreshed);
      },
    });
  }

  if (hasRealProject) {
    actionItems.push({
      kind: "action",
      value: "action:use-in-another-app",
      searchTerms: [
        "mcp",
        "connect",
        "agent",
        "claude code",
        "codex",
        "outside",
        "external",
        "app",
      ],
      title: t("Use Houston in another app (MCP)"),
      icon: <WaypointsIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openUseInAnotherApp();
      },
    });
  }

  if (currentProject != null) {
    actionItems.push({
      kind: "action",
      value: "action:open-file-picker",
      searchTerms: ["go to file", "open file", "file picker", "find file", "quick open"],
      title: t("Go to file"),
      icon: <FileSearchIcon className={ITEM_ICON_CLASS} />,
      keepOpen: true,
      shortcutCommand: "filePicker.toggle",
      run: async () => {
        openChildSearch("files", { query, linkedThreadSearch });
      },
    });

    actionItems.push({
      kind: "action",
      value: "action:search-project-contents",
      searchTerms: ["search project", "find in files", "grep", "content search", "text search"],
      title: t("Search project contents"),
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      keepOpen: true,
      shortcutCommand: "projectSearch.toggle",
      run: async () => {
        openChildSearch("content", { query, linkedThreadSearch });
      },
    });
  }

  const addProjectAction: CommandPaletteActionItem = {
    kind: "action",
    value: "action:add-project",
    searchTerms: [
      "add project",
      "folder",
      "directory",
      "browse",
      "clone",
      "remote",
      "repository",
      "repo",
      "git",
      ...sourceControlClients.definitions.flatMap((definition) =>
        definition.pickerLabel.toLowerCase().split(NON_ALPHANUMERIC_RUN).filter(Boolean),
      ),
      "url",
      "environment",
    ],
    title: t("Add project"),
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      setOpen(false);
      openAddProjectDialog();
    },
  };
  actionItems.push(addProjectAction);

  if (wslAddProjectEnvironmentOption) {
    actionItems.push({
      kind: "action",
      value: "action:add-project:wsl-folder",
      searchTerms: ["add project", "open", "wsl", "linux", "folder", "directory"],
      title: t("Open WSL folder"),
      description: wslAddProjectEnvironmentOption.label,
      icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
      keepOpen: true,
      run: async () => {
        await startAddProjectBrowse(wslAddProjectEnvironmentOption.environmentId);
      },
    });
  }

  actionItems.push(changeThemeItem);
  actionItems.push(changeAppearanceItem);

  actionItems.push(themeEditorItem);
  actionItems.push(themeOnScreenItem);

  if (hasConnectedSourceControl) {
    actionItems.push({
      kind: "action",
      value: "action:pull-requests",
      searchTerms: [
        ...new Set(
          sourceControlClients.definitions.flatMap((definition) => {
            const shortLabel = definition.changeRequest.shortLabel.toLowerCase();
            return [
              definition.changeRequest.plural,
              `${shortLabel}s`,
              shortLabel,
              ...definition.label.toLowerCase().split(NON_ALPHANUMERIC_RUN),
            ].filter(Boolean);
          }),
        ),
        "review",
        "merge",
        "branch",
      ],
      title: t("Open pull requests"),
      icon: <PullRequestGlyph.pullRequest className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
      },
    });
  }

  if (hasMergeQueue) {
    actionItems.push({
      kind: "action",
      value: "action:merge-queue-open",
      searchTerms: ["merge queue", "queue", "land", "merge", "line", "parked"],
      title: t("Open merge queue"),
      icon: <PullRequestGlyph.merged className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/pull-requests",
          search: { ...readPullRequestListPreferences(), view: "queue" },
        });
      },
    });
    if (queuePullRequest !== null && queueEnvironmentId !== null) {
      actionItems.push({
        kind: "action",
        value: "action:merge-queue-add",
        searchTerms: ["merge queue", "queue", "add", "land", "merge"],
        title:
          paletteQueueEntry === null
            ? t("Add to merge queue")
            : paletteQueueEntry.position > 0
              ? `In the merge queue (#${paletteQueueEntry.position})`
              : t("In the merge queue"),
        description: `#${queuePullRequest.number} ${queuePullRequest.repository}`,
        icon: <PullRequestGlyph.merged className={ITEM_ICON_CLASS} />,
        disabled: paletteQueueEntry !== null,
        run: async () => {
          await addPalettePullRequestToQueue();
        },
      });
    }
    if (queueProjectId !== null && queueEnvironmentId !== null) {
      const globalPaused = paletteQueueSnapshot?.globalPaused === true;
      const paused = paletteQueueSnapshot?.settings.paused === true;
      actionItems.push({
        kind: "action",
        value: "action:merge-queue-pause",
        searchTerms: ["merge queue", "queue", "pause", "resume", "stop"],
        title: globalPaused
          ? t("Resume every merge queue")
          : paused
            ? t("Resume merge queue")
            : t("Pause merge queue"),
        description:
          queuePullRequest === null
            ? undefined
            : `#${queuePullRequest.number} ${queuePullRequest.repository}`,
        icon: <PauseIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          await togglePaletteMergeQueuePause();
        },
      });
    }
  }

  if (
    environments.some(
      (environment) => environment.serverConfig?.environment.capabilities.issues === true,
    )
  ) {
    actionItems.push({
      kind: "action",
      value: "action:issues",
      searchTerms: ["issues", "issue", "bugs", "tracker", "github", "triage"],
      title: t("Open issues"),
      icon: <IssueGlyph.issue className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/issues", search: readIssueListPreferences() });
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:tasks",
    searchTerms: ["tasks", "task", "backlog", "queue", "task board"],
    title: t("Open tasks"),
    icon: <ListChecksIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/tasks" });
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:new-task",
    searchTerms: ["new task", "create task", "task", "backlog"],
    title: t("New task"),
    icon: <PlusIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/tasks", search: { new: true } });
    },
  });

  const paletteTasks = taskBacklog.tasks.filter((task) => task.archivedAt === null).slice(0, 25);
  if (paletteTasks.length > 0) {
    actionItems.push({
      kind: "submenu",
      value: "action:open-task",
      searchTerms: ["open task", "task", "HOU", "backlog"],
      title: t("Open task"),
      icon: <ListChecksIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <ListChecksIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "tasks",
          label: t("Tasks"),
          items: paletteTasks.map((task) => ({
            kind: "action" as const,
            value: `task:${task.key}`,
            title: `${task.key} ${task.title}`,
            searchTerms: [task.key, task.title],
            icon: <ListChecksIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              await navigate({ to: "/tasks", search: { task: task.key } });
            },
          })),
        },
      ],
    });
  }

  const hostBridge = window.hostBridge;
  if (hostBridge?.chooseCustomFrontend && hostBridge.restoreBundledFrontend) {
    const { chooseCustomFrontend, restoreBundledFrontend } = hostBridge;
    actionItems.push({
      kind: "submenu",
      value: "action:custom-frontend",
      searchTerms: ["custom frontend", "development server", "build folder", "fork", "bundled"],
      title: t("Custom frontend"),
      icon: <AppWindowIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <AppWindowIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "custom-frontend",
          label: t("Custom frontend"),
          items: [
            {
              kind: "action",
              value: "action:use-custom-frontend",
              searchTerms: ["configure", "use", "choose", "development server", "build folder"],
              title: t("Configure…"),
              icon: <AppWindowIcon className={ITEM_ICON_CLASS} />,
              run: () => chooseCustomFrontend(),
            },
            {
              kind: "action",
              value: "action:restore-bundled-frontend",
              searchTerms: ["restore", "bundled", "default", "reset"],
              title: t("Restore bundled frontend"),
              disabled: !isRunningCustomFrontend(),
              icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
              run: () => restoreBundledFrontend(),
            },
          ],
        },
      ],
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:usage",
    searchTerms: ["usage", "use", "tokens", "cost", "spend", "limits", "stats", "analytics"],
    title: t("Open usage"),
    icon: <ChartNoAxesColumnIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "usage.open",
    run: async () => {
      await navigate({ to: "/usage" });
    },
  });

  for (const direction of [1, -1] as const) {
    const title =
      direction === 1 ? t("Focus Next Workspace Area") : t("Focus Previous Workspace Area");
    actionItems.push({
      kind: "action",
      value: `action:workspace-focus:${direction}`,
      title,
      searchTerms: [title, "accessibility", "navigation", "focus", "F6"],
      icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: direction === 1 ? "workspace.focusNext" : "workspace.focusPrevious",
      run: async () => {
        queueWorkspaceFocusFromPalette(direction);
      },
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:use-local-model",
    searchTerms: [
      "local",
      "model",
      "gpu",
      "inference",
      "ollama",
      "lm studio",
      "llama.cpp",
      "vllm",
      "sglang",
      "server",
      "offline",
    ],
    title: t("Use a local model"),
    icon: <CpuIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/settings/inference", search: { setup: "local" } });
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:settings",
    searchTerms: ["settings", "preferences", "configuration", "keybindings"],
    title: t("Open settings"),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/settings" });
    },
  });

  // Every group, so an archived project's thread still opens its own settings.
  const currentProjectGroup =
    (contextualProjectRef
      ? projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === contextualProjectRef.environmentId &&
              ref.projectId === contextualProjectRef.projectId,
          ),
        )
      : null) ?? null;
  if (currentProjectGroup && canPinProjectGroup(currentProjectGroup)) {
    actionItems.push({
      kind: "action",
      value: "action:project-pin",
      searchTerms: ["pin", "unpin", "project", "favorite"],
      title: currentProjectGroup.pinned ? t("Unpin project") : t("Pin project"),
      description: currentProjectGroup.displayName,
      icon: currentProjectGroup.pinned ? (
        <PinOffIcon className={ITEM_ICON_CLASS} />
      ) : (
        <PinIcon className={ITEM_ICON_CLASS} />
      ),
      run: async () => toggleProjectGroupPin(currentProjectGroup),
    });
  }
  const contextualProjectGroup = currentProjectGroup ?? projectGroups[0] ?? null;
  if (contextualProjectGroup) {
    actionItems.push({
      kind: "action",
      value: "action:project-settings",
      searchTerms: [
        "project",
        "settings",
        "name",
        "icon",
        "scripts",
        "model",
        "workspace",
        "grouping",
        "checkout",
        "remove",
        "houston.json",
      ],
      title: t("Project settings"),
      description: contextualProjectGroup.displayName,
      icon: <FolderIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({
          to: "/projects/$projectKey",
          params: { projectKey: contextualProjectGroup.projectKey },
        });
      },
    });
  }

  const availableActions = availablePaletteActions(actionItems);
  const rootGroups = buildRootGroups({
    actionItems: availableActions,
    projectItems: projectSearchItems,
    recentThreadItems,
    needsYouItems,
  });
  // Every setting goes to the palette's own matcher, so settings get the same
  // word starts and typo tolerance as threads.
  const settingsSearchItems: CommandPaletteActionItem[] = settingsForThisPlatform(
    availableSettingsSearchItems,
  ).map((item) => ({
    kind: "action",
    value: `setting:${item.id}`,
    searchTerms: [item.title, settingsSearchItemLocation(item), ...(item.searchTerms ?? [])],
    title: item.title,
    // The group is already headed "Settings"; the row names only its section.
    description: settingsSearchItemLocation(item),
    ...(item.secondary ? { secondary: true } : {}),
    ...(item.keybindingCommand
      ? {
          shortcutCommand: item.keybindingCommand,
          shortcutContext: shortcutContextForCommand(keybindings, item.keybindingCommand, {
            context: { composerRequiresModifier: settingsComposerRequiresModifier },
          }),
        }
      : {}),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({
        to: item.to,
        hash: item.targetId ?? item.id,
        replace: pathname === item.to,
        hashScrollIntoView: false,
      });
    },
  }));
  const isNewThreadInView = currentView?.groups[0]?.value === NEW_THREAD_IN_GROUP;
  const activeGroups = isNewThreadInView
    ? projectThreadItems.length > 0
      ? [{ value: NEW_THREAD_IN_GROUP, label: t("Projects"), items: projectThreadItems }]
      : []
    : currentView?.groups[0]?.value === "themes"
      ? changeThemeItem.groups
      : currentView?.groups[0]?.value === "appearance"
        ? changeAppearanceItem.groups
        : (currentView?.groups ?? rootGroups);

  const isLinkedThreadSearch =
    linkedThreadSearch?.linkedThreads !== undefined && deferredQuery === linkedThreadSearch.query;
  const filteredGroups = filterCommandPaletteGroups({
    activeGroups,
    query: deferredQuery,
    isInSubmenu: currentView !== null,
    // The project picker answers a search with no match by offering Add project…, not other results.
    ...(deferredQuery.trim().length > 0 && !isNewThreadInView
      ? {
          allOptions: {
            rootGroups,
            nestedItems: buildNestedSearchItems(availableActions, deferredQuery),
          },
        }
      : {}),
    projectSearchItems: projectSearchItems,
    settingsSearchItems,
    threadSearchItems:
      isLinkedThreadSearch && linkedThreadSearch?.linkedThreads
        ? buildLinkedThreadActionItems({
            ...linkedThreadSearch.linkedThreads,
            threads: visibleLinkedThreads(
              linkedThreadSearch.linkedThreads.threads,
              linkedThreadSearch.linkedThreads.environmentId,
              linkedThreadRefs,
              hiddenKeys,
              hidingAnywhere,
            ),
            query: linkedThreadSearch.query,
            icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
            runThread: async (thread) => {
              await navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
              });
            },
          })
        : allThreadItems,
    threadMessageItems: isLinkedThreadSearch ? [] : threadMessageItems,
    linkedMachineItems: isLinkedThreadSearch ? [] : linkedMachineItems,
    now: searchNow,
  });

  const handleAddProjectForEnvironment = async (input: {
    readonly environmentId: EnvironmentId;
    readonly rawCwd: string;
    readonly platform: string;
    readonly currentProjectCwd: string | null;
  }) => {
    const environment = environments.find(
      (candidate) => candidate.environmentId === input.environmentId,
    );
    if (!canCreateProjectInEnvironment(environment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Environment unavailable",
          description: `${environment?.label ?? "The selected environment"} is not connected.`,
        }),
      );
      return;
    }
    const rawCwd = input.rawCwd;

    if (isUnsupportedWindowsProjectPath(rawCwd.trim(), input.platform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to add project",
          description: "Windows-style paths are only supported on Windows.",
        }),
      );
      return;
    }

    if (isExplicitRelativeProjectPath(rawCwd.trim()) && !input.currentProjectCwd) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to add project",
          description: "Relative paths require an active project.",
        }),
      );
      return;
    }

    const cwd = resolveProjectPathForDispatch(rawCwd, input.currentProjectCwd);
    if (cwd.length === 0) return;

    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === input.environmentId),
      cwd,
    );
    if (existing) {
      // Adding an archived project's folder again brings the project back.
      if (existing.archivedAt != null) {
        void updateProject({
          environmentId: existing.environmentId,
          input: { projectId: existing.id, archived: false },
        }).then((result) => reportProjectFailure("Failed to unarchive project", result));
      }
      const latestThread = getLatestThreadForProject(
        threads.filter((thread) => thread.environmentId === existing.environmentId),
        existing.id,
        clientSettings.sidebarThreadSortOrder,
      );
      if (latestThread && latestThread.settledOverride !== "settled") {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(latestThread.environmentId, latestThread.id),
          ),
        });
      } else {
        const navigationResult = await settlePromise(() =>
          handleNewThread(scopeProjectRef(existing.environmentId, existing.id)),
        );
        if (navigationResult._tag === "Failure") {
          const error = squashAtomCommandFailure(navigationResult);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to open project",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
          return;
        }
      }
      setOpen(false);
      return;
    }

    if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Cannot add project",
          description: "This connection cannot add projects.",
        }),
      );
      return;
    }
    const projectId = newProjectId();
    const createResult = await createProject({
      environmentId: input.environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(cwd),
        workspaceRoot: cwd,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (createResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(createResult)) {
        const error = squashAtomCommandFailure(createResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to add project",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
      return;
    }

    const navigationResult = await settlePromise(() =>
      openDraftForProject(input.environmentId, projectId),
    );
    if (navigationResult._tag === "Failure") {
      const error = squashAtomCommandFailure(navigationResult);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to add project",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
      return;
    }
    setOpen(false);
  };

  const handleAddProject = async (rawCwd: string) => {
    if (!browseEnvironmentId) return;
    await handleAddProjectForEnvironment({
      environmentId: browseEnvironmentId,
      rawCwd,
      platform: browseEnvironmentPlatform,
      currentProjectCwd: currentProjectCwdForBrowse,
    });
  };

  const newProjectPublishTargets =
    newProjectFlow === null ? [] : getNewProjectPublishTargets(sourceControlDiscovery.data ?? null);
  const newProjectPublishTarget = getNewProjectPublishTarget(
    newProjectPublishTargets,
    newProjectPublishKind,
  );
  const newProjectName = query.trim();
  const canSubmitNewProject =
    newProjectFlow !== null &&
    newProjectName.length > 0 &&
    !isCreatingNewProject &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase);

  async function submitNewProject(): Promise<void> {
    if (newProjectFlow === null || !canSubmitNewProject || newProjectSubmittingRef.current) {
      return;
    }
    newProjectSubmittingRef.current = true;
    setIsCreatingNewProject(true);
    const created = await settlePromise(() =>
      createNewProject({
        environmentId: newProjectFlow.environmentId,
        name: newProjectName,
        publishTo: newProjectPublishes ? newProjectPublishTarget : null,
      }),
    );
    newProjectSubmittingRef.current = false;
    setIsCreatingNewProject(false);
    if (created._tag === "Failure") throw squashAtomCommandFailure(created);
    if (created.value) setOpen(false);
  }

  function getDefaultCloneDestination(
    environmentId: EnvironmentId,
    remoteUrl: string,
    repository: string,
  ): string {
    const environment = environments.find((candidate) => candidate.environmentId === environmentId);
    return getCloneDestinationPath(
      getAddProjectInitialQueryForEnvironment(environmentId),
      getCloneDirectoryPath(
        remoteUrl,
        environment?.serverConfig?.settings.hostFolderCloneLayout === true,
        repository,
      ),
    );
  }

  async function submitAddProjectCloneFlow(destinationPathInput?: string): Promise<void> {
    if (!addProjectCloneFlow) {
      return;
    }
    if (!canCreateProjectInEnvironment(browseEnvironment?.connection.phase)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Environment unavailable",
          description: `${browseEnvironment?.label ?? "The selected environment"} is not connected.`,
        }),
      );
      return;
    }

    if (addProjectCloneFlow.step === "repository") {
      const rawRepository = query.trim();
      if (rawRepository.length === 0 || isRemoteProjectLookingUp) {
        return;
      }

      const incompleteOwnerMessage = githubIncompleteOwnerRepositoryMessage(
        addProjectCloneFlow.source,
        rawRepository,
      );
      if (incompleteOwnerMessage) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Repository name incomplete",
            description: incompleteOwnerMessage,
          }),
        );
        return;
      }

      const provider = addProjectRemoteSourceProvider(addProjectCloneFlow.source);
      if (!provider) {
        const remoteUrl = normalizePastedCloneUrl(rawRepository);
        const destinationPath = getDefaultCloneDestination(
          addProjectCloneFlow.environmentId,
          remoteUrl,
          rawRepository,
        );
        setAddProjectCloneFlow({
          step: "confirm",
          environmentId: addProjectCloneFlow.environmentId,
          source: addProjectCloneFlow.source,
          repositoryInput: rawRepository,
          repository: null,
          remoteUrl,
        });
        setHighlightedItemValue(null);
        setQuery(destinationPath);
        setBrowseGeneration((generation) => generation + 1);
        return;
      }

      setIsRemoteProjectLookingUp(true);
      const lookupGeneration = ++cloneLookupGeneration.current;
      const lookupResult = await lookupRepository({
        environmentId: addProjectCloneFlow.environmentId,
        input: {
          provider,
          repository: rawRepository,
        },
      });
      if (lookupGeneration !== cloneLookupGeneration.current) return;
      setIsRemoteProjectLookingUp(false);
      if (lookupResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(lookupResult)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Repository lookup failed",
              description: errorMessage(squashAtomCommandFailure(lookupResult)),
            }),
          );
        }
        return;
      }
      const repository = lookupResult.value;
      const remoteUrl = getDefaultCloneUrl(repository);
      const destinationPath = getDefaultCloneDestination(
        addProjectCloneFlow.environmentId,
        remoteUrl,
        repository.nameWithOwner,
      );
      setAddProjectCloneFlow({
        step: "confirm",
        environmentId: addProjectCloneFlow.environmentId,
        source: addProjectCloneFlow.source,
        repositoryInput: rawRepository,
        repository,
        remoteUrl,
      });
      setHighlightedItemValue(null);
      setQuery(destinationPath);
      setBrowseGeneration((generation) => generation + 1);
      return;
    }

    const rawDestination = (destinationPathInput ?? query).trim();
    if (
      !readEnvironmentScope(addProjectCloneFlow.environmentId, AuthSourceControlWriteScope) ||
      !readEnvironmentScope(addProjectCloneFlow.environmentId, AuthOrchestrationOperateScope)
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone unavailable",
          description: "This connection needs permission to write source control and add projects.",
        }),
      );
      return;
    }
    if (rawDestination.length === 0 || isRemoteProjectCloning) return;

    if (isUnsupportedWindowsProjectPath(rawDestination, browseEnvironmentPlatform)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone failed",
          description: "Windows-style paths are only supported on Windows.",
        }),
      );
      return;
    }

    if (isExplicitRelativeProjectPath(rawDestination) && !currentProjectCwdForBrowse) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone failed",
          description: "Relative paths require an active project.",
        }),
      );
      return;
    }

    const destinationPath = resolveProjectPathForDispatch(
      rawDestination,
      currentProjectCwdForBrowse,
    );
    if (destinationPath.length === 0) {
      return;
    }

    const projectId = newProjectId();
    setIsRemoteProjectCloning(true);
    const startResult = await startProjectClone({
      environmentId: addProjectCloneFlow.environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(destinationPath),
        // oxlint-disable-next-line react/purity -- runs in an event handler (oxc#27309)
        createdAt: new Date().toISOString(),
        remoteUrl: addProjectCloneFlow.remoteUrl,
        destinationPath,
      },
    });
    setIsRemoteProjectCloning(false);
    if (startResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(startResult)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Clone failed",
            description: errorMessage(squashAtomCommandFailure(startResult)),
          }),
        );
      }
      return;
    }
    setOpen(false);
    void suggestAppAccessForRemote(
      addProjectCloneFlow.environmentId,
      addProjectCloneFlow.remoteUrl,
    );
    const projectRef = scopeProjectRef(addProjectCloneFlow.environmentId, projectId);
    await waitForProject(projectRef, 3_000).catch(() => null);
    const navigationResult = await settlePromise(() =>
      openDraftForProject(addProjectCloneFlow.environmentId, projectId),
    );
    if (navigationResult._tag === "Failure") {
      const error = squashAtomCommandFailure(navigationResult);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to open project",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    }
  }

  const browseTo = async (name: string): Promise<void> => {
    const nextQuery = pinnedCloneDirectoryName
      ? getCloneDestinationBrowsePath({
          browseDirectoryPath: browsePath.directoryPath,
          selectedDirectoryName: name,
          cloneDirectoryName: pinnedCloneDirectoryName,
          caseSensitive: !isWindowsPlatform(browseEnvironmentPlatform),
        })
      : appendBrowsePathSegment(query, name);
    await browseNavigation.run(
      () => prefetchBrowsePath(getBrowseDirectoryPath(nextQuery)),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const browseToPath = async (folderPath: string): Promise<void> => {
    const nextQuery = ensureBrowseDirectoryPath(folderPath);
    await browseNavigation.run(
      () => prefetchBrowsePath(getBrowseDirectoryPath(nextQuery)),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const browseUp = async (): Promise<void> => {
    const parentPath = browsePath.parentPath;
    if (parentPath === null) {
      return;
    }

    const nextQuery = getCloneDestinationPath(parentPath, pinnedCloneDirectoryName);
    await browseNavigation.run(
      () => prefetchBrowsePath(parentPath),
      () => {
        setHighlightedItemValue(null);
        setQuery(nextQuery);
        setBrowseGeneration((generation) => generation + 1);
      },
    );
  };

  const isSubmenu = paletteMode === "submenu" || paletteMode === "submenu-browse";
  const hasHighlightedBrowseItem = highlightedItemValue?.startsWith("browse:") ?? false;
  const canWriteSourceControl = useEnvironmentScope(
    addProjectCloneFlow?.environmentId ?? null,
    AuthSourceControlWriteScope,
  );
  const canCreateClonedProject = useEnvironmentScope(
    addProjectCloneFlow?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canCloneProject = canWriteSourceControl && canCreateClonedProject;
  const isCloneDestinationStep = addProjectCloneFlow?.step === "confirm";
  const canSubmitBrowsePath =
    isBrowsing &&
    !relativePathNeedsActiveProject &&
    canCreateProject &&
    (!isCloneDestinationStep || canCloneProject) &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase);
  const willCreateProjectPath =
    canSubmitBrowsePath &&
    !isBrowsePending &&
    browseAccessError === null &&
    query.trim().length > 0 &&
    !hasHighlightedBrowseItem &&
    (hasTrailingPathSeparator(query) ? !browseResult : exactBrowseEntry === null);
  const browseAddablePath = hasTrailingPathSeparator(query)
    ? (browseResult?.parentPath ?? null)
    : (exactBrowseEntry?.fullPath ?? null);
  const creatableFolderPath =
    !isCloneDestinationStep &&
    canSubmitBrowsePath &&
    !isBrowsePending &&
    browseAccessError === null &&
    query.trim().length > 0 &&
    !hasTrailingPathSeparator(query) &&
    exactBrowseEntry === null
      ? query.trim()
      : null;

  const resolvedAddProjectPath = hasTrailingPathSeparator(query)
    ? (browseResult?.parentPath ?? query.trim())
    : (exactBrowseEntry?.fullPath ?? query.trim());

  const canBrowseUp = !relativePathNeedsActiveProject && browsePath.canBrowseUp;

  const creatableFolderAbsolutePath =
    creatableFolderPath === null
      ? null
      : resolveProjectPathForDispatch(creatableFolderPath, currentProjectCwdForBrowse);
  const createFolderItem: CommandPaletteActionItem | null =
    creatableFolderPath === null || creatableFolderAbsolutePath === null
      ? null
      : {
          kind: "action",
          value: "browse:create-folder",
          searchTerms: [creatableFolderPath, creatableFolderAbsolutePath, "create", "folder"],
          title: `Create folder ${creatableFolderAbsolutePath} and add it`,
          icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            await handleAddProject(creatableFolderPath);
          },
        };
  const browseGroups = buildBrowseGroups({
    browseEntries: visibleBrowseEntries,
    browseQuery: query,
    canBrowseUp,
    upIcon: <CornerLeftUpIcon className={ITEM_ICON_CLASS} />,
    directoryIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
    browseUp,
    browseTo,
  });
  // Creating a folder is a deliberate, separate choice from adding an existing result.
  const browseDisplayGroups: CommandPaletteGroup[] =
    createFolderItem === null
      ? browseGroups
      : [...browseGroups, { value: "create-folder", label: "Create", items: [createFolderItem] }];
  const cloneDestinationBrowseGroups = browseGroups.map((group) =>
    group.value === "directories" ? { ...group, label: "Select where to clone" } : group,
  );
  const addProjectFolderGroups =
    isAddProjectBrowseView &&
    !isAddProjectFolderSearchPending &&
    addProjectFolderSearchError === null
      ? buildAddProjectFolderGroups({
          query: isAddProjectNameSearch ? addProjectNameQuery : "",
          places: isAddProjectPlaces ? (addProjectFolderSearch?.places ?? []) : [],
          folders: isAddProjectNameSearch ? (addProjectFolderSearch?.folders ?? []) : [],
          placeIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
          folderIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
          gitFolderIcon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
          runPlace: (place: HoustonProjectFolderPlace) => browseToPath(place.path),
          runFolder: (folder: HoustonProjectFolderMatch) => handleAddProject(folder.path),
        })
      : [];

  const newProjectsRoot = newProjectFlow ? newProjectsRootFor(newProjectFlow.environmentId) : null;
  const newProjectPathPreview =
    newProjectsRoot === null ? null : getNewProjectPathPreview(newProjectsRoot, newProjectName);
  const newProjectPublishToggleValue = "new-project:publish";
  const switchNewProjectEnvironment = (environmentId: EnvironmentId) => {
    setNewProjectFlow((flow) => (flow === null ? flow : { ...flow, environmentId }));
    setAddProjectEnvironmentId(environmentId);
  };
  const selectedNewProjectEnvironment =
    newProjectFlow === null
      ? undefined
      : newProjectEnvironmentOptions.find(
          (option) => option.environmentId === newProjectFlow.environmentId,
        );
  const showNewProjectMachines =
    newProjectFlow !== null &&
    (newProjectEnvironmentOptions.length > 1 ||
      (selectedNewProjectEnvironment === undefined && newProjectEnvironmentOptions.length > 0));
  const newProjectEnvironmentLabel = showNewProjectMachines
    ? (selectedNewProjectEnvironment?.label ??
      environmentLabelById.get(newProjectFlow.environmentId) ??
      null)
    : null;
  const newProjectMachineGroup: CommandPaletteView["groups"][number] | null =
    !showNewProjectMachines || newProjectFlow === null
      ? null
      : {
          value: "new-project-machines",
          label: t("Environments"),
          items: newProjectEnvironmentOptions.map((option) => ({
            ...buildEnvironmentItem(
              option,
              `new-project:environment:${option.environmentId}`,
              switchNewProjectEnvironment,
            ),
            ...(isCreatingNewProject ? { disabled: true } : {}),
            ...(option.environmentId === newProjectFlow.environmentId
              ? {
                  titleTrailingContent: (
                    <CheckIcon className="ms-auto size-4 shrink-0 text-muted-foreground/70" />
                  ),
                }
              : {}),
          })),
        };
  const newProjectExistingGroup: CommandPaletteView["groups"][number] | null =
    newProjectFlow === null
      ? null
      : {
          value: "new-project-existing",
          label: "",
          items: [
            {
              kind: "action",
              value: "new-project:existing",
              searchTerms: [],
              title: "Add existing project",
              description: "Open a folder or clone a repository",
              icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
              titleTrailingContent: (
                <ChevronRightIcon className="-me-0.5 ms-auto size-4 shrink-0 text-muted-foreground/70" />
              ),
              run: async () => {
                setOpen(false);
                openAddProjectDialog();
              },
            },
          ],
        };
  const newProjectOptionGroups: CommandPaletteView["groups"] =
    newProjectPublishTarget === null || newProjectPathPreview === null
      ? []
      : [
          {
            value: "new-project-options",
            label: "Options",
            items: [
              {
                kind: "action",
                value: newProjectPublishToggleValue,
                searchTerms: [],
                title:
                  newProjectPublishTargets.length > 1
                    ? "Create private repository"
                    : `Create private repository on ${newProjectPublishTarget.definition.label}`,
                description:
                  newProjectName.length > 0
                    ? getNewProjectRepository(newProjectPublishTarget, newProjectPathPreview)
                    : (newProjectPublishTarget.owner ??
                      `Your ${newProjectPublishTarget.definition.label} account`),
                icon: sourceControlHostIcon(newProjectPublishTarget.definition, ITEM_ICON_CLASS),
                titleTrailingContent: (
                  <span className="ms-auto flex items-center gap-2">
                    {newProjectPublishTargets.length > 1 ? (
                      <NewProjectPublishHostPicker
                        disabled={isCreatingNewProject}
                        targets={newProjectPublishTargets}
                        value={newProjectPublishTarget.definition.kind}
                        onValueChange={setNewProjectPublishKind}
                      />
                    ) : null}
                    <span className="pointer-events-none flex">
                      <Checkbox checked={newProjectPublishes} tabIndex={-1} aria-hidden />
                    </span>
                  </span>
                ),
                ...(isCreatingNewProject ? { disabled: true } : {}),
                keepOpen: true,
                run: async () => {
                  setNewProjectPublishes((publishes) => !publishes);
                },
              },
            ],
          },
        ];

  let displayedGroups: CommandPaletteView["groups"] = filteredGroups;
  if (newProjectFlow !== null) {
    displayedGroups = [
      ...(newProjectMachineGroup ? [newProjectMachineGroup] : []),
      ...newProjectOptionGroups,
      ...(newProjectExistingGroup ? [newProjectExistingGroup] : []),
    ];
  } else if (addProjectCloneFlow?.step === "repository") {
    displayedGroups = [];
  } else if (addProjectCloneFlow?.step === "confirm") {
    displayedGroups = relativePathNeedsActiveProject ? [] : cloneDestinationBrowseGroups;
  } else if (isBrowsing) {
    displayedGroups = relativePathNeedsActiveProject
      ? []
      : isAddProjectBrowseView
        ? browseDisplayGroups
        : browseGroups;
  } else if (isAddProjectBrowseView) {
    displayedGroups = relativePathNeedsActiveProject ? [] : addProjectFolderGroups;
  }
  // The fixed rows follow the project rows in keyboard order but render under the list.
  const fixedItems =
    isNewThreadInView && displayedGroups === filteredGroups ? newThreadFixedItems : [];
  const navigableGroups: CommandPaletteView["groups"] =
    fixedItems.length > 0
      ? [...displayedGroups, { value: NEW_THREAD_FIXED_GROUP, label: "", items: fixedItems }]
      : displayedGroups;
  const resultRows = buildCommandPaletteRows(navigableGroups);
  const listRows =
    fixedItems.length > 0 ? resultRows.rows.slice(0, -fixedItems.length) : resultRows.rows;
  const fixedItemStartIndex = resultRows.itemValues.length - fixedItems.length;
  const autoHighlightsFirstRow =
    !isBrowsing && !isRemoteProjectCloneFlow && newProjectFlow === null && !isAddProjectBrowseView;

  const inputPlaceholder =
    newProjectFlow !== null
      ? t("Project name")
      : (remoteProjectInputPlaceholder(addProjectCloneFlow) ??
        t(getCommandPaletteInputPlaceholder(paletteMode)));
  const useMetaForMod = isMacPlatform(navigator.platform);
  const submitModifierLabel = useMetaForMod ? "\u2318" : "Ctrl";
  const submitActionLabel = isCloneDestinationStep
    ? willCreateProjectPath
      ? t("Create & Clone")
      : t("Clone")
    : t("Add");
  const addShortcutLabel = hasHighlightedBrowseItem ? `${submitModifierLabel} Enter` : "Enter";
  const hasHighlightedNewProjectItem = newProjectFlow !== null && highlightedItemValue !== null;
  const createShortcutLabel = hasHighlightedNewProjectItem
    ? `${submitModifierLabel} Enter`
    : "Enter";
  const remoteProjectButtonLabel = addProjectCloneFlow
    ? addProjectCloneFlow.source === "url"
      ? "Continue"
      : "Lookup"
    : null;
  const isRemoteProjectPending = isRemoteProjectLookingUp || isRemoteProjectCloning;
  const canSubmitRemoteProjectFlow =
    addProjectCloneFlow?.step === "repository" &&
    query.trim().length > 0 &&
    canCreateProjectInEnvironment(browseEnvironment?.connection.phase) &&
    !isRemoteProjectPending;
  const fileManagerName = getLocalFileManagerName(navigator.platform);
  const canOpenProjectFromFileManager =
    isBrowsing &&
    browseEnvironmentId !== null &&
    (browseEnvironmentId === primaryEnvironmentId ||
      (browseEnvironmentIsDesktopLocal && browseDesktopInstanceId !== null)) &&
    typeof window !== "undefined" &&
    window.hostBridge !== undefined;
  const fileManagerInitialPath = (() => {
    if (!canOpenProjectFromFileManager) {
      return undefined;
    }

    const trimmedQuery = query.trim();
    if (trimmedQuery.length === 0) {
      return undefined;
    }

    const initialPath = hasTrailingPathSeparator(query)
      ? (browseResult?.parentPath ?? trimmedQuery)
      : browseDirectoryPath || trimmedQuery;

    const resolvedPath = resolveProjectPathForDispatch(initialPath, currentProjectCwdForBrowse);
    return resolvedPath.length > 0 ? resolvedPath : undefined;
  })();

  function isPrimaryModifierPressed(event: KeyboardEvent<HTMLInputElement>): boolean {
    return useMetaForMod ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      // Confirming an IME candidate must not submit a path or select a row.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: { modelPickerOpen: false, editableFocus: true },
    });
    if (command === "thread.pin") {
      const highlightedItem = findHighlightedCommandPaletteItem(
        navigableGroups,
        highlightedItemValue ??
          (autoHighlightsFirstRow ? (resultRows.itemValues[0] ?? null) : null),
      );
      if (highlightedItem?.kind === "action" && highlightedItem.pin) {
        event.preventDefault();
        event.stopPropagation();
        highlightedItem.pin.toggle();
        return;
      }
    }
    // Global new-thread handlers ignore shortcuts while the palette is open.
    const isJump = threadJumpIndexFromCommand(command ?? "") !== null;
    const isNewThread =
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      (command === "chat.new" ||
        command === "chat.newLocal" ||
        command === "chat.newWithoutProject");
    const matchingItem =
      isJump || isNewThread
        ? navigableGroups
            // A setting row only shows its keybinding; pressing those keys never opens the setting.
            .flatMap((group) => (group.value === "settings-search" ? [] : group.items))
            .find((item) => item.shortcutCommand === command)
        : undefined;
    if (isJump || matchingItem) {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      event.stopPropagation();
      if (matchingItem) {
        executeItem(matchingItem);
      }
      return;
    }
    if (command === "thread.copyReference") {
      event.preventDefault();
      event.stopPropagation();
      if (activeThreadReferenceCopyTarget === null) return;
      setOpen(false);
      void copyActiveThreadReference();
      return;
    }
    // ChatView ignores shortcuts while the palette is open, so intercept find here.
    if (command === "chat.find" && activeThreadKey !== null && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      if (supportsThreadFind) openThreadFind(activeThreadKey);
      else
        toastManager.add({
          id: "thread-find-unavailable",
          title: "Thread search is unavailable on this server.",
          description: "Update the server to enable it.",
        });
      return;
    }

    if (addProjectCloneFlow?.step === "repository" && event.key === "Enter") {
      event.preventDefault();
      void submitAddProjectCloneFlow();
      return;
    }

    if (
      newProjectFlow !== null &&
      event.key === "Enter" &&
      (!hasHighlightedNewProjectItem || isPrimaryModifierPressed(event)) &&
      // Enter that confirms an IME composition is part of typing the name.
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      // Base UI would otherwise also click the highlighted row.
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      void submitNewProject();
      return;
    }

    const shouldSubmitBrowsePath =
      canSubmitBrowsePath &&
      event.key === "Enter" &&
      (!hasHighlightedBrowseItem || isPrimaryModifierPressed(event)) &&
      // Enter adds a folder that exists; a missing one is created only from its explicit row.
      (isCloneDestinationStep || browseAddablePath !== null);

    if (shouldSubmitBrowsePath) {
      event.preventDefault();
      if (isCloneDestinationStep) {
        void submitAddProjectCloneFlow(resolvedAddProjectPath);
      } else if (browseAddablePath !== null) {
        void handleAddProject(browseAddablePath);
      }
      return;
    }

    // A typed path that does not exist is never created from Enter alone; it is an explicit row.
    if (
      isBrowsing &&
      !isCloneDestinationStep &&
      event.key === "Enter" &&
      !hasHighlightedBrowseItem &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      const closestPath = exactBrowseEntry?.fullPath ?? visibleBrowseEntries[0]?.fullPath ?? null;
      const closestItem =
        closestPath === null
          ? null
          : findHighlightedCommandPaletteItem(displayedGroups, `browse:${closestPath}`);
      if (closestItem !== null) executeItem(closestItem);
      return;
    }

    if (event.key === "Backspace" && query === "" && isSubmenu) {
      event.preventDefault();
      popView();
      return;
    }

    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;

    if (event.key === "Tab" && isBrowsing && !relativePathNeedsActiveProject) {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      if (highlightedItemValue === "browse:up") {
        void browseUp();
        return;
      }
      const highlightedEntry = visibleBrowseEntries.find(
        (entry) => `browse:${entry.fullPath}` === highlightedItemValue,
      );
      const completion = highlightedEntry
        ? { name: highlightedEntry.name, isComplete: true }
        : getFilesystemBrowseTabCompletion(visibleBrowseEntries, browsePath.filterQuery);
      if (completion?.isComplete) {
        void browseTo(completion.name);
      } else if (completion && !pinnedCloneDirectoryName) {
        setHighlightedItemValue(null);
        setQuery(`${getBrowseDirectoryPath(query)}${completion.name}`);
      }
      return;
    }

    const firstItemValue = autoHighlightsFirstRow ? resultRows.itemValues[0] : undefined;
    if (
      event.key === "ArrowDown" &&
      highlightClearedRef.current &&
      firstItemValue &&
      !event.nativeEvent.isComposing
    ) {
      (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      event.preventDefault();
      highlightClearedRef.current = false;
      setHighlightedItemValue(firstItemValue);
      scrollCommandPaletteRowIntoView(
        resultListRef.current,
        resultRows.rowIndexByItemIndex[0] ?? 0,
      );
      return;
    }

    // Virtualization may unmount the highlighted row; handle Enter directly instead of Base UI's click.
    if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      const highlightedItem = findHighlightedCommandPaletteItem(
        navigableGroups,
        highlightedItemValue ?? firstItemValue ?? null,
      );
      if (highlightedItem) {
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        event.preventDefault();
        event.stopPropagation();
        executeItem(highlightedItem);
      }
    }
  }

  function executeItem(item: CommandPaletteActionItem | CommandPaletteSubmenuItem): void {
    if (item.disabled) {
      return;
    }

    if (item.kind === "submenu") {
      pushPaletteView(item);
      return;
    }

    if (!item.keepOpen) {
      setOpen(false);
    }

    void item.run().catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to run command",
          description: error instanceof Error ? error.message : "An unexpected error occurred.",
        }),
      );
    });
  }

  const handleOpenProjectFromFileManager = async () => {
    if (!canOpenProjectFromFileManager || isPickingProjectFolder) {
      return;
    }
    const api = readLocalApi();
    if (!api) {
      return;
    }

    setIsPickingProjectFolder(true);
    let pickedPath: string | null = null;
    let desktopWslState: DesktopWslState | null = null;
    try {
      desktopWslState =
        browseEnvironmentId === primaryEnvironmentId && browseEnvironmentPlatform === "Linux"
          ? ((await window.hostBridge?.getWslState().catch(() => null)) ?? null)
          : null;
      // WSL-only primaries need their pool id from desktop settings; the native picker converts WSL UNC
      // paths.
      const pickerTargetEnvironmentId = resolveProjectPickerTarget({
        browseEnvironmentId,
        primaryEnvironmentId,
        desktopInstanceId: browseDesktopInstanceId,
        wslConfiguration: desktopWslState,
      });
      const pickerOptions = {
        ...(fileManagerInitialPath ? { initialPath: fileManagerInitialPath } : {}),
        ...(pickerTargetEnvironmentId ? { targetEnvironmentId: pickerTargetEnvironmentId } : {}),
      };
      pickedPath = await api.dialogs.pickFolder(
        Object.keys(pickerOptions).length > 0 ? pickerOptions : undefined,
      );
    } catch (cause) {
      setIsPickingProjectFolder(false);
      toastManager.add({
        type: "error",
        title: "Could not open the folder picker",
        description: cause instanceof Error ? cause.message : "The system dialog failed to open.",
      });
      return;
    }
    setIsPickingProjectFolder(false);
    if (!pickedPath) {
      return;
    }
    if (parseWslUncPath(pickedPath)) {
      if (desktopWslState === null) {
        desktopWslState = (await window.hostBridge?.getWslState().catch(() => null)) ?? null;
      }
      let primaryRunningDistro: string | null = null;
      try {
        primaryRunningDistro =
          window.hostBridge
            ?.getLocalEnvironmentBootstraps()
            .find((bootstrap) => bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID)?.runningDistro ??
          null;
      } catch {}
      const selection = resolveWslProjectSelection(
        pickedPath,
        applyWslEnvironmentConfiguration(
          environments.flatMap((environment) => {
            const backendId = desktopLocalBackendId(environment.entry.target);
            if (!backendId) {
              return [];
            }

            const bootstrap = desktopLocalBootstraps.find(
              (candidate) => candidate.httpBaseUrl === environment.displayUrl,
            );
            const runningDistro = bootstrap?.runningDistro ?? null;
            return [{ environmentId: environment.environmentId, backendId, runningDistro }];
          }),
          primaryEnvironmentId,
          desktopWslState ?? null,
          primaryRunningDistro,
        ),
      );
      if (!selection) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not add WSL project",
            description: "Start the matching WSL backend, then choose the folder again.",
          }),
        );
        return;
      }
      await handleAddProjectForEnvironment({
        environmentId: selection.environmentId,
        rawCwd: selection.linuxPath,
        platform: "Linux",
        currentProjectCwd: null,
      });
      return;
    }
    await handleAddProject(pickedPath);
  };

  const inputAccessory =
    newProjectFlow !== null ? (
      <CommandPaletteSubmitButton
        label={isCreatingNewProject ? "Creating" : "Create"}
        shortcutLabel={createShortcutLabel}
        ariaLabel={`Create (${createShortcutLabel})`}
        tooltip={`Create (${createShortcutLabel})`}
        disabled={!canSubmitNewProject}
        onSubmit={() => {
          void submitNewProject();
        }}
      />
    ) : addProjectCloneFlow?.step === "repository" ? (
      <CommandPaletteSubmitButton
        label={isRemoteProjectPending ? "Working" : remoteProjectButtonLabel}
        shortcutLabel="Enter"
        ariaLabel={`${remoteProjectButtonLabel ?? "Continue"} (Enter)`}
        tooltip={`${remoteProjectButtonLabel ?? "Continue"} (Enter)`}
        disabled={!canSubmitRemoteProjectFlow}
        onSubmit={() => {
          void submitAddProjectCloneFlow();
        }}
      />
    ) : isBrowsing ? (
      <CommandPaletteSubmitButton
        label={isCloneDestinationStep && isRemoteProjectPending ? "Cloning" : submitActionLabel}
        shortcutLabel={addShortcutLabel}
        ariaLabel={`${submitActionLabel} (${addShortcutLabel})`}
        tooltip={
          isCloneDestinationStep && !canCloneProject
            ? "This connection needs permission to write source control and add projects."
            : canCreateProject
              ? `${submitActionLabel} (${addShortcutLabel})`
              : "This connection cannot add projects."
        }
        disabled={
          !canCreateProject ||
          !canCreateProjectInEnvironment(browseEnvironment?.connection.phase) ||
          relativePathNeedsActiveProject ||
          (isCloneDestinationStep
            ? !canCloneProject || isRemoteProjectPending
            : browseAddablePath === null)
        }
        onSubmit={() => {
          if (relativePathNeedsActiveProject) {
            return;
          }
          if (isCloneDestinationStep) {
            void submitAddProjectCloneFlow(resolvedAddProjectPath);
          } else if (browseAddablePath !== null) {
            void handleAddProject(browseAddablePath);
          }
        }}
      />
    ) : null;

  const footerActionLabel =
    newProjectFlow !== null
      ? highlightedItemValue === null
        ? "Create"
        : highlightedItemValue === newProjectPublishToggleValue
          ? "Toggle"
          : "Select"
      : addProjectCloneFlow?.step === "repository"
        ? (remoteProjectButtonLabel ?? "Continue")
        : isBrowsing
          ? !canSubmitBrowsePath ||
            hasHighlightedBrowseItem ||
            (!isCloneDestinationStep && browseAddablePath === null)
            ? "Select"
            : undefined
          : "Open";

  const linkedFooter =
    linkedSearch.isSearching || linkedSearch.failed.length > 0 ? (
      <LinkedSearchStatus
        searchingLabels={
          linkedSearch.isSearching
            ? linkedSearch.machines
                .filter((machine) => machine.status === "searching")
                .map((machine) => machine.label)
            : []
        }
        failed={linkedSearch.failed.map(({ label, status }) => ({ label, status }))}
        onRetry={linkedSearch.retry}
      />
    ) : null;
  const footerTrailing = canOpenProjectFromFileManager ? (
    <CommandFooterAction
      disabled={isPickingProjectFolder}
      onClick={() => {
        void handleOpenProjectFromFileManager();
      }}
    >
      {`Open in ${fileManagerName}`}
    </CommandFooterAction>
  ) : linkedFooter !== null ? (
    linkedFooter
  ) : isThreadSearchPending && !isLinkedThreadSearch && !isBrowsing ? (
    // In the footer, so the list keeps its height while message results may
    // still arrive below it.
    <span className="text-muted-foreground text-xs">Searching messages…</span>
  ) : null;

  const emptyStateMessage = commandPaletteEmptyStateMessage({
    isBrowsing,
    relativePathNeedsActiveProject,
    isThreadSearchPending,
    linkedMachinesSearching: linkedSearch.isSearching,
    linkedMachinesFailed: linkedSearch.failed.length > 0,
  });
  const addProjectFolderEmptyMessage = (() => {
    if (!isAddProjectBrowseView) return undefined;
    if (isAddProjectNameSearch) {
      if (addProjectFolderSearchError !== null) return "";
      if (isAddProjectFolderSearchPending) return "";
      return `No folders match "${addProjectNameQuery}".`;
    }
    if (isAddProjectPlaces) {
      if (addProjectFolderSearchQuery.isPending && addProjectFolderSearch === null) {
        return "Looking for places to start…";
      }
      return "No places to start. Type a folder name or path.";
    }
    return undefined;
  })();
  const addProjectResultEmptyStateMessage = addProjectFolderEmptyMessage ?? emptyStateMessage;

  // Browsing mode edits the query in place; swapping the view would remount the
  // input and drop its caret and focus mid-edit.
  const viewKey = `${viewStack.length}-${browseGeneration}-${newProjectFlow ? "new-project" : (addProjectCloneFlow?.step ?? "none")}`;

  const linkedAddEnvironmentDialog =
    linkedAddEnvironmentHost === null ? null : (
      <AddEnvironmentDialog
        open
        initialHost={linkedAddEnvironmentHost}
        routeTarget={null}
        error={linkedAddEnvironmentError}
        savedEnvironments={environments}
        onOpenChange={(open) => {
          if (open) return;
          setLinkedAddEnvironmentHost(null);
          setLinkedAddEnvironmentError(null);
        }}
        onErrorChange={setLinkedAddEnvironmentError}
      />
    );

  return (
    <>
      {linkedAddEnvironmentDialog}
      <Swap swapKey={viewKey}>
        <CommandPaletteContent
          aria-label="Command palette"
          autoHighlight={autoHighlightsFirstRow ? "always" : false}
          footerActionLabel={footerActionLabel}
          footerTrailing={footerTrailing}
          inputAccessory={inputAccessory}
          inputEndAddon={inputAccessory === null ? <Kbd>Esc</Kbd> : undefined}
          inputProps={{
            className: hasHighlightedNewProjectItem
              ? "*:data-[slot=autocomplete-input]:pe-38!"
              : addProjectCloneFlow?.step === "repository" || newProjectFlow !== null
                ? "*:data-[slot=autocomplete-input]:pe-32!"
                : isBrowsing
                  ? browseInputEndPaddingClass({
                      willCreateProjectPath,
                      hasHighlightedBrowseItem,
                    })
                  : undefined,
            placeholder: inputPlaceholder,
            ...(isSubmenu
              ? {
                  startAddon: (
                    <button
                      type="button"
                      className="flex cursor-pointer items-center"
                      aria-label="Back"
                      onClick={popView}
                    >
                      <ArrowLeftIcon />
                    </button>
                  ),
                }
              : isBrowsing
                ? { startAddon: <FolderPlusIcon /> }
                : {}),
            onKeyDown: handleKeyDown,
          }}
          mode="none"
          items={resultRows.itemValues}
          virtualized
          onItemHighlighted={(value, eventDetails) => {
            if (eventDetails.reason === "none" && highlightClearedRef.current) return;
            highlightClearedRef.current = false;
            setHighlightedItemValue(typeof value === "string" ? value : null);
            const rowIndex = resultRows.rowIndexByItemIndex[eventDetails.index];
            if (
              eventDetails.reason === "keyboard" &&
              rowIndex !== undefined &&
              rowIndex < listRows.length
            ) {
              scrollCommandPaletteRowIntoView(resultListRef.current, rowIndex);
            }
          }}
          onValueChange={handleQueryChange}
          showBackHint={isSubmenu}
          value={query}
        >
          {newProjectPathPreview !== null ? (
            <NewProjectSummary
              name={newProjectName}
              pathPreview={newProjectPathPreview}
              projectsRoot={newProjectsRoot}
              environmentLabel={newProjectEnvironmentLabel}
            />
          ) : null}
          {addProjectCloneFlow?.step === "confirm" ? (
            <RemoteRepositorySummary
              source={addProjectCloneFlow.source}
              title={
                addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.repositoryInput
              }
              description={addProjectCloneFlow.repository?.url ?? addProjectCloneFlow.remoteUrl}
            />
          ) : null}
          {isAddProjectBrowseView && !relativePathNeedsActiveProject ? (
            <CommandScopeBar
              title={
                isBrowsing
                  ? "Folders in"
                  : isAddProjectNameSearch
                    ? "Searching folders near your projects and in"
                    : "Start in a folder, or type a name to search"
              }
              {...(isBrowsing || isAddProjectNameSearch
                ? { path: isBrowsing ? browseDirectoryPath : addProjectBaseDirectory || "Home" }
                : {})}
              actionLabel="Change base folder"
              onAction={() => {
                setOpen(false);
                void navigate({ to: "/settings/threads", hash: "add-project-starts-in" });
              }}
            />
          ) : null}
          {addProjectFolderSearchError !== null ? (
            <CommandStatus role="alert">{addProjectFolderSearchError}</CommandStatus>
          ) : isAddProjectFolderSearchPending ? (
            <CommandStatus>Searching folders…</CommandStatus>
          ) : null}
          {browseAccessError ? (
            <div role="alert" className="px-4 py-3 text-sm text-muted-foreground">
              {browseAccessError}
            </div>
          ) : isBrowsePending && browseResult === null ? (
            <div role="status" className="px-4 py-3 text-sm text-muted-foreground">
              Loading folders...
            </div>
          ) : null}
          <CommandPaletteVirtualizedResults
            rows={listRows}
            listRef={resultListRef}
            highlightedItemValue={highlightedItemValue}
            isActionsOnly={isActionsOnly}
            keybindings={keybindings}
            onExecuteItem={executeItem}
            {...(addProjectCloneFlow?.step === "repository"
              ? {
                  emptyStateMessage:
                    addProjectCloneFlow.source === "url"
                      ? "Enter a Git clone URL and press Enter to continue."
                      : "Enter a repository path and press Enter to look it up.",
                }
              : addProjectCloneFlow?.step === "confirm"
                ? { emptyStateMessage: "Choose a destination path and press Enter to clone." }
                : fixedItems.length > 0
                  ? {
                      emptyStateMessage:
                        deferredQuery.trim().length > 0
                          ? `No project matches "${deferredQuery.trim()}".`
                          : "No projects yet.",
                    }
                  : addProjectResultEmptyStateMessage === undefined
                    ? {}
                    : { emptyStateMessage: addProjectResultEmptyStateMessage })}
          />
          {fixedItems.length > 0 ? (
            <CommandPaletteFixedRows
              items={fixedItems}
              startIndex={fixedItemStartIndex}
              // With no project row, Enter runs the first fixed row, so it shows as selected.
              highlightedItemValue={
                highlightedItemValue ?? (listRows.length === 0 ? fixedItems[0]!.value : null)
              }
              keybindings={keybindings}
              onExecuteItem={executeItem}
            />
          ) : null}
        </CommandPaletteContent>
      </Swap>
    </>
  );
}
