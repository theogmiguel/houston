import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@houston-app/client-runtime/state/runtime";
import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import { squashAtomCommandFailure } from "@houston-app/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { effectiveSnoozed } from "@houston-app/client-runtime/state/thread-settled";
import { useNavigate, useRouter, useLocation } from "@tanstack/react-router";
import { projectKeyOf } from "@houston-app/shared/projectKey";
import {
  ChevronRightIcon,
  EyeOffIcon,
  FolderPlusIcon,
  SquarePenIcon,
  MoreHorizontalIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { type EnvironmentId, ThreadId } from "@houston-app/contracts";

import { openThreadInLayout } from "../../threads/openThreadInLayout";
import { useComposerDraftStore } from "../../composerDraftStore";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { requestConfirmDialog } from "../../confirmDialog";
import { openAddProjectDialog } from "../AddProjectDialog";
import { requestCustomSnooze } from "../CustomSnoozeDialog";
import { isDesktopHost } from "../../env";
import {
  DEFAULT_SIDEBAR_GRID_THREAD_SORT_ORDER,
  type SidebarGridThreadSortOrder,
} from "@houston-app/contracts/settings";
import {
  selectFocusedLayoutGhostId,
  selectFocusedTab,
  workspaceIconKey,
  type LayoutWorkspace,
} from "../../layout/layoutModel";
import { chatTargetThreadRef } from "../../layout/layoutThreadRef";
import { runInNewLayoutTab, useLayoutStore } from "../../layout/layoutStore";
import {
  applyOptimisticMemberships,
  threadRefOfMembershipKey as threadRefOfKey,
  useThreadMembershipStore,
  type ThreadMembershipEntry,
} from "../../layout/threadMembership";
import {
  deleteLayoutWorkspaceAction,
  hideLayoutWorkspaceAction,
  setLayoutWorkspaceIconAction,
  pinLayoutWorkspaceAction,
  renameLayoutWorkspaceAction,
  reorderLayoutWorkspaceAction,
} from "../../layout/layoutWorkspaceActions";
import { WORKSPACE_NAME_MAX_CHARS } from "../../layout/layoutWorkspaces";
import {
  finishNewWorkspaceNaming,
  startNewWorkspaceAction,
  undoNewWorkspace,
  useNewWorkspaceNamingStore,
} from "../../layout/newWorkspaceNaming";
import { useLayoutTabLabel } from "../../layout/useLayoutTabLabel";
import { nextRailTargetIndex } from "../../threads/rail";
import {
  isTabDragSource,
  useThreadDragSource,
  type ThreadDragPoint,
  type ThreadDragSource,
  type ThreadDropTarget,
  useThreadDragState,
  useThreadDropTarget,
  useThreadDropZone,
  type WorkspaceDragSource,
} from "../../threads/threadDrag";
import {
  NEW_WORKSPACE_DROP,
  WORKSPACE_SPRING_LOAD_MS,
  resolveWorkspaceDrop,
} from "../../threads/workspaceDrop";
import { moveTabToWorkspaceDrop } from "../../layout/workspaceTabDrop";
import { SidebarNewWorkspaceDropZone } from "./SidebarNewWorkspaceDropZone";
import { useDragAutoScroll } from "./useDragAutoScroll";
import {
  attentionCardsForWorkspaces,
  clearThreadSelection,
  nextAttentionCard,
  partitionShelfThreads,
  resolveThreadRowState,
  runningSubagentsByParentThread,
  subagentParentKey,
  updateThreadSelection,
  type ThreadSelection,
} from "../../threads/sidebarModel";
import { closedAgeLabel } from "../../threads/statusWord";
import {
  activeMachineFilterId,
  activeProjectFilterKeys,
  applyMachineFilter,
  applyProjectFilter,
  buildSidebarMachines,
  groupContainsWorkspace,
  orderSidebarProjectGroups,
} from "../../threads/projectFilter";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import {
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { ProjectFilterContext, ProjectFilterPicker } from "./ProjectFilterPicker";
import { jumpHintLabels } from "../../threads/jumpHints";
import { useRevealOpenThread } from "../../threads/useRevealOpenThread";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { useHeldShortcutModifiers } from "../../shortcutModifierState";
import { reportFailure } from "./reportFailure";
import { ThreadBulkMenuContext, useBulkThreadMenu } from "./useBulkThreadMenu";
import { ThreadJumpHintContext } from "./threadJumpHints";
import { SidebarShelves } from "./SidebarShelves";
import { readLocalApi } from "../../localApi";
import { useIsPhone } from "../../mobile/usePhone";
import { ThreadContextDragGhost } from "../chat/ThreadContextDragGhost";
import { RowActionSweepContext, type RowActionSweep } from "./rowActionSweepContext";
import { beginRowActionSweep } from "../../threads/rowActionSweep";
import { COLLAPSED_WORKSPACES_STORAGE_KEY, useCollapsedKeys } from "./sidebarCollapse";
import { hiddenWorkspaceIdFromAction, workspaceHeadingMenuItems } from "./workspaceHeadingMenu";
import {
  buildSidebarWorkspaceSections,
  createSidebarRowOrderMemory,
  slotUnderSort,
  type SidebarWorkspaceSection,
} from "./sidebarWorkspaceSections";
import { dragSourceThreadKey, resolveRailTarget } from "./railTarget";
import {
  RAIL_ROW_ATTRIBUTE,
  RAIL_ROW_PINNED_ATTRIBUTE,
  planRailDrop,
  railItemsWithGap,
} from "../../threads/railDrop";
import { isLifted, liftedCardHeight } from "../../threads/dragLift";
import { useListFlip } from "../../motion/listFlip";
import {
  moveThreadToWorkspaceWithFeedback,
  reorderThreadsWithFeedback,
  type RailPlacement,
} from "./workspaceMoveFeedback";
import { planForeignThreadAssignments } from "./foreignThreadMembership";
import { assignThreadWorkspace } from "../../layout/threadWorkspaceCommands";
import { layoutEnvironmentId } from "../../layout/layoutSyncRuntime";
import {
  deleteWorkspaceThreads,
  planWorkspaceDeletion,
  workspaceDeletionMessage,
} from "./workspaceDeletion";
import { SidebarWorkflowNeeds } from "../workflows/SidebarWorkflowNeeds";
import { openWorkflowRun } from "../workflows/workflowRunOpen";
import { type EnvironmentWorkflowNeed, useWorkflowNeeds } from "../../state/workflows";
import { useNeedsYouAnswer } from "./needsYouAnswer";
import type { NeedsYouEntry } from "./needsYouSection";
import { buildNeedsYouEntries, isNeedsYouThread } from "./needsYouSection";
import {
  WORKSPACE_GAP_ATTRIBUTE,
  WORKSPACE_PINNED_ATTRIBUTE,
  WORKSPACE_REORDER_ATTRIBUTE,
  useWorkspaceReorderDrag,
  type WorkspaceReorderDrag,
} from "./workspaceReorderDrag";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { registerSettleAndAdvance } from "../../settleAndAdvance";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useT } from "~/i18n/useT";
import {
  useNewThreadHandler,
  resolveWorkspaceNewThreadTarget,
  type NewThreadHandler,
} from "../../hooks/useHandleNewThread";
import { resolveThreadActionProjectRef } from "../../lib/chatThreadActions";
import {
  resolveShortcutCommand,
  shouldShowThreadJumpHintsForModifiers,
  shortcutLabelForCommand,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { isPreviewFocused } from "../../lib/previewFocus";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { cn } from "../../lib/utils";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { AnimatedHeight } from "../AnimatedHeight";
import { isAppModalPage } from "./mainAppLocation";
import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";
import { openCommandPalette } from "../../commandPaletteBus";
import { SidebarRailNav } from "./SidebarRailNav";
import type { SidebarProviderEntry } from "./SidebarProviderStack";
import { EMPTY_PROVIDER_ENTRIES, sidebarProviderEntriesAtom } from "./sidebarProviderEntries";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS, useSnoozeWakeClock } from "../Sidebar.logic";
import { resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { NeedsYouAnswerBlock } from "../ui/needs-you-answer";
import { needsYouAnswerKey } from "../ui/needs-you-answer-model";
import { SidebarContent, SidebarHeader, useSidebar, useSidebarVisibility } from "../ui/sidebar";
import { ThreadCard, HighlightedText } from "./ThreadCard";
import { WorkspaceBranch, WorkspaceIconGlyph } from "../ui/workspace-icon";
import { requestWorkspaceIcon } from "./workspaceIconRequest";
import type { ThreadActionMenuWorkspaceInput } from "../../hooks/useThreadActionMenu";
import {
  SIDEBAR_EMPTY_ACTION_CLS,
  SIDEBAR_GROUP_ACTION_CLS,
  SIDEBAR_GROUP_CHEVRON_BUTTON_CLS,
  SIDEBAR_GROUP_CHEVRON_CLS,
  SIDEBAR_GROUP_CHEVRON_EXPANDED_CLS,
  SIDEBAR_GROUP_COUNT_CLS,
  SIDEBAR_GROUP_EDITOR_CLS,
  SIDEBAR_GROUP_EDITOR_LINE_CLS,
  SIDEBAR_GROUP_HEADING_CLS,
  SIDEBAR_GROUP_HEADING_ROW_EDITING_CLS,
  SIDEBAR_GROUP_RENAME_MESSAGE_CLS,
  SIDEBAR_GROUP_CLOSED_CLS,
  SIDEBAR_GROUP_GAP_CLS,
  SIDEBAR_GROUP_HEADING_ROW_CLS,
  SIDEBAR_GROUP_LABEL_BUTTON_CLS,
  SIDEBAR_EMPTY_DROP_CLS,
  SIDEBAR_EMPTY_DROP_TARGET_CLS,
  SIDEBAR_NEEDS_YOU_DOT_CLS,
  SIDEBAR_NEEDS_YOU_HEADING_CLS,
  SIDEBAR_NEEDS_YOU_HEADING_GLYPH_CLS,
  SIDEBAR_NEEDS_YOU_SECTION_CLS,
  SIDEBAR_ROW_ACTIONS_CLS,
  SIDEBAR_ROW_TRAILING_CLS,
  SIDEBAR_SECTION_ACTION_CLS,
  SIDEBAR_TOOLBAR_ACTION_CLS,
  SidebarOptionsMenu,
  SidebarSectionHeaderRow,
  SIDEBAR_GROUP_THREADS_CLS,
  sidebarGroupNameCls,
  type SidebarMenuOptions,
} from "../ui/sidebar-sections";
import {
  hasInlineEditMessage,
  InlineEditInput,
  InlineEditMessage,
  useInlineEdit,
} from "../ui/inline-edit-field";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  SidebarContentResults,
  SidebarNoSearchResults,
  SidebarSearchHighlightContext,
  type ContentResult,
} from "./sidebarSearchResults";
import {
  clampSearchHighlight,
  contentOnlyMatches,
  moveSearchHighlight,
  orderSearchResults,
} from "../../threads/sidebarSearch";
import { shelfReturnAction } from "../../threads/shelfReturn";
import { olderSettledScopesForProjects } from "../../threads/olderSettledScopes";
import { useThreadSearch } from "../../state/queries";
import { findForMessageMatch, openThreadFindOnQuery } from "../chat/threadFindStore";
import { parseThreadRoutePathname } from "../../threadRoutes";

const SidebarRowLayoutDialog = lazy(() =>
  import("../settings/SidebarRowLayoutDialog").then((module) => ({
    default: module.SidebarRowLayoutDialog,
  })),
);
// A run no thread started opens over the sidebar only when someone opens it, so its dialog loads then.
const WorkflowRunDialog = lazy(() =>
  import("../workflows/WorkflowRunDialog").then((module) => ({
    default: module.WorkflowRunDialog,
  })),
);

type DraggedThread = WorkspaceDragSource;

function explain(title: string, description: string): void {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

/** The rail's stable key for a thread, environment-scoped. */
function threadKeyOf(thread: { environmentId: string; id: string }): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId as never, thread.id as never));
}

export function ThreadSidebar({
  isPage = false,
}: {
  /** The rail stands alone as a page, without the controls of the docked column. */
  isPage?: boolean;
} = {}) {
  const t = useT();
  const allProjects = useProjects();
  const threads = useQuietThreadShells();
  const projectGroups = useSidebarProjectGroups();
  const openProjectGroups = orderSidebarProjectGroups(projectGroups);
  const storedFilterKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setStoredFilterKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const storedMachineId = useUiStateStore((store) => store.sidebarMachineScopeId);
  const setStoredMachineId = useUiStateStore((store) => store.setSidebarMachineScopeId);
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const machines = buildSidebarMachines({
    connectedEnvironmentIds,
    labelOf: (environmentId) =>
      environments.find((environment) => environment.environmentId === environmentId)?.label ??
      null,
    primaryEnvironmentId,
  });
  // One machine has nothing to filter by, so a stored choice only applies while several are connected.
  const machineId = machines.length > 1 ? activeMachineFilterId(machines, storedMachineId) : null;
  const machineProjectGroups = applyMachineFilter(openProjectGroups, machineId);
  const filterKeys = activeProjectFilterKeys(machineProjectGroups, storedFilterKeys);
  const orderedProjectGroups = applyProjectFilter(machineProjectGroups, filterKeys);
  const projects = orderedProjectGroups.flatMap((group) =>
    group.memberProjects.flatMap((member) => {
      const project = allProjects.find(
        (candidate) =>
          candidate.environmentId === member.environmentId && candidate.id === member.id,
      );
      return project === undefined || project.archivedAt != null ? [] : [project];
    }),
  );
  const layout = useLayoutStore((store) => store.layout);
  const memberships = useThreadMembershipStore((store) => store);
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const threadSort = useClientSettings((settings) => settings.sidebarGridThreadSortOrder);
  const isPhone = useIsPhone();
  const showNeedsYouChoice = useClientSettings((settings) => settings.sidebarShowNeedsYou);
  // Unset follows the device: the phone home shows Needs you, the desktop rail does not.
  const showNeedsYou = showNeedsYouChoice ?? isPhone;
  const sidebarOptions: SidebarMenuOptions = {
    threadSort,
    showNeedsYou,
  };
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const sidebarVisible = useSidebarVisibility();
  const { isMobile: sidebarIsDrawer, setOpenMobile: setSidebarDrawerOpen } = useSidebar();
  // The rail mounts when the drawer opens, so only a change of page closes it, never the mount.
  const drawerPathnameRef = useRef(pathname);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- the route is external state; the drawer must follow a navigation made from anywhere (row, shortcut, link)
  useEffect(() => {
    if (drawerPathnameRef.current === pathname) return;
    drawerPathnameRef.current = pathname;
    if (sidebarIsDrawer) setSidebarDrawerOpen(false);
  }, [pathname, sidebarIsDrawer, setSidebarDrawerOpen]);
  const nowMinute = useNowMinute();
  const wakeClock = useSnoozeWakeClock(threads);
  const nowIso = new Date(wakeClock).toISOString();

  // Null until first opened; it then stays mounted so closing can animate.
  const [rowLayoutOpen, setRowLayoutOpen] = useState<boolean | null>(null);
  const [search, setSearch] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [selection, setSelection] = useState<ThreadSelection>(clearThreadSelection);
  const namingWorkspaceId = useNewWorkspaceNamingStore((state) => state.workspaceId);
  const [rowOrder] = useState(createSidebarRowOrderMemory);
  const collapsedWorkspaces = useCollapsedKeys(COLLAPSED_WORKSPACES_STORAGE_KEY);
  const dragging = useThreadDragSource();
  const closedShelfIsDropTarget = useThreadDropTarget()?.kind === "closed";
  const railRef = useRef<HTMLDivElement | null>(null);
  useDragAutoScroll(railRef);

  const actions = useThreadActions();
  const latestNewThread = useNewThreadHandler();
  // Rows keep their first handler closures, so the rail re-points them at current state.
  const handleNewThread = useStableCallback(latestNewThread);
  // Each foreign thread is asked for once; a refused ask is retried on the next load, not in a loop.
  const askedForeignThreads = useRef(new Set<string>());
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- threads of other environments are hosted outside the layout server, so the window reports their workspace to it
  useEffect(() => {
    const pending = planForeignThreadAssignments({
      threads,
      memberships,
      layout,
      layoutEnvironmentId: layoutEnvironmentId(),
    }).filter(
      (entry) => !askedForeignThreads.current.has(`${entry.environmentId}:${entry.threadId}`),
    );
    for (const entry of pending) {
      askedForeignThreads.current.add(`${entry.environmentId}:${entry.threadId}`);
      void assignThreadWorkspace(entry, entry.workspaceId).catch(() => {
        askedForeignThreads.current.delete(`${entry.environmentId}:${entry.threadId}`);
      });
    }
  }, [threads, memberships, layout]);
  const deleteWorkspaceAndThreads = useStableCallback(async (section: SidebarWorkspaceSection) => {
    const plan = planWorkspaceDeletion({
      workspaceId: section.workspaceId,
      memberships,
      threads,
      nowIso,
    });
    // An empty workspace has nothing to lose, so it goes without asking.
    if (plan.threads.length > 0) {
      const confirmed =
        (await requestConfirmDialog(workspaceDeletionMessage(section.name, plan), {
          variant: "destructive",
          confirmLabel: t("Delete workspace"),
        })) ?? false;
      if (!confirmed) return;
      const failure = await deleteWorkspaceThreads({
        workspaceName: section.name,
        plan,
        deleteThread: async (thread, deletedThreadKeys) => {
          const result = await actions.deleteThread(
            scopeThreadRef(thread.environmentId, thread.id),
            {
              deletedThreadKeys,
            },
          );
          if (result === null || result._tag === "Success") return null;
          const error = squashAtomCommandFailure(result);
          return error instanceof Error ? error.message : String(error);
        },
      });
      if (failure !== null) {
        explain(t("Could not delete workspace"), failure);
        return;
      }
    }
    const refusal = deleteLayoutWorkspaceAction(
      section.workspaceId,
      new Set(plan.threads.map(threadKeyOf)),
    );
    if (refusal !== null) explain(t("Could not delete workspace"), refusal);
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });

  const openThread = useStableCallback(
    (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) => {
      // Opening a thread ends a multi-selection; its rows may be on other panes now.
      if (selection.selectedThreadKeys.size > 0) setSelection(clearThreadSelection());
      void openThreadInLayout(
        {
          navigate: (options) => navigate(options),
          pathname: () => router.state.location.pathname,
        },
        scopeThreadRef(thread.environmentId, thread.id),
      );
    },
  );

  // A row click on the thread its focused ghost tab already shows says "this one": keep the tab.
  const openThreadFromRow = useStableCallback(
    (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) => {
      const store = useLayoutStore.getState();
      const ghostId = selectFocusedLayoutGhostId(store.layout, {
        kind: "chat",
        target: { kind: "server", threadRef: scopeThreadRef(thread.environmentId, thread.id) },
      });
      if (ghostId !== null) store.keepTab(ghostId);
      openThread(thread);
    },
  );

  const environmentMachines = useEnvironmentMachines();
  // A selection made under one filter can hold threads the next filter hides.
  const changeProjectFilter = useStableCallback((keys: string[]) => {
    setSelection(clearThreadSelection());
    setStoredFilterKeys(keys);
  });
  // Choosing a machine drops the project choices that have no project on it.
  const changeMachineFilter = useStableCallback((environmentId: EnvironmentId | null) => {
    setSelection(clearThreadSelection());
    setStoredMachineId(environmentId);
    setStoredFilterKeys(
      activeProjectFilterKeys(applyMachineFilter(openProjectGroups, environmentId), filterKeys),
    );
  });
  const openProjectSettings = (group: SidebarProjectSnapshot) => {
    void navigate({
      to: "/settings/projects",
      search: { project: group.projectKey, machine: undefined },
    });
  };
  // Read when a row's menu opens; the value is not evaluated while the rail paints.
  const threadProjectFilter = useStableCallback(
    (workspace: { environmentId: string; projectId: string }) => {
      const group = openProjectGroups.find((candidate) =>
        groupContainsWorkspace(candidate, workspace),
      );
      if (group === undefined) return null;
      const isActive = filterKeys.includes(group.projectKey);
      return {
        label: group.displayName,
        isActive,
        onToggle: () => changeProjectFilter(isActive ? [] : [group.projectKey]),
      };
    },
  );

  const threadById = new Map<string, EnvironmentThreadShell>(
    threads.map((thread) => [thread.id, thread] as const),
  );
  const threadOf = useStableCallback((threadId: string) => threadById.get(threadId));
  const railOrder: RailOrder = { sort: threadSort, threadOf };

  // The thread behind the focused tab: its chat, or the thread a surface tab belongs to.
  const focusedContent = selectFocusedTab(layout)?.content;
  const focusedThreadRef =
    focusedContent?.kind === "chat"
      ? chatTargetThreadRef(focusedContent.target)
      : focusedContent?.kind === "surface"
        ? focusedContent.threadRef
        : null;
  const focusedThreadKey = focusedThreadRef === null ? null : scopedThreadKey(focusedThreadRef);
  const focusedShell =
    focusedThreadRef === null ? undefined : threadById.get(focusedThreadRef.threadId);
  const currentFocus = focusedShell === undefined ? null : { threadId: focusedShell.id };
  // A thread opened on its own route (a link, a reload) can have no tab yet; its route names it.
  const routeRef = focusedShell === undefined ? parseThreadRoutePathname(pathname) : null;
  const routeShell = routeRef === null ? undefined : threadById.get(routeRef.threadId);
  const revealShell =
    focusedShell ??
    (routeShell?.environmentId === routeRef?.environmentId ? routeShell : undefined);
  useRevealOpenThread(railRef, revealShell === undefined ? null : threadKeyOf(revealShell));

  const openNewThreadInWorkspace = useStableCallback((workspaceId: string) => {
    const focusedDraftThread =
      focusedContent?.kind === "chat" && focusedContent.target.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(focusedContent.target.draftId)
        : null;
    const target = resolveWorkspaceNewThreadTarget({
      projects: allProjects,
      projectOrder,
      focusedProjectRef: resolveThreadActionProjectRef({
        activeThread: focusedShell,
        activeDraftThread: focusedDraftThread,
        defaultProjectRef: null,
        handleNewThread,
      }),
    });
    if (target.kind === "picker") {
      openCommandPalette({ open: "new-thread-in" });
      return;
    }
    void runInNewLayoutTab(
      async () => {
        const opened = await handleNewThread(target.projectRef);
        if (opened === null) return;
        const targetWorkspace = useLayoutStore
          .getState()
          .layout.workspaces.find((workspace) => workspace.id === workspaceId);
        if (targetWorkspace === undefined) return;
        // A reused empty draft may already have a tab in another workspace; moving it keeps one.
        useLayoutStore
          .getState()
          .placeContent(
            { kind: "chat", target: { kind: "draft", draftId: opened.draftId } },
            { kind: "column", workspaceId, index: targetWorkspace.columns.length },
          );
      },
      { workspaceId },
    );
  });

  // Opening a thread the filter hides (history, a link, the palette) widens the filter once, so
  // the row the user navigated to is on the rail.
  const openProjectKey =
    revealShell === undefined
      ? null
      : projectKeyOf(revealShell.environmentId, revealShell.projectId);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- widens the persisted project filter when navigation lands on a project the filter hides
  useEffect(() => {
    if (openProjectKey === null || (filterKeys.length === 0 && machineId === null)) return;
    const hidden = !orderedProjectGroups.some((group) =>
      group.memberProjectRefs.some(
        (ref) => projectKeyOf(ref.environmentId, ref.projectId) === openProjectKey,
      ),
    );
    // oxlint-disable-next-line react/set-state-in-effect -- the filter is persisted client state that navigation must be able to widen
    if (hidden) {
      changeProjectFilter([]);
      setStoredMachineId(null);
    }
    // Only a change of the open project widens; choosing a filter while a thread is open keeps it.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the filter and project list are read when the open project changes, not on every change of them
  }, [openProjectKey]);

  const projectKeys = new Set(
    projects.map((project) => projectKeyOf(project.environmentId, project.id)),
  );
  // Titles come from every known project, not the filtered subset: a row only shows for a
  // project the filter keeps, and allProjects keeps its identity between shell updates, so
  // the row's title function stays stable and an unchanged workspace does not repaint.
  const projectTitles = new Map(
    allProjects.map((project) => [projectKeyOf(project.environmentId, project.id), project.title]),
  );
  const projectTitleOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId">) =>
    projectTitles.get(projectKeyOf(thread.environmentId, thread.projectId)) ??
    (thread.projectId.length === 0 ? "No project" : thread.projectId);

  const tabLabel = useLayoutTabLabel();
  const resolveWorkspaceTitle = (workspace: LayoutWorkspace) => {
    const lead = workspace.columns[0]?.panes[0]?.tabs[0];
    return lead ? tabLabel(lead).title : null;
  };

  const needsYouEntries = showNeedsYou
    ? buildNeedsYouEntries({ threads, nowIso, projectKeys })
    : [];
  const workflowNeeds = useWorkflowNeeds(
    showNeedsYou ? [...new Set(threads.map((thread) => thread.environmentId))].toSorted() : [],
  );
  const [openedRun, setOpenedRun] = useState<{
    readonly environmentId: EnvironmentId;
    readonly runId: string;
  } | null>(null);
  const needsYouThreadIds = new Set(needsYouEntries.map((entry) => entry.thread.id));

  const query = search.trim();
  const searching = query.length > 0;
  // Everything the rail can reach, whatever it draws now: keyboard traversal, attention and
  // jump hints follow the rows, not the search or the Needs you lift.
  const everything = buildSidebarWorkspaceSections({
    layout,
    memberships,
    threads,
    threadSort,
    nowIso,
    projectKeys,
    resolveWorkspaceTitle,
    rowOrder,
    query: "",
    excludedThreadIds: undefined,
  });
  const { sections, hiddenSections } = buildSidebarWorkspaceSections({
    layout,
    memberships,
    threads,
    threadSort,
    nowIso,
    projectKeys,
    resolveWorkspaceTitle,
    rowOrder,
    query,
    excludedThreadIds: showNeedsYou ? needsYouThreadIds : undefined,
  });

  const workspaceNames = new Map(
    [...everything.sections, ...everything.hiddenSections].map((section) => [
      section.workspaceId,
      section.name,
    ]),
  );
  const railTargets = everything.sections.flatMap((section) =>
    section.threads.map((thread) => ({
      workspaceId: section.workspaceId,
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      threadId: thread.id,
    })),
  );
  const orderedThreadKeys = railTargets.map((target) =>
    scopedThreadKey(scopeThreadRef(target.environmentId, target.threadId as never)),
  );
  // The first nine rows carry their Mod+1..9 label while the modifier is held.
  const jumpHintsVisible = useHeldShortcutModifiers(
    (modifiers) =>
      shouldShowThreadJumpHintsForModifiers(modifiers, keybindings, {
        context: { terminalFocus: isTerminalFocused() },
      }),
    THREAD_JUMP_HINT_SHOW_DELAY_MS,
  );
  const jumpHints = jumpHintsVisible ? jumpHintLabels(orderedThreadKeys, keybindings) : null;
  const openRailTarget = (target: (typeof railTargets)[number]) => {
    const thread = threadById.get(target.threadId);
    if (thread !== undefined) openThread(thread);
  };

  // Hidden workspaces still answer Ctrl .: their threads keep their place.
  const allCards = attentionCardsForWorkspaces(
    [...everything.sections, ...everything.hiddenSections],
    nowIso,
  );

  const removeFromSelection = (threadsToRemove: ReadonlyArray<EnvironmentThreadShell>) => {
    const keys = new Set(threadsToRemove.map(threadKeyOf));
    setSelection((current) => ({
      selectedThreadKeys: new Set([...current.selectedThreadKeys].filter((key) => !keys.has(key))),
      anchorThreadKey:
        current.anchorThreadKey !== null && keys.has(current.anchorThreadKey)
          ? null
          : current.anchorThreadKey,
    }));
  };

  const closeThreads = useStableCallback(
    (threadsToClose: ReadonlyArray<EnvironmentThreadShell>) => {
      removeFromSelection(threadsToClose);
      const closedIds = new Set<string>(threadsToClose.map((thread) => thread.id));
      if (currentFocus !== null && closedIds.has(currentFocus.threadId)) {
        // Closing the open thread moves to the next row of its workspace.
        const section = everything.sections.find((candidate) =>
          candidate.threads.some((thread) => thread.id === currentFocus.threadId),
        );
        const next = section?.threads.find((thread) => !closedIds.has(thread.id));
        if (next !== undefined) openThread(next);
      }
      for (const thread of threadsToClose) {
        void actions.closeThread(scopeThreadRef(thread.environmentId, thread.id));
      }
    },
  );

  const holdThreads = useStableCallback(
    (threadsToHold: ReadonlyArray<EnvironmentThreadShell>, snoozedUntil: string) => {
      removeFromSelection(threadsToHold);
      for (const thread of threadsToHold) {
        void (async () => {
          const result = await actions.snoozeThread(
            scopeThreadRef(thread.environmentId, thread.id),
            snoozedUntil,
          );
          reportFailure(t("Failed to hold thread"), result);
        })();
      }
    },
  );

  const pickHoldTime = useStableCallback(
    async (): Promise<Pick<SnoozePreset, "snoozedUntil"> | null> => requestCustomSnooze(),
  );

  const renameThread = useStableCallback((thread: EnvironmentThreadShell, title: string) => {
    if (title.length === 0 || title === thread.title) return;
    void (async () => {
      const result = await updateThreadMetadata({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, title },
      });
      reportFailure(t("Failed to rename thread"), result);
    })();
  });

  const setAutoClose = useStableCallback((thread: EnvironmentThreadShell, enabled: boolean) => {
    void (async () => {
      const result = await actions.setThreadAutoSettle(
        scopeThreadRef(thread.environmentId, thread.id),
        enabled,
      );
      reportFailure(t("Failed to change auto-close"), result);
    })();
  });

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- keeps the module-level settle-and-advance registry pointing at the mounted rail
  useEffect(
    () =>
      registerSettleAndAdvance((threadRef) => {
        const thread = threads.find(
          (candidate) =>
            candidate.environmentId === threadRef.environmentId &&
            candidate.id === threadRef.threadId,
        );
        if (thread !== undefined) closeThreads([thread]);
      }),
    // The registry holds the newest close handler; re-registering costs one assignment.
    [closeThreads, threads],
  );

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- keeps the window's Esc and attention shortcuts in step with the visible rail while it is mounted
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !sidebarVisible) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: false, editableFocus: false },
      });
      const direction =
        command === "thread.attentionNext" ? 1 : command === "thread.attentionPrevious" ? -1 : null;
      if (direction === null) return;
      if (
        isEditableFocused(event.target) ||
        isTerminalFocused() ||
        isPreviewFocused() ||
        isCommandPaletteOpen() ||
        isModelPickerOpen() ||
        isAppModalPage(pathname)
      ) {
        return;
      }
      const card = nextAttentionCard(allCards, currentFocus, direction);
      if (card === null) return;
      event.preventDefault();
      event.stopPropagation();
      const thread = threadById.get(card.threadId);
      if (thread !== undefined) openThread(thread);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      if (isEditableFocused(event.target)) return;
      if (selection.selectedThreadKeys.size === 0) return;
      event.preventDefault();
      setSelection(clearThreadSelection());
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", onEscape);
    };
  });

  // Thread traversal and jump: the rail owns the order, so Mod+Shift+[ / ] and Mod+1..9 walk the
  // same rows the user sees.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- window keydown listener for thread traversal and jump shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        isEditableFocused(event.target) ||
        isTerminalFocused() ||
        isPreviewFocused() ||
        isCommandPaletteOpen() ||
        isModelPickerOpen() ||
        isAppModalPage(pathname)
      ) {
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: false, editableFocus: false },
      });
      const direction = threadTraversalDirectionFromCommand(command);
      const jumpIndex = threadJumpIndexFromCommand(command ?? "");
      if (direction === null && jumpIndex === null) return;
      if (railTargets.length === 0) return;
      const index =
        jumpIndex !== null
          ? jumpIndex
          : nextRailTargetIndex(railTargets, currentFocus, direction ?? "next");
      if (index === null) return;
      const target = railTargets[index];
      if (target === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      openRailTarget(target);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const selectThread = useStableCallback(
    (thread: EnvironmentThreadShell, input: { shiftKey: boolean; toggleKey: boolean }) => {
      const key = threadKeyOf(thread);
      setSelection((current) =>
        updateThreadSelection(current, {
          orderedKeys: orderedThreadKeys,
          clickedKey: key,
          shiftKey: input.shiftKey,
          toggleKey: input.toggleKey,
        }),
      );
    },
  );

  const selectedThreads = threads.filter((thread) =>
    selection.selectedThreadKeys.has(threadKeyOf(thread)),
  );

  const openBulkMenu = useBulkThreadMenu({
    selectedThreads,
    nowIso,
    onClose: closeThreads,
    onHold: holdThreads,
    onDone: () => setSelection(clearThreadSelection()),
  });
  // Stable while the selection stands, so a rail update does not repaint every row through it.
  const openBulkMenuAt = useStableCallback((position: { x: number; y: number }) => {
    void openBulkMenu(position);
  });
  const bulkMenuContext = selection.selectedThreadKeys.size > 1 ? openBulkMenuAt : null;

  const selectedHoldEnvironmentId = selectedThreads[0]?.environmentId ?? null;
  const selectionPresets =
    selectedHoldEnvironmentId === null
      ? []
      : resolveSnoozePresets(
          new Date(`${nowMinute}:00.000Z`),
          timestampFormat,
          selectedHoldEnvironmentId,
        );

  const wakeShelfThread = useStableCallback((thread: EnvironmentThreadShell, open = true) => {
    void (async () => {
      const result = await actions.unsnoozeThread(scopeThreadRef(thread.environmentId, thread.id));
      if (!reportFailure(t("Failed to bring thread back"), result) && open) openThread(thread);
    })();
  });

  const reopenShelfThread = useStableCallback((thread: EnvironmentThreadShell, open = true) => {
    void (async () => {
      const result = await actions.unsettleThread(scopeThreadRef(thread.environmentId, thread.id));
      if (!reportFailure(t("Failed to reopen thread"), result) && open) openThread(thread);
    })();
  });

  // A shelf row dropped onto a workspace moves there first (so reopening a closed thread from a
  // soft-deleted workspace does not restore the old workspace), then wakes or reopens without
  // moving the user.
  const returnShelfThreadFromDrag = (
    source: ThreadDragSource,
    targetWorkspaceId: string,
    placement?: { readonly index: number },
  ) => {
    const thread = threadById.get(source.threadId);
    if (thread === undefined) return false;
    const action = shelfReturnAction(thread, nowIso);
    if (action === null) return false;
    const target = targetWorkspaceId === NEW_WORKSPACE_DROP ? "new-workspace" : targetWorkspaceId;
    const current = memberships.byThread.get(threadKeyOf(thread))?.workspaceId;
    const needsMove = target === "new-workspace" || target !== current;
    void (async () => {
      if (needsMove) {
        await moveThreadToWorkspace(thread, target, placement);
      }
      if (action === "wake") wakeShelfThread(thread, false);
      else reopenShelfThread(thread, false);
    })();
    return true;
  };

  // Shows the thread in its new workspace at once, at the slot the drop chose, and returns what
  // the move needs to store that slot. Under a time sort the sort places the row, so there is no
  // slot to store.
  const placeArrivingThread = (
    key: string,
    workspaceId: string,
    index: number,
  ): RailPlacement | undefined => {
    const arriving = memberships.byThread.get(key);
    const entryIn = (railPosition: number | null): ThreadMembershipEntry => ({
      parentThreadId: arriving?.parentThreadId ?? null,
      workspaceId,
      railPosition,
    });
    if (threadSort !== "grid") {
      return {
        prepare: null,
        railIndex: null,
        rollback: applyOptimisticMemberships([{ key, entry: entryIn(null) }]),
      };
    }
    const plan = planRailDrop({
      sourceKey: key,
      sameWorkspace: false,
      index,
      ...railContextOf(workspaceId),
    });
    if (plan === null) return undefined;
    return {
      prepare: plan.prepare === null ? null : plan.prepare.map(threadRefOfKey),
      railIndex: plan.railIndex,
      rollback: applyOptimisticMemberships(optimisticOrder(workspaceId, plan.order)),
    };
  };
  // The workspace's top-level threads and the rows its rail draws, for planning a drop.
  const railContextOf = (workspaceId: string) => ({
    members: [...memberships.byThread]
      .filter(([, entry]) => entry.workspaceId === workspaceId && entry.parentThreadId === null)
      .map(([memberKey, entry]) => ({ key: memberKey, railPosition: entry.railPosition })),
    previousShown: (
      sections.find((candidate) => candidate.workspaceId === workspaceId)?.threads ?? []
    ).map(threadKeyOf),
  });
  const optimisticOrder = (workspaceId: string, order: ReadonlyArray<string>) =>
    order.map((memberKey, railPosition) => ({
      key: memberKey,
      entry: {
        parentThreadId: memberships.byThread.get(memberKey)?.parentThreadId ?? null,
        workspaceId,
        railPosition,
      },
    }));
  // A drop on the thread's own workspace under the grid sort stores the new row order.
  const reorderInWorkspace = (key: string, workspaceId: string, index: number) => {
    const plan = planRailDrop({
      sourceKey: key,
      sameWorkspace: true,
      index,
      ...railContextOf(workspaceId),
    });
    if (plan === null) return;
    void reorderThreadsWithFeedback({
      workspaceId,
      order: plan.order.map(threadRefOfKey),
      rollback: applyOptimisticMemberships(optimisticOrder(workspaceId, plan.order)),
    });
  };
  // The server moves the thread, its children and their tabs in one step but does not move the
  // user; the toast offers the workspace and the way back.
  const moveThreadToWorkspace = useStableCallback(
    (
      thread: { environmentId: string; id: string; title: string | null },
      target: string | "new-workspace",
      placement?: { readonly index: number },
    ) => {
      const current = memberships.byThread.get(threadKeyOf(thread))?.workspaceId;
      if (target === current) return;
      const rail =
        placement === undefined || target === "new-workspace"
          ? undefined
          : placeArrivingThread(threadKeyOf(thread), target, placement.index);
      return moveThreadToWorkspaceWithFeedback({
        thread: { environmentId: thread.environmentId, threadId: thread.id },
        threadTitle: thread.title,
        target:
          target === "new-workspace"
            ? "new-workspace"
            : { workspaceId: target, name: workspaceNames.get(target) ?? "" },
        nameOf: (workspaceId) => workspaceNames.get(workspaceId) ?? "",
        onOpenTarget: (workspaceId) => useLayoutStore.getState().focusWorkspace(workspaceId),
        ...(rail === undefined ? {} : { rail }),
      });
    },
  );
  // A drop calls the move the thread menu calls; a tab without a server thread moves as a tab.
  const dropOnWorkspace = useStableCallback(
    (source: DraggedThread, targetWorkspaceId: string, placement?: { readonly index: number }) => {
      if (
        !isTabDragSource(source) &&
        returnShelfThreadFromDrag(source, targetWorkspaceId, placement)
      )
        return;
      const sourceKey = dragSourceThreadKey(source);
      if (
        placement !== undefined &&
        sourceKey !== null &&
        threadSort === "grid" &&
        memberships.byThread.get(sourceKey)?.workspaceId === targetWorkspaceId
      ) {
        reorderInWorkspace(sourceKey, targetWorkspaceId, placement.index);
        return;
      }
      const operation = resolveWorkspaceDrop(source, targetWorkspaceId);
      if (operation.kind === "move-thread") {
        const shell = threadById.get(operation.thread.threadId);
        moveThreadToWorkspace(
          shell ?? {
            environmentId: operation.thread.environmentId,
            id: operation.thread.threadId,
            title: operation.title,
          },
          operation.target,
          placement,
        );
      } else if (operation.kind === "move-tab") {
        try {
          moveTabToWorkspaceDrop(operation.tabId, operation.target);
        } catch (error) {
          explain("Cannot move this tab", error instanceof Error ? error.message : String(error));
        }
      }
    },
  );
  // Every row's move menu lists `everything.sections`, so a workspace added, renamed or deleted
  // elsewhere changes the menu of every group, not just the one that changed. The groups compare
  // this signature to notice that without repainting on an unchanged list (see
  // `sameWorkspaceGroupProps`).
  const moveTargetsSignature = workspaceMoveTargetsSignature(everything.sections);
  const workspaceMoveFor = (
    thread: EnvironmentThreadShell,
  ): ThreadActionMenuWorkspaceInput | undefined => {
    const entry = memberships.byThread.get(threadKeyOf(thread));
    // A subagent child follows its parent and has no workspace choice of its own.
    if (entry?.parentThreadId != null || thread.lineage.relationshipToParent === "subagent") {
      return undefined;
    }
    const current = entry?.workspaceId ?? null;
    return {
      targets: everything.sections
        .filter((section) => section.workspaceId !== current)
        .map((section) => ({ workspaceId: section.workspaceId, name: section.name })),
      onMove: (workspaceId) => moveThreadToWorkspace(thread, workspaceId),
      onMoveToNew: () => moveThreadToWorkspace(thread, "new-workspace"),
    };
  };

  const shelves = partitionShelfThreads(threads, projectKeys, nowIso);
  const runningSubagentsByThread = runningSubagentsByParentThread(threads, nowIso);

  const searchMatchThreads = sections.flatMap((section) => section.threads);

  // A press-and-sweep across Close, Reopen or Wake buttons applies that action to every row swept.
  const rowSweep: RowActionSweep = useStableCallback((event, action, threadKey) =>
    beginRowActionSweep(event, {
      action,
      threadKey,
      apply: (swept, keys) => {
        const targets = keys.flatMap((key) =>
          threads.filter((thread) => threadKeyOf(thread) === key),
        );
        if (swept === "close") closeThreads(targets);
        else if (swept === "reopen") for (const thread of targets) reopenShelfThread(thread, false);
        else for (const thread of targets) wakeShelfThread(thread, false);
      },
    }),
  );
  const matchesQuery = (thread: EnvironmentThreadShell) =>
    thread.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()) ||
    (thread.branch?.toLocaleLowerCase().includes(query.toLocaleLowerCase()) ?? false) ||
    thread.pullRequests.some((pullRequest) => `#${pullRequest.number}`.includes(query));
  const heldShown = searching ? shelves.held.filter(matchesQuery) : shelves.held;
  const closedShown = searching ? shelves.closed.filter(matchesQuery) : shelves.closed;
  const messageSearch = useThreadSearch(
    [...new Set(projects.map((project) => project.environmentId))],
    query,
  );
  const titleResultThreads = [...searchMatchThreads, ...heldShown, ...closedShown];
  const contentMatches = searching
    ? contentOnlyMatches(messageSearch.matches, {
        keyOf: (match) => threadKeyOf({ environmentId: match.environmentId, id: match.threadId }),
        shownKeys: new Set(titleResultThreads.map(threadKeyOf)),
        isVisible: (match) =>
          threadById.has(match.threadId) &&
          projectKeys.has(projectKeyOf(match.environmentId, match.projectId)),
      })
    : [];
  // Opens a thread wherever it lives: in a workspace, on hold or closed.
  const openFoundThread = (thread: EnvironmentThreadShell) => {
    if (thread.settledOverride === "settled") reopenShelfThread(thread);
    else if (effectiveSnoozed(thread, { now: nowIso })) wakeShelfThread(thread);
    else openThread(thread);
  };
  const contentResults: ContentResult[] = contentMatches.flatMap((match) => {
    const thread = threadById.get(match.threadId);
    if (thread === undefined) return [];
    return [
      {
        key: threadKeyOf(thread),
        thread,
        snippet: match.snippet,
        onOpen: () => {
          openFoundThread(thread);
          openThreadFindOnQuery(
            threadKeyOf(thread),
            findForMessageMatch(match, messageSearch.query),
          );
        },
      },
    ];
  });
  const searchResultOrder = orderSearchResults(
    titleResultThreads.map(threadKeyOf),
    contentResults.map((result) => result.key),
  );
  const highlightedSearchKey = searching
    ? (searchResultOrder[clampSearchHighlight(searchIndex, searchResultOrder.length)] ?? null)
    : null;
  const openHighlightedSearchResult = () => {
    if (highlightedSearchKey === null) return false;
    const content = contentResults.find((result) => result.key === highlightedSearchKey);
    if (content !== undefined) {
      content.onOpen();
      return true;
    }
    const thread = titleResultThreads.find(
      (candidate) => threadKeyOf(candidate) === highlightedSearchKey,
    );
    if (thread === undefined) return false;
    openFoundThread(thread);
    return true;
  };

  const openNeedsYouThread = (thread: EnvironmentThreadShell) => openThreadFromRow(thread);

  const reorder = useWorkspaceReorderDrag((draggedId, targetId, side) =>
    reorderLayoutWorkspaceAction(draggedId, targetId, side),
  );

  // While a workspace heading is lifted, a gap opens before or after the group the pointer is on.
  const sectionsRef = useRef<HTMLDivElement | null>(null);
  useListFlip(sectionsRef, "data-workspace-key");
  const groupsWithGap = sections.flatMap((section, index) => {
    const entry = { section, index };
    if (reorder.drag === null || reorder.drag.targetKey !== section.workspaceId || !isLifted()) {
      return [entry];
    }
    return reorder.drag.side === "before" ? ["gap" as const, entry] : [entry, "gap" as const];
  });

  const startCreatingWorkspace = () => {
    const refusal = startNewWorkspaceAction();
    if (refusal !== null) explain(t("Cannot create a workspace"), refusal);
  };

  const renderGroup = (section: SidebarWorkspaceSection, index: number) => (
    <SidebarWorkspaceGroup
      key={section.workspaceId}
      section={section}
      query={query}
      open={layout.focusedWorkspaceId === section.workspaceId}
      naming={namingWorkspaceId === section.workspaceId}
      // A search opens every group so its matches show.
      collapsed={!searching && collapsedWorkspaces.collapsed.has(section.workspaceId)}
      onToggleCollapsed={() => collapsedWorkspaces.toggle(section.workspaceId)}
      previousWorkspaceId={sections[index - 1]?.workspaceId ?? null}
      nextWorkspaceId={sections[index + 1]?.workspaceId ?? null}
      hiddenWorkspaces={hiddenSections}
      moveTargetsSignature={moveTargetsSignature}
      focusedThreadKey={focusedThreadKey}
      providerEntriesByEnvironment={providerEntriesByEnvironment}
      projectTitleOf={projectTitleOf}
      nowIso={nowIso}
      selection={selection}
      runningSubagents={runningSubagentsByThread}
      dragging={dragging}
      reorder={{ drag: reorder.drag, begin: reorder.begin }}
      onOpenThread={openThreadFromRow}
      onSelectThread={selectThread}
      onCloseThread={(thread) => closeThreads([thread])}
      onHoldThread={(thread, preset) => holdThreads([thread], preset.snoozedUntil)}
      onPickHoldTime={pickHoldTime}
      onDropOnWorkspace={dropOnWorkspace}
      onCreateWorkspace={startCreatingWorkspace}
      onCreateThread={openNewThreadInWorkspace}
      onRenameThread={renameThread}
      onSetAutoClose={setAutoClose}
      workspaceMoveFor={workspaceMoveFor}
      handleNewThread={handleNewThread}
      onDeleteWorkspace={(target) => void deleteWorkspaceAndThreads(target)}
      railOrder={railOrder}
    />
  );

  return (
    <ProjectFilterContext.Provider value={threadProjectFilter}>
      <SidebarSearchHighlightContext.Provider value={highlightedSearchKey}>
        <RowActionSweepContext.Provider value={rowSweep}>
          <ThreadJumpHintContext.Provider value={jumpHints}>
            <ThreadBulkMenuContext.Provider value={bulkMenuContext}>
              <ThreadContextDragGhost />
              {isPage ? null : <SidebarChromeHeader isDesktopHost={isDesktopHost} />}
              {isPage ? null : (
                <SidebarHeader>
                  <SidebarRailNav
                    actions={
                      <SidebarToolbarActions
                        options={sidebarOptions}
                        onChange={(patch) => void updateClientSettings(sidebarOptionsPatch(patch))}
                        onReset={() =>
                          void updateClientSettings({
                            ...SIDEBAR_OPTIONS_DEFAULTS,
                            sidebarShowNeedsYou: isPhone,
                          })
                        }
                        onCustomizeRows={() => setRowLayoutOpen(true)}
                        onNewWorkspace={startCreatingWorkspace}
                      />
                    }
                    search={
                      <label className="flex h-7 w-full shrink-0 items-center gap-2 rounded-(--control-radius) px-2 text-sm text-secondary-foreground hover:bg-sidebar-row-hover focus-within:ring-2 focus-within:ring-ring focus-within:ring-inset">
                        <SearchIcon
                          aria-hidden
                          className="size-[15px] shrink-0 text-secondary-label"
                        />
                        <input
                          value={search}
                          onChange={(event) => {
                            setSearch(event.target.value);
                            setSearchIndex(0);
                          }}
                          onKeyDown={(event) => {
                            if (
                              (event.key === "ArrowDown" || event.key === "ArrowUp") &&
                              searching
                            ) {
                              event.preventDefault();
                              setSearchIndex(
                                moveSearchHighlight(
                                  clampSearchHighlight(searchIndex, searchResultOrder.length),
                                  searchResultOrder.length,
                                  event.key === "ArrowDown" ? 1 : -1,
                                ),
                              );
                              return;
                            }
                            if (event.key === "Escape") {
                              event.stopPropagation();
                              setSearch("");
                            }
                            if (event.key === "Enter") {
                              if (openHighlightedSearchResult()) return;
                              const needle = query.toLocaleLowerCase();
                              const matchedWorkspace = sections.find((section) =>
                                section.name.toLocaleLowerCase().includes(needle),
                              );
                              if (matchedWorkspace !== undefined) {
                                const first = matchedWorkspace.threads[0];
                                if (first !== undefined) openThread(first);
                                else
                                  useLayoutStore
                                    .getState()
                                    .focusWorkspace(matchedWorkspace.workspaceId);
                                return;
                              }
                              const matchedProject = projects.find((project) =>
                                project.title.toLocaleLowerCase().includes(needle),
                              );
                              const projectTarget =
                                matchedProject === undefined
                                  ? undefined
                                  : railTargets.find(
                                      (target) =>
                                        target.environmentId === matchedProject.environmentId &&
                                        target.projectId === matchedProject.id,
                                    );
                              if (projectTarget !== undefined) openRailTarget(projectTarget);
                            }
                          }}
                          placeholder={t("Search")}
                          aria-label={t("Search workspaces and threads")}
                          className="min-w-0 flex-1 bg-transparent text-inherit outline-none placeholder:text-secondary-label"
                        />
                        {query.length > 0 ? (
                          <button
                            type="button"
                            aria-label={t("Clear search")}
                            onClick={() => setSearch("")}
                            className="inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded-(--r-badge) text-secondary-label hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                          >
                            <XIcon aria-hidden className="size-3" />
                          </button>
                        ) : null}
                      </label>
                    }
                  />
                </SidebarHeader>
              )}
              <SidebarContent className="min-h-full">
                <div
                  ref={(element) => {
                    railRef.current = element;
                    return attachSidebarTree(element);
                  }}
                  className="flex flex-1 flex-col px-2 pb-10"
                >
                  {openedRun === null ? null : (
                    <Suspense fallback={null}>
                      <WorkflowRunDialog
                        environmentId={openedRun.environmentId}
                        runId={openedRun.runId}
                        onClose={() => setOpenedRun(null)}
                      />
                    </Suspense>
                  )}
                  <SidebarNeedsYouSection
                    entries={needsYouEntries}
                    workflows={{
                      needs: workflowNeeds,
                      onOpenThread: (environmentId, threadId) =>
                        openThreadFromRow({ environmentId, id: ThreadId.make(threadId) }),
                      onOpenRun: (environmentId, runId, threadId) => {
                        if (threadId === null) {
                          setOpenedRun({ environmentId, runId });
                          return;
                        }
                        const id = ThreadId.make(threadId);
                        openWorkflowRun(scopedThreadKey(scopeThreadRef(environmentId, id)), runId);
                        openThreadFromRow({ environmentId, id });
                      },
                      // The file is on the machine that holds the request: Settings reads that one.
                      onReviewApproval: (environmentId, file) =>
                        void navigate({
                          to: "/settings/automations",
                          search: { workflowFile: file, machine: environmentId },
                        }),
                    }}
                    providerEntriesByEnvironment={providerEntriesByEnvironment}
                    nowIso={nowIso}
                    selection={selection}
                    runningSubagents={runningSubagentsByThread}
                    dragging={dragging}
                    projectTitleOf={projectTitleOf}
                    workspaceMoveFor={workspaceMoveFor}
                    onOpenThread={openNeedsYouThread}
                    onSelectThread={selectThread}
                    onCloseThread={(thread) => closeThreads([thread])}
                    onHoldThread={(thread, preset) => holdThreads([thread], preset.snoozedUntil)}
                    onPickHoldTime={pickHoldTime}
                    onRenameThread={renameThread}
                    onSetAutoClose={setAutoClose}
                    handleNewThread={handleNewThread}
                  />
                  <SidebarWorkspacesHeader
                    hiddenWorkspaces={hiddenSections}
                    {...(isPage
                      ? {
                          phoneControls: {
                            options: sidebarOptions,
                            onChange: (patch: Partial<SidebarMenuOptions>) =>
                              void updateClientSettings(sidebarOptionsPatch(patch)),
                            onReset: () =>
                              void updateClientSettings({
                                ...SIDEBAR_OPTIONS_DEFAULTS,
                                sidebarShowNeedsYou: isPhone,
                              }),
                            onCustomizeRows: () => setRowLayoutOpen(true),
                            onNewWorkspace: startCreatingWorkspace,
                          },
                        }
                      : { onNewWorkspace: startCreatingWorkspace })}
                    projectFilter={
                      openProjectGroups.length > 1 || machines.length > 1 ? (
                        <ProjectFilterPicker
                          groups={machineProjectGroups}
                          activeKeys={filterKeys}
                          primaryEnvironmentId={primaryEnvironmentId}
                          machineByEnvironmentId={environmentMachines}
                          machines={machines}
                          machineId={machineId}
                          onChange={changeProjectFilter}
                          onMachineChange={changeMachineFilter}
                          onOpenSettings={openProjectSettings}
                        />
                      ) : null
                    }
                  />
                  <div ref={sectionsRef} className="flex flex-col gap-px">
                    {groupsWithGap.map((item) =>
                      item === "gap" ? (
                        <div
                          key="workspace-gap"
                          aria-hidden
                          {...{ [WORKSPACE_GAP_ATTRIBUTE]: "" }}
                          className={SIDEBAR_GROUP_GAP_CLS}
                          style={{ height: liftedCardHeight() ?? WORKSPACE_GAP_DEFAULT_PX }}
                        />
                      ) : (
                        renderGroup(item.section, item.index)
                      ),
                    )}
                    {searching ? <SidebarContentResults results={contentResults} /> : null}
                    {searching &&
                    sections.length === 0 &&
                    titleResultThreads.length === 0 &&
                    contentResults.length === 0 &&
                    !messageSearch.isPending ? (
                      <SidebarNoSearchResults query={query} />
                    ) : null}
                  </div>
                  {isPage ? null : (
                    <SidebarNewWorkspaceDropZone
                      onDrop={(source) => dropOnWorkspace(source, NEW_WORKSPACE_DROP)}
                    />
                  )}
                </div>
              </SidebarContent>
              {/* Collapses while SidebarShelves renders nothing (both shelves empty, no drag). */}
              <div
                ref={attachSidebarTree}
                className="shrink-0 px-2 pt-1 pb-1 empty:hidden"
                data-testid="sidebar-shelves-pin"
              >
                <SidebarShelves
                  held={heldShown}
                  closed={closedShown}
                  forceExpanded={searching}
                  older={{
                    scopes: olderSettledScopesForProjects(projects),
                    threads: threads.filter((thread) =>
                      projectKeys.has(projectKeyOf(thread.environmentId, thread.projectId)),
                    ),
                  }}
                  closedDropTarget={closedShelfIsDropTarget}
                  closedDragActive={dragging !== null}
                  onClosedDrop={(source) => {
                    const thread = threadById.get(source.threadId);
                    if (thread !== undefined) closeThreads([thread]);
                  }}
                  renderCard={(thread, shelf) => (
                    <ThreadCard
                      key={thread.id}
                      workspaceId={null}
                      thread={thread}
                      query={query}
                      providerEntries={
                        providerEntriesByEnvironment.get(thread.environmentId) ??
                        EMPTY_PROVIDER_ENTRIES
                      }
                      nowIso={nowIso}
                      focused={false}
                      selected={selection.selectedThreadKeys.has(threadKeyOf(thread))}
                      dragging={false}
                      runningSubagents={
                        runningSubagentsByThread.get(subagentParentKey(thread)) ?? 0
                      }
                      projectTitle={projectTitleOf(thread)}
                      timeLabel={
                        shelf === "snoozed" && thread.snoozedUntil !== null
                          ? formatUpcomingTimestamp(thread.snoozedUntil, timestampFormat)
                          : shelf === "settled"
                            ? closedAgeLabel(thread, Date.parse(`${nowMinute}:00.000Z`))
                            : null
                      }
                      shelf={shelf}
                      onOpen={() => {
                        if (shelf === "snoozed") wakeShelfThread(thread);
                        else reopenShelfThread(thread);
                      }}
                      onSelect={(input) => selectThread(thread, input)}
                      onClose={() => closeThreads([thread])}
                      onHold={(preset) => holdThreads([thread], preset.snoozedUntil)}
                      onPickHoldTime={pickHoldTime}
                      onRename={(title) => renameThread(thread, title)}
                      onSetAutoClose={(enabled) => setAutoClose(thread, enabled)}
                      onWake={() => wakeShelfThread(thread)}
                      onReopen={() => reopenShelfThread(thread)}
                      onDropOnThread={() => {}}
                    />
                  )}
                />
              </div>
              {selection.selectedThreadKeys.size > 0 ? (
                <div className="flex items-center gap-1 px-2 pb-2">
                  <div className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-(--r-ctl) border border-sidebar-border bg-(--surface-raised) px-2.5 text-xs text-secondary-foreground">
                    <span className="flex-1 truncate font-semibold text-foreground">
                      {selection.selectedThreadKeys.size} selected
                    </span>
                    <Menu>
                      <MenuTrigger
                        render={<button type="button" className={SIDEBAR_EMPTY_ACTION_CLS} />}
                      >
                        Hold
                      </MenuTrigger>
                      <MenuPopup side="top" align="end">
                        {selectionPresets.map((preset) => (
                          <MenuItem
                            key={preset.id}
                            onClick={() => holdThreads(selectedThreads, preset.snoozedUntil)}
                          >
                            {preset.label}
                            <span className="ml-auto text-2xs text-secondary-label">
                              {preset.whenLabel}
                            </span>
                          </MenuItem>
                        ))}
                        <MenuSeparator />
                        <MenuItem
                          onClick={() => {
                            void (async () => {
                              const picked = await requestCustomSnooze();
                              if (picked !== null)
                                holdThreads(selectedThreads, picked.snoozedUntil);
                            })();
                          }}
                        >
                          Pick a time…
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                    <button
                      type="button"
                      className={SIDEBAR_EMPTY_ACTION_CLS}
                      onClick={() => {
                        closeThreads(selectedThreads);
                        setSelection(clearThreadSelection());
                      }}
                    >
                      Close
                    </button>
                    <span className="ml-1 inline-flex h-4 items-center rounded-(--r-badge) border border-sidebar-border px-1 text-3xs text-secondary-label">
                      Esc
                    </span>
                  </div>
                </div>
              ) : null}
              {isPage ? null : <SidebarChromeFooter />}
              {rowLayoutOpen === null ? null : (
                <Suspense fallback={null}>
                  <SidebarRowLayoutDialog open={rowLayoutOpen} onOpenChange={setRowLayoutOpen} />
                </Suspense>
              )}
              {dragging !== null ? (
                <span aria-hidden className="sr-only">
                  Dragging thread
                </span>
              ) : null}
            </ThreadBulkMenuContext.Provider>
          </ThreadJumpHintContext.Provider>
        </RowActionSweepContext.Provider>
      </SidebarSearchHighlightContext.Provider>
    </ProjectFilterContext.Provider>
  );
}

const SIDEBAR_OPTIONS_DEFAULTS = {
  sidebarGridThreadSortOrder: DEFAULT_SIDEBAR_GRID_THREAD_SORT_ORDER,
} as const;

export function sidebarOptionsPatch(patch: Partial<SidebarMenuOptions>) {
  return {
    ...(patch.threadSort === undefined ? {} : { sidebarGridThreadSortOrder: patch.threadSort }),
    ...(patch.showNeedsYou === undefined ? {} : { sidebarShowNeedsYou: patch.showNeedsYou }),
  };
}

function HiddenWorkspacesMenu({
  workspaces,
  onShow,
}: {
  workspaces: ReadonlyArray<SidebarWorkspaceSection>;
  onShow: (workspaceId: string) => void;
}) {
  const t = useT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={t("Hidden workspaces")}
            className={SIDEBAR_SECTION_ACTION_CLS}
          />
        }
      >
        <EyeOffIcon aria-hidden className="size-[15px]" />
      </MenuTrigger>
      <MenuPopup side="bottom" align="end">
        {workspaces.map((workspace) => (
          <MenuItem key={workspace.workspaceId} onClick={() => onShow(workspace.workspaceId)}>
            <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
            <span className="text-2xs text-secondary-label">{t("Show")}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function NewWorkspaceButton({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={t("New workspace")}
            onClick={onClick}
            className={SIDEBAR_SECTION_ACTION_CLS}
          />
        }
      >
        <PlusIcon aria-hidden className="size-[15px]" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{t("New workspace")}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * The Workspaces label; its project filter, hidden-workspaces menu and New workspace show on
 * hover. The phone page has no toolbar, so it passes `phoneControls` to keep view options, New
 * workspace and Add project in this header.
 */
export function SidebarWorkspacesHeader({
  hiddenWorkspaces = [],
  projectFilter = null,
  onNewWorkspace,
  phoneControls,
}: {
  /** New workspace on the desktop header; the phone page passes it in `phoneControls`. */
  onNewWorkspace?: () => void;
  hiddenWorkspaces?: ReadonlyArray<SidebarWorkspaceSection>;
  /** The project filter picker, when there is more than one project to choose from. */
  projectFilter?: ReactNode;
  phoneControls?: {
    options: SidebarMenuOptions;
    onChange: (patch: Partial<SidebarMenuOptions>) => void;
    onReset: () => void;
    onCustomizeRows: () => void;
    onNewWorkspace: () => void;
  };
}) {
  const t = useT();
  return (
    <SidebarSectionHeaderRow
      title={t("Workspaces")}
      actions={
        <>
          {projectFilter}
          {hiddenWorkspaces.length > 0 ? (
            <HiddenWorkspacesMenu
              workspaces={hiddenWorkspaces}
              onShow={(workspaceId) => hideLayoutWorkspaceAction(workspaceId, false)}
            />
          ) : null}
          {phoneControls ? (
            <>
              <SidebarOptionsMenu
                options={phoneControls.options}
                onChange={phoneControls.onChange}
                onReset={phoneControls.onReset}
                onCustomizeRows={phoneControls.onCustomizeRows}
              />
              <NewWorkspaceButton onClick={phoneControls.onNewWorkspace} />
              <SidebarAddProjectButton />
            </>
          ) : onNewWorkspace ? (
            <NewWorkspaceButton onClick={onNewWorkspace} />
          ) : null}
        </>
      }
    />
  );
}

/** The quiet icon buttons beside the search field: new thread and view options. New workspace is in
 * the view options menu and on the Workspaces heading; Add project… is in the new-thread picker. */
export function SidebarToolbarActions({
  options,
  onChange,
  onReset,
  onCustomizeRows,
  onNewWorkspace,
}: {
  options: SidebarMenuOptions;
  onChange: (patch: Partial<SidebarMenuOptions>) => void;
  onReset: () => void;
  onCustomizeRows: () => void;
  onNewWorkspace: () => void;
}) {
  const t = useT();
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={t("New thread")}
              onClick={() => openCommandPalette({ open: "new-thread-in", newTab: true })}
              className={SIDEBAR_TOOLBAR_ACTION_CLS}
            />
          }
        >
          <SquarePenIcon aria-hidden className="size-[15px]" />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{t("New thread")}</TooltipPopup>
      </Tooltip>
      <SidebarOptionsMenu
        options={options}
        onChange={onChange}
        onReset={onReset}
        onCustomizeRows={onCustomizeRows}
        onNewWorkspace={onNewWorkspace}
        toolbar
      />
    </>
  );
}

/** Add project: opens the chooser for a folder, a clone or a new repository. */
export function SidebarAddProjectButton() {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={t("Add project")}
            onClick={() => openAddProjectDialog()}
            className={SIDEBAR_SECTION_ACTION_CLS}
          />
        }
      >
        <FolderPlusIcon aria-hidden className="size-[15px]" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{t("Add project")}</TooltipPopup>
    </Tooltip>
  );
}

/** The workspace heading while its name is edited: the chevron stays, the name becomes a field. */
function WorkspaceNameEditor({
  initialName,
  collapsed,
  label,
  hint,
  onCommit,
  onCancel,
}: {
  initialName: string;
  collapsed: boolean;
  label: string;
  hint?: string | undefined;
  onCommit: (name: string) => string | null;
  onCancel: () => void;
}) {
  const edit = useInlineEdit({
    initialValue: initialName,
    onCommit,
    onCancel,
    maxChars: WORKSPACE_NAME_MAX_CHARS,
  });
  return (
    <div className={SIDEBAR_GROUP_EDITOR_CLS}>
      <div className={cn(SIDEBAR_GROUP_HEADING_CLS, SIDEBAR_GROUP_EDITOR_LINE_CLS)}>
        <span aria-hidden className={SIDEBAR_GROUP_CHEVRON_BUTTON_CLS}>
          <ChevronRightIcon
            className={cn(
              SIDEBAR_GROUP_CHEVRON_CLS,
              !collapsed && SIDEBAR_GROUP_CHEVRON_EXPANDED_CLS,
            )}
          />
        </span>
        <InlineEditInput edit={edit} label={label} scale="heading" />
      </div>
      {hasInlineEditMessage(edit, hint) ? (
        <div className={SIDEBAR_GROUP_RENAME_MESSAGE_CLS}>
          <InlineEditMessage edit={edit} hint={hint} />
        </div>
      ) : null}
    </div>
  );
}

function workspaceRowId(workspaceId: string) {
  return `workspace:${workspaceId}`;
}

/** The threads that wait on the user, lifted above the workspaces when the rail shows them. */
export function SidebarNeedsYouSection({
  entries,
  workflows,
  providerEntriesByEnvironment,
  nowIso,
  selection,
  runningSubagents,
  dragging,
  projectTitleOf,
  workspaceMoveFor,
  onOpenThread,
  onSelectThread,
  onCloseThread,
  onHoldThread,
  onPickHoldTime,
  onRenameThread,
  onSetAutoClose,
  handleNewThread,
}: {
  entries: ReadonlyArray<NeedsYouEntry>;
  /** What workflows wait on a person for, listed after the threads that do. */
  workflows?:
    | (Omit<ComponentProps<typeof SidebarWorkflowNeeds>, "needs"> & {
        readonly needs: ReadonlyArray<EnvironmentWorkflowNeed>;
      })
    | undefined;
  providerEntriesByEnvironment: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;
  nowIso: string;
  selection: ThreadSelection;
  runningSubagents: ReadonlyMap<string, number>;
  dragging: ThreadDragSource | null;
  projectTitleOf: (thread: EnvironmentThreadShell) => string;
  workspaceMoveFor?: (thread: EnvironmentThreadShell) => ThreadActionMenuWorkspaceInput | undefined;
  onOpenThread: (thread: EnvironmentThreadShell) => void;
  onSelectThread: (
    thread: EnvironmentThreadShell,
    input: { shiftKey: boolean; toggleKey: boolean },
  ) => void;
  onCloseThread: (thread: EnvironmentThreadShell) => void;
  onHoldThread: (
    thread: EnvironmentThreadShell,
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => void;
  onPickHoldTime: () => Promise<Pick<SnoozePreset, "snoozedUntil"> | null>;
  onRenameThread: (thread: EnvironmentThreadShell, title: string) => void;
  onSetAutoClose: (thread: EnvironmentThreadShell, enabled: boolean) => void;
  handleNewThread?: NewThreadHandler | undefined;
}) {
  const t = useT();
  const [openThreadKey, setOpenThreadKey] = useState<string | null>(null);
  // Nothing needs the user: the section is not a permanent empty shelf on the rail.
  const workflowNeeds = workflows?.needs ?? [];
  if (entries.length === 0 && workflowNeeds.length === 0) return null;
  const openEntry =
    openThreadKey === null
      ? null
      : (entries.find(
          (entry) =>
            scopedThreadKey(scopeThreadRef(entry.thread.environmentId, entry.thread.id)) ===
            openThreadKey,
        ) ?? null);
  return (
    <section
      aria-label={t("Needs you")}
      data-needs-you-section=""
      className={SIDEBAR_NEEDS_YOU_SECTION_CLS}
    >
      <div data-needs-you-heading="" className={SIDEBAR_NEEDS_YOU_HEADING_CLS}>
        <span aria-hidden className={SIDEBAR_NEEDS_YOU_HEADING_GLYPH_CLS} />
        <span className="min-w-0 truncate">{t("Needs you")}</span>
        <span data-heading-count="" className={SIDEBAR_GROUP_COUNT_CLS}>
          {entries.length + workflowNeeds.length}
        </span>
      </div>
      <div className={SIDEBAR_NEEDS_YOU_SECTION_CLS}>
        {entries.map((entry) => {
          const { thread } = entry;
          const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
          const open = openEntry === entry;
          return (
            <div key={thread.id} className="flex flex-col">
              <ThreadCard
                workspaceId={null}
                thread={thread}
                query=""
                providerEntries={
                  providerEntriesByEnvironment.get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES
                }
                nowIso={nowIso}
                focused={false}
                selected={selection.selectedThreadKeys.has(key)}
                dragging={dragging?.threadId === thread.id}
                runningSubagents={runningSubagents.get(subagentParentKey(thread)) ?? 0}
                projectTitle={projectTitleOf(thread)}
                onOpen={
                  entry.group === "back"
                    ? () => onOpenThread(thread)
                    : () => setOpenThreadKey((current) => (current === key ? null : key))
                }
                onOpenThread={() => onOpenThread(thread)}
                onSelect={(input) => onSelectThread(thread, input)}
                onClose={() => onCloseThread(thread)}
                onHold={(preset) => onHoldThread(thread, preset)}
                onPickHoldTime={onPickHoldTime}
                onRename={(title) => onRenameThread(thread, title)}
                onSetAutoClose={(enabled) => onSetAutoClose(thread, enabled)}
                onDropOnThread={() => {}}
                workspaceMove={workspaceMoveFor?.(thread)}
                handleNewThread={handleNewThread}
              />
              {open ? (
                <div className="ps-3 pe-2">
                  <NeedsYouAnswerRow entry={entry} />
                </div>
              ) : null}
            </div>
          );
        })}
        {workflows === undefined ? null : <SidebarWorkflowNeeds {...workflows} />}
      </div>
    </section>
  );
}

function NeedsYouAnswerRow({ entry }: { entry: NeedsYouEntry }) {
  const answer = useNeedsYouAnswer(entry);
  if (answer === null) return null;
  return <NeedsYouAnswerBlock key={needsYouAnswerKey(answer)} view={answer} />;
}

interface SidebarWorkspaceGroupProps {
  section: SidebarWorkspaceSection;
  query: string;
  /** Whether the layout's focus is in this workspace. */
  open: boolean;
  /** The workspace was just created and its heading asks for a name; Escape takes it back. */
  naming?: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  previousWorkspaceId: string | null;
  nextWorkspaceId: string | null;
  hiddenWorkspaces: ReadonlyArray<SidebarWorkspaceSection>;
  /**
   * The visible workspaces, by id and name, as a value two renders can compare: the rows' move
   * menus list them, so any of them changing must repaint this group.
   */
  moveTargetsSignature: string;
  focusedThreadKey: string | null;
  providerEntriesByEnvironment: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;
  projectTitleOf: (thread: EnvironmentThreadShell) => string;
  nowIso: string;
  selection: ThreadSelection;
  runningSubagents: ReadonlyMap<string, number>;
  dragging: ThreadDragSource | null;
  reorder: {
    drag: WorkspaceReorderDrag | null;
    begin: (event: React.PointerEvent<HTMLElement>, workspaceKey: string) => void;
  };
  onOpenThread: (thread: EnvironmentThreadShell) => void;
  onSelectThread: (
    thread: EnvironmentThreadShell,
    input: { shiftKey: boolean; toggleKey: boolean },
  ) => void;
  onCloseThread: (thread: EnvironmentThreadShell) => void;
  onHoldThread: (
    thread: EnvironmentThreadShell,
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => void;
  onPickHoldTime: () => Promise<Pick<SnoozePreset, "snoozedUntil"> | null>;
  /** `placement` names the slot among the target's rows when the drop chose one. */
  onDropOnWorkspace: (
    source: DraggedThread,
    targetWorkspaceId: string,
    placement?: { readonly index: number },
  ) => void;
  onCreateWorkspace: () => void;
  /** Opens a ready draft thread in this workspace. */
  onCreateThread: (workspaceId: string) => void;
  onRenameThread: (thread: EnvironmentThreadShell, title: string) => void;
  onSetAutoClose: (thread: EnvironmentThreadShell, enabled: boolean) => void;
  workspaceMoveFor: (thread: EnvironmentThreadShell) => ThreadActionMenuWorkspaceInput | undefined;
  handleNewThread?: NewThreadHandler | undefined;
  /** Deletes the workspace and its threads after asking; absent, the menu item does nothing. */
  onDeleteWorkspace?: ((section: SidebarWorkspaceSection) => void) | undefined;
  /**
   * The sort the rows follow and how to find a thread by id; absent, rows are not reordered by
   * hand and a drop lands where the workspace puts it.
   */
  railOrder?: RailOrder | undefined;
}

export interface RailOrder {
  readonly sort: SidebarGridThreadSortOrder;
  readonly threadOf: (threadId: string) => EnvironmentThreadShell | undefined;
}

/** The height of the gap a drag opens when the dragged card's own height is unknown, a typical two-line card. */
const RAIL_GAP_DEFAULT_PX = 52;

/** The height of the gap a workspace drag opens when the lifted heading's own height is unknown: a 28px heading row. */
const WORKSPACE_GAP_DEFAULT_PX = 28;

/** One layout workspace: its heading, then the threads whose chat tab it holds. */
function SidebarWorkspaceGroupRow({
  section,
  query,
  open,
  collapsed,
  onToggleCollapsed,
  previousWorkspaceId,
  nextWorkspaceId,
  hiddenWorkspaces,
  focusedThreadKey,
  providerEntriesByEnvironment,
  projectTitleOf,
  nowIso,
  selection,
  runningSubagents,
  dragging,
  reorder,
  onOpenThread,
  onSelectThread,
  onCloseThread,
  onHoldThread,
  onPickHoldTime,
  onDropOnWorkspace,
  onCreateWorkspace,
  onCreateThread,
  onRenameThread,
  onSetAutoClose,
  workspaceMoveFor,
  handleNewThread,
  onDeleteWorkspace,
  railOrder,
  naming = false,
}: SidebarWorkspaceGroupProps) {
  const t = useT();
  const { workspaceId, name: workspaceName, threads } = section;
  const [renamingByUser, setRenaming] = useState(false);
  const renaming = renamingByUser || naming;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const newThreadShortcut = shortcutLabelForCommand(keybindings, "chat.new");
  const dragState = useThreadDragState();
  const dropTarget = dragState?.target ?? null;
  const isDropTarget = dropTarget?.kind === "workspace" && dropTarget.workspaceId === workspaceId;
  const headingHovered = isDropTarget && dropTarget.heading === true;
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  // A workspace takes a drop from anywhere in its section, collapsed or not. Under the grid sort
  // that includes its own threads, which the drop reorders; otherwise a drop on the workspace the
  // dragged thing already sits in would change nothing, so it is no target at all.
  const resolveDropTarget = useStableCallback(
    (point: ThreadDragPoint, source: WorkspaceDragSource, heading?: boolean) => {
      const key = dragSourceThreadKey(source);
      const sourceThread =
        railOrder === undefined || key === null
          ? undefined
          : railOrder.threadOf(isTabDragSource(source) ? source.thread!.threadId : source.threadId);
      return resolveRailTarget({
        workspaceId,
        point,
        source,
        list: collapsed ? null : listRef.current,
        rowKeys: threads.map((thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ),
        reorderable: railOrder?.sort === "grid",
        heading: heading === true,
        sourcePinned: (sourceThread?.pinnedAt ?? null) !== null,
        slotUnderSort: () =>
          railOrder === undefined || sourceThread === undefined
            ? undefined
            : slotUnderSort(threads, sourceThread, railOrder.sort, () => null),
      });
    },
  );
  const dropOnThisWorkspace = useStableCallback(
    (source: WorkspaceDragSource, target: ThreadDropTarget) => {
      const index = target.kind === "workspace" ? target.index : undefined;
      if (index === undefined) onDropOnWorkspace(source, workspaceId);
      else onDropOnWorkspace(source, workspaceId, { index });
    },
  );
  useThreadDropZone(
    sectionRef,
    (point, source) => resolveDropTarget(point, source),
    dropOnThisWorkspace,
  );
  useThreadDropZone(
    headerRef,
    (point, source) => resolveDropTarget(point, source, true),
    dropOnThisWorkspace,
  );
  // Resting on a heading shows that workspace, so the drop can name one of its panes.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- a timer that lasts as long as the hover
  useEffect(() => {
    if (!headingHovered || open) return;
    const timer = window.setTimeout(
      () => useLayoutStore.getState().focusWorkspace(workspaceId),
      WORKSPACE_SPRING_LOAD_MS,
    );
    return () => window.clearTimeout(timer);
  }, [headingHovered, open, workspaceId]);
  // The group whose heading is lifted closes up; the gap it left is drawn by the rail.
  const groupClosed = reorder.drag?.draggedKey === workspaceId && isLifted();
  const reorderTarget =
    reorder.drag !== null && reorder.drag.targetKey === workspaceId ? reorder.drag.side : null;
  const revealedThread = collapsed
    ? threads.find(
        (thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === focusedThreadKey,
      )
    : undefined;
  const shownThreads = revealedThread === undefined ? (collapsed ? [] : threads) : [revealedThread];
  // The thread being dragged leaves its slot while its card is lifted, and the workspace the drop
  // would land in opens a gap where the thread will go.
  const draggedKey = dragState === null ? null : dragSourceThreadKey(dragState.source);
  const liftedKey = draggedKey !== null && isLifted() ? draggedKey : null;
  const gapIndex =
    !collapsed && dropTarget?.kind === "workspace" && isDropTarget
      ? (dropTarget.index ?? null)
      : null;
  const railItems = railItemsWithGap(
    shownThreads.map((thread) => ({
      thread,
      key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    })),
    draggedKey,
    gapIndex,
  );
  useListFlip(listRef, RAIL_ROW_ATTRIBUTE);
  const readyThreads = threads.filter(
    (thread) => resolveThreadRowState(thread, nowIso) === "ready",
  );
  const startRenaming = () => setRenaming(true);
  const commitName = (name: string): string | null => {
    if (name !== workspaceName) {
      const refusal = renameLayoutWorkspaceAction(workspaceId, name);
      if (refusal !== null) return refusal;
    }
    setRenaming(false);
    if (naming) {
      finishNewWorkspaceNaming();
      // A named workspace opens a ready draft, so it is ready to start a thread in.
      onCreateThread(workspaceId);
    }
    return null;
  };
  const cancelName = () => {
    setRenaming(false);
    if (naming) undoNewWorkspace(workspaceId);
  };
  const createThread = () => onCreateThread(workspaceId);
  const focusWorkspaceFromHeading = () => {
    if (collapsed) onToggleCollapsed();
    useLayoutStore.getState().focusWorkspace(workspaceId);
  };
  const deleteWorkspace = () => {
    // The last workspace cannot go; say so at once instead of asking to confirm a refused delete.
    const remaining = useLayoutStore.getState().layout.workspaces.length;
    if (previousWorkspaceId === null && nextWorkspaceId === null && hiddenWorkspaces.length === 0) {
      explain(
        t("Could not delete workspace"),
        t("“{name}” is the last workspace ({count} in the layout); a layout keeps at least one.", {
          name: workspaceName,
          count: remaining,
        }),
      );
      return;
    }
    onDeleteWorkspace?.(section);
  };

  const actionsButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const openWorkspaceMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const items = workspaceHeadingMenuItems({
      pinned: section.pinned,
      canMoveUp: previousWorkspaceId !== null,
      canMoveDown: nextWorkspaceId !== null,
      readyCount: readyThreads.length,
      hiddenWorkspaces: hiddenWorkspaces.map((hidden) => ({
        id: hidden.workspaceId,
        name: hidden.name,
      })),
      translate: t,
    });
    setMenuOpen(true);
    const clicked = await settlePromise(() => api.contextMenu.show(items, position));
    setMenuOpen(false);
    if (clicked._tag === "Failure" || clicked.value === null) return;
    const action = clicked.value;
    const hiddenId = hiddenWorkspaceIdFromAction(action);
    if (hiddenId !== null) {
      hideLayoutWorkspaceAction(hiddenId, false);
      return;
    }
    switch (action) {
      case "new-thread":
        createThread();
        return;
      case "rename":
        startRenaming();
        return;
      case "icon": {
        const choice = await requestWorkspaceIcon(section.icon ?? null, workspaceName);
        if (choice !== null) setLayoutWorkspaceIconAction(workspaceId, choice.icon);
        return;
      }
      case "toggle-pin":
        pinLayoutWorkspaceAction(workspaceId, !section.pinned);
        return;
      case "move-up":
        if (previousWorkspaceId !== null)
          reorderLayoutWorkspaceAction(workspaceId, previousWorkspaceId, "before");
        return;
      case "move-down":
        if (nextWorkspaceId !== null)
          reorderLayoutWorkspaceAction(workspaceId, nextWorkspaceId, "after");
        return;
      case "hide":
        hideLayoutWorkspaceAction(workspaceId, true);
        return;
      case "delete":
        deleteWorkspace();
        return;
      case "close-ready":
        for (const thread of readyThreads) onCloseThread(thread);
        return;
      case "new-workspace":
        onCreateWorkspace();
        return;
    }
  };
  const openWorkspaceMenuBelow = (element: HTMLElement | null) => {
    const rect = element?.getBoundingClientRect();
    if (rect === undefined) return;
    void openWorkspaceMenu({ x: rect.left, y: rect.bottom + 4 });
  };

  return (
    <div
      ref={sectionRef}
      className={cn("mt-0.5 flex flex-col", groupClosed && SIDEBAR_GROUP_CLOSED_CLS)}
      data-workspace-key={workspaceId}
      data-drop-over={isDropTarget || undefined}
      {...{ [WORKSPACE_REORDER_ATTRIBUTE]: "" }}
      {...(section.pinned ? { [WORKSPACE_PINNED_ATTRIBUTE]: "" } : {})}
    >
      <div
        ref={headerRef}
        data-workspace-heading-row=""
        data-workspace-heading=""
        data-reorder-side={reorderTarget ?? undefined}
        className={cn(
          SIDEBAR_GROUP_HEADING_ROW_CLS,
          renaming && SIDEBAR_GROUP_HEADING_ROW_EDITING_CLS,
        )}
        onPointerDown={(event) => {
          if (renaming) return;
          reorder.begin(event, workspaceId);
        }}
        onContextMenu={(event) => {
          if (renaming) return;
          event.preventDefault();
          void openWorkspaceMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        {renaming ? (
          <WorkspaceNameEditor
            initialName={workspaceName}
            collapsed={collapsed}
            label={t("Rename workspace {name}", { name: workspaceName })}
            hint={naming ? t("Enter saves · Esc undoes") : undefined}
            onCommit={commitName}
            onCancel={cancelName}
          />
        ) : (
          <div
            role="treeitem"
            tabIndex={0}
            data-sidebar-row={workspaceRowId(workspaceId)}
            aria-expanded={!collapsed}
            onClick={(event) => {
              if (event.target === event.currentTarget) onToggleCollapsed();
            }}
            onKeyDown={(event) => {
              if (event.key === "F2") {
                event.preventDefault();
                startRenaming();
                return;
              }
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                openWorkspaceMenuBelow(event.currentTarget);
                return;
              }
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                focusWorkspaceFromHeading();
              }
            }}
            className={SIDEBAR_GROUP_HEADING_CLS}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-workspace-chevron-box=""
                    aria-label={
                      collapsed
                        ? t("Expand {name}", { name: workspaceName })
                        : t("Collapse {name}", { name: workspaceName })
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleCollapsed();
                    }}
                    className={SIDEBAR_GROUP_CHEVRON_BUTTON_CLS}
                  />
                }
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    SIDEBAR_GROUP_CHEVRON_CLS,
                    !collapsed && SIDEBAR_GROUP_CHEVRON_EXPANDED_CLS,
                  )}
                />
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {collapsed ? t("Expand workspace") : t("Collapse workspace")}
              </TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      focusWorkspaceFromHeading();
                    }}
                    className={SIDEBAR_GROUP_LABEL_BUTTON_CLS}
                  />
                }
              >
                {section.icon ? (
                  <span data-workspace-icon="" className="inline-grid shrink-0 place-items-center">
                    <WorkspaceIconGlyph icon={section.icon} className="size-4.5" />
                  </span>
                ) : null}
                <span data-workspace-name="" className={sidebarGroupNameCls(open)}>
                  <HighlightedText text={workspaceName} query={query} />
                </span>
                {section.pinned ? (
                  <PinIcon
                    aria-label="Pinned"
                    data-workspace-pin=""
                    className="size-3 shrink-0 text-secondary-label"
                  />
                ) : null}
                {collapsed && threads.some((thread) => isNeedsYouThread(thread, nowIso)) ? (
                  <span className={SIDEBAR_ROW_TRAILING_CLS} data-heading-trailing="">
                    <span aria-hidden className={SIDEBAR_NEEDS_YOU_DOT_CLS} data-needs-you-dot="" />
                  </span>
                ) : null}
              </TooltipTrigger>
              <TooltipPopup side="bottom" align="start">
                {workspaceName}
              </TooltipPopup>
            </Tooltip>
          </div>
        )}
        {renaming ? null : (
          <span className={SIDEBAR_ROW_ACTIONS_CLS}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={t("New thread in {name}", { name: workspaceName })}
                    onClick={createThread}
                    className={SIDEBAR_GROUP_ACTION_CLS}
                  />
                }
              >
                <PlusIcon aria-hidden className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="top">
                {newThreadShortcut === null
                  ? t("New thread in {name}", { name: workspaceName })
                  : t("New thread in {name} · {shortcut}", {
                      name: workspaceName,
                      shortcut: newThreadShortcut,
                    })}
              </TooltipPopup>
            </Tooltip>
            <button
              ref={actionsButtonRef}
              type="button"
              aria-label={t("Workspace actions for {name}", { name: workspaceName })}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => openWorkspaceMenuBelow(actionsButtonRef.current)}
              className={cn(SIDEBAR_GROUP_ACTION_CLS, menuOpen && "opacity-100")}
            >
              <MoreHorizontalIcon aria-hidden className="size-3.5" />
            </button>
          </span>
        )}
      </div>
      <AnimatedHeight layoutOnly>
        {threads.length === 0 && section.empty && !collapsed && gapIndex === null ? (
          <div data-workspace-empty="" className={cn(SIDEBAR_GROUP_THREADS_CLS, "py-1")}>
            <WorkspaceBranch last onScreen={open} icon={section.icon}>
              <div
                className={cn(
                  "flex items-center gap-2 px-2 text-xs text-secondary-label",
                  dragState !== null && SIDEBAR_EMPTY_DROP_CLS,
                  isDropTarget && SIDEBAR_EMPTY_DROP_TARGET_CLS,
                )}
              >
                <span data-workspace-empty-label="" className="min-w-0 flex-1 truncate">
                  {t("No threads yet")}
                </span>
                <button type="button" onClick={createThread} className={SIDEBAR_EMPTY_ACTION_CLS}>
                  New thread
                </button>
              </div>
            </WorkspaceBranch>
          </div>
        ) : shownThreads.length === 0 && gapIndex === null ? null : (
          <div data-workspace-guide="" ref={listRef} className={SIDEBAR_GROUP_THREADS_CLS}>
            {railItems.map((item, index) => {
              const last = index === railItems.length - 1;
              if (item === "gap") {
                // The slot is empty space the rows slide apart to make. Only an empty workspace
                // has nothing to slide, so its slot gets an outline to show where the thread lands.
                const emptyWorkspace = shownThreads.length === 0;
                return (
                  <WorkspaceBranch
                    key="rail-gap"
                    last={last}
                    onScreen={open}
                    icon={section.icon}
                    data-rail-gap=""
                  >
                    <div
                      aria-hidden
                      className={
                        emptyWorkspace
                          ? cn(SIDEBAR_EMPTY_DROP_CLS, SIDEBAR_EMPTY_DROP_TARGET_CLS)
                          : ""
                      }
                      style={{ height: liftedCardHeight() ?? RAIL_GAP_DEFAULT_PX }}
                    />
                  </WorkspaceBranch>
                );
              }
              const { thread, key } = item;
              return (
                <WorkspaceBranch
                  key={thread.id}
                  last={last}
                  onScreen={open}
                  icon={section.icon}
                  closed={key === liftedKey}
                  {...{ [RAIL_ROW_ATTRIBUTE]: key }}
                  {...((thread.pinnedAt ?? null) === null
                    ? {}
                    : { [RAIL_ROW_PINNED_ATTRIBUTE]: "" })}
                >
                  <ThreadCard
                    workspaceId={workspaceId}
                    thread={thread}
                    query={query}
                    providerEntries={
                      providerEntriesByEnvironment.get(thread.environmentId) ??
                      EMPTY_PROVIDER_ENTRIES
                    }
                    nowIso={nowIso}
                    focused={open && focusedThreadKey === key}
                    selected={selection.selectedThreadKeys.has(key)}
                    dragging={dragging?.threadId === thread.id}
                    runningSubagents={runningSubagents.get(subagentParentKey(thread)) ?? 0}
                    projectTitle={projectTitleOf(thread)}
                    timeLabel={
                      thread.settledOverride === "settled"
                        ? closedAgeLabel(thread, Date.parse(nowIso))
                        : null
                    }
                    treeParent={workspaceRowId(workspaceId)}
                    onOpen={() => onOpenThread(thread)}
                    onSelect={(input) => onSelectThread(thread, input)}
                    onClose={() => onCloseThread(thread)}
                    onHold={(preset) => onHoldThread(thread, preset)}
                    onPickHoldTime={onPickHoldTime}
                    onRename={(title) => onRenameThread(thread, title)}
                    onSetAutoClose={(enabled) => onSetAutoClose(thread, enabled)}
                    onDropOnThread={dropOnThisWorkspace}
                    resolveDropTarget={resolveDropTarget}
                    workspaceMove={workspaceMoveFor(thread)}
                    handleNewThread={handleNewThread}
                  />
                </WorkspaceBranch>
              );
            })}
          </div>
        )}
      </AnimatedHeight>
    </div>
  );
}

function sameThreadRowList(
  previous: ReadonlyArray<EnvironmentThreadShell>,
  next: ReadonlyArray<EnvironmentThreadShell>,
): boolean {
  return (
    previous === next ||
    (previous.length === next.length && previous.every((t, i) => t === next[i]))
  );
}

function sameWorkspaceSection(
  previous: SidebarWorkspaceSection,
  next: SidebarWorkspaceSection,
): boolean {
  return (
    previous.workspaceId === next.workspaceId &&
    previous.name === next.name &&
    previous.pinned === next.pinned &&
    previous.hidden === next.hidden &&
    previous.empty === next.empty &&
    workspaceIconKey(previous.icon) === workspaceIconKey(next.icon) &&
    sameThreadRowList(previous.threads, next.threads) &&
    sameThreadRowList(previous.needsYouThreads, next.needsYouThreads)
  );
}

function sameHiddenWorkspaces(
  previous: ReadonlyArray<SidebarWorkspaceSection>,
  next: ReadonlyArray<SidebarWorkspaceSection>,
): boolean {
  return (
    previous === next ||
    (previous.length === next.length &&
      previous.every(
        (section, index) =>
          section.workspaceId === next[index]?.workspaceId && section.name === next[index]?.name,
      ))
  );
}

function sameSubagentCounts(
  previous: ReadonlyMap<string, number>,
  next: ReadonlyMap<string, number>,
): boolean {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const [key, count] of next) if (previous.get(key) !== count) return false;
  return true;
}

/**
 * The workspaces a row's "Move to workspace" menu offers, as one comparable value: a workspace
 * added, renamed or deleted elsewhere changes this string, while a store update that leaves
 * them alone does not. Ids and names only, since those are all the menu draws.
 */
function workspaceMoveTargetsSignature(sections: ReadonlyArray<SidebarWorkspaceSection>): string {
  return JSON.stringify(sections.map((section) => [section.workspaceId, section.name]));
}

/**
 * A group repaints only when its workspace, its rows or its state change. Handlers are left
 * out: they capture stable rail callbacks and the workspace, and every change that would make
 * them stale is one of the compared values.
 */
function sameWorkspaceGroupProps(
  previous: SidebarWorkspaceGroupProps,
  next: SidebarWorkspaceGroupProps,
): boolean {
  return (
    sameWorkspaceSection(previous.section, next.section) &&
    previous.query === next.query &&
    previous.open === next.open &&
    previous.naming === next.naming &&
    previous.collapsed === next.collapsed &&
    previous.previousWorkspaceId === next.previousWorkspaceId &&
    previous.nextWorkspaceId === next.nextWorkspaceId &&
    sameHiddenWorkspaces(previous.hiddenWorkspaces, next.hiddenWorkspaces) &&
    previous.moveTargetsSignature === next.moveTargetsSignature &&
    previous.focusedThreadKey === next.focusedThreadKey &&
    previous.providerEntriesByEnvironment === next.providerEntriesByEnvironment &&
    previous.projectTitleOf === next.projectTitleOf &&
    previous.nowIso === next.nowIso &&
    previous.selection === next.selection &&
    sameSubagentCounts(previous.runningSubagents, next.runningSubagents) &&
    previous.dragging === next.dragging &&
    previous.reorder.drag === next.reorder.drag &&
    previous.handleNewThread === next.handleNewThread &&
    previous.railOrder?.sort === next.railOrder?.sort
  );
}

export const SidebarWorkspaceGroup = memo(SidebarWorkspaceGroupRow, sameWorkspaceGroupProps);
// The render counter names components by this, and the group is still "SidebarWorkspaceGroup"
// to the rail.
(SidebarWorkspaceGroupRow as { displayName?: string }).displayName = "SidebarWorkspaceGroup";
