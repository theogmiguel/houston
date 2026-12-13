import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@houston-app/client-runtime/environment";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { canSnooze, threadWokeAt } from "@houston-app/client-runtime/state/thread-settled";
import { useLocation } from "@tanstack/react-router";
import {
  AlarmClockOffIcon,
  ClockIcon,
  FolderIcon,
  MoreHorizontalIcon,
  Undo2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useContext,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import {
  useThreadActionMenu,
  type ThreadActionMenuWorkspaceInput,
} from "../../hooks/useThreadActionMenu";
import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { useClientSettings } from "../../hooks/useSettings";
import { resolveThreadRowState } from "../../threads/sidebarModel";
import { sweepActionProps } from "../../threads/rowActionSweep";
import { useThreadMembershipStore } from "../../layout/threadMembership";
import { useIsPhone } from "../../mobile/usePhone";
import { isThreadDraggable } from "../../threads/workspaceDrop";
import {
  beginThreadDrag,
  dragSourceWorkspaceId,
  useThreadDropZone,
  type ThreadDragPoint,
  type ThreadDropTarget,
  type WorkspaceDragSource,
} from "../../threads/threadDrag";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { resolveRowPullRequest } from "../../threads/rowPullRequest";
import { isThreadRoutePathname } from "../../threadRoutes";
import { cn } from "../../lib/utils";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { SidebarProviderStack, type SidebarProviderEntry } from "./SidebarProviderStack";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MOTION_FEEDBACK, MOTION_FEEDBACK_OPACITY } from "../ui/motion-recipes";
import { RowMeta, RowMetaItem, RowMetaSpacer } from "../ui/sidebar-row-meta";
import {
  FOCUS_ACTION_CLS,
  FOCUS_ROW_CLS,
  ROW_ACTIONS_REVEAL,
  ROW_ACTIONS_VISIBLE,
  ROW_STATUS_HIDDEN,
  ROW_STATUS_RECEDE,
} from "../ui/sidebar";
import {
  SIDEBAR_MENU_HEADING_CLS,
  SIDEBAR_MENU_HINT_CLS,
  SIDEBAR_PROJECT_ICON_BOX_CLS,
  SIDEBAR_SEARCH_MARK_CLS,
  SIDEBAR_SR_ONLY_CLS,
  SIDEBAR_TABULAR_CLS,
  SIDEBAR_THREAD_ICON_ACTION_CLS,
  SIDEBAR_THREAD_PROJECT_CLS,
  SIDEBAR_THREAD_ROW_INDENT_CLS,
  SIDEBAR_THREAD_TEXT_ACTION_CLS,
  SIDEBAR_THREAD_TITLE_BUTTON_CLS,
  SIDEBAR_THREAD_TITLE_REGENERATING_CLS,
  sidebarThreadRowCls,
} from "../ui/sidebar-sections";
import {
  ROW_SCROLL_MARGIN_CLS,
  ROW_TITLE_TEXT_CLS,
  ROW_TITLE_WRAP_CLS,
} from "../ui/sidebar-rail-recipes";
import {
  SIDEBAR_THREAD_META_TEXT_CLASS,
  SIDEBAR_THREAD_STATUS_CLASS,
  SIDEBAR_THREAD_TAG_CLASS,
} from "../ui/thread-tag-recipes";
import { ThreadStatusKindGlyph } from "../ui/thread-state-glyph";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { RowActionSweepContext } from "./rowActionSweepContext";
import { useSearchHighlight } from "./sidebarSearchResults";
import { ThreadHoverCard } from "./threadHoverCard";
import { JumpHintBadge, useThreadJumpHint } from "./threadJumpHints";
import { ThreadRowPullRequestBadge } from "./ThreadRowPullRequestBadge";
import { ThreadTimeText } from "./SidebarRowTime";
import { threadHasStatus, ThreadStatusWord } from "./threadStatusMark";
import { ThreadTitleInput } from "./threadTitleInput";
import {
  ThreadCheckoutMark,
  ThreadDraftItem,
  ThreadEnvironmentItem,
  ThreadTerminalItem,
} from "./threadRowIndicators";
import { useSidebarRowLayout, useThreadEnvironmentInfo } from "./sidebarRowLayoutContext";
import { IssueGlyph } from "../issue/issuePresentation";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import {
  resolveSidebarRowLines,
  type SidebarRowToken,
  type SidebarRowVisibleLine,
} from "../../threads/sidebarRowLayout";
import { ThreadBulkMenuContext } from "./useBulkThreadMenu";
import { useProjectFilterLookup } from "./ProjectFilterPicker";
import { useRowFileDrop } from "./useRowFileDrop";
import { useT } from "~/i18n/useT";
import { threadWaitReason } from "@houston-app/client-runtime/state/thread-waiting";

// The waiting line, its popover and its shell readers load after the row first needs them.
const ThreadWaitingLine = lazy(() =>
  import("../chat/ThreadWaitingLine").then((module) => ({
    default: module.ThreadWaitingLine,
  })),
);

export function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (needle.length === 0) return <>{text}</>;
  const lower = text.toLocaleLowerCase();
  const target = needle.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (;;) {
    const index = lower.indexOf(target, cursor);
    if (index === -1) break;
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(
      <mark key={`${index}-${target}`} className={SIDEBAR_SEARCH_MARK_CLS}>
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    cursor = index + needle.length;
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
}

/** The narrowest a branch name gets before the line drops items: mark, a few characters, an ellipsis. */
const BRANCH_MIN_WIDTH_PX = 56;

/** Branch names every checkout is assumed to treat as the project's default. */
const CONVENTIONAL_DEFAULT_BRANCHES: ReadonlySet<string> = new Set(["main", "master"]);

/** The branch a thread recorded, else the one its checkout (worktree or project folder) has now. */
function useThreadBranch(thread: EnvironmentThreadShell): {
  name: string | null;
  isDefault: boolean;
} {
  const readsCheckout = thread.branch === null;
  const project = useProject(
    readsCheckout && thread.worktreePath === null
      ? scopeProjectRef(thread.environmentId, thread.projectId)
      : null,
  );
  const cwd = thread.worktreePath ?? project?.workspaceRoot ?? null;
  const status = useEnvironmentQuery(
    readsCheckout && cwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          // The row shows the branch name and whether it is the default, both local reads.
          input: { cwd, includeRemote: false },
        })
      : null,
  );
  const name = thread.branch ?? status.data?.refName ?? null;
  const conventional = name !== null && CONVENTIONAL_DEFAULT_BRANCHES.has(name);
  return {
    name,
    isDefault: thread.branch === null ? (status.data?.isDefaultRef ?? conventional) : conventional,
  };
}

const SIDEBAR_ROW_VISIBLE_LINES = ["top", "middle", "bottom"] as const;

/** Items a line may drop behind +N when it runs out of room; the others keep their place. */
const ROW_META_ITEM_IDS: ReadonlySet<string> = new Set([
  "branch",
  "tags",
  "terminals",
  "environment",
  "subagents",
  "issues",
]);

/** Each line keeps the attribute it carried before rows could be arranged. */
const ROW_LINE_ATTRIBUTES: Record<SidebarRowVisibleLine, Record<string, string>> = {
  top: { "data-thread-project-line": "" },
  middle: { "data-thread-title-line": "" },
  bottom: { "data-thread-meta": "" },
};

// Positioned so the actions paint above the faded time; out of flow until the row is hovered or focused.
const ROW_ACTIONS_IN_FLOW = "relative";
const ROW_ACTIONS_OUT_OF_FLOW =
  "absolute top-0 right-0 group-hover/th:relative group-has-[:focus-visible]/th:relative";

/**
 * A thread row of up to three lines whose items follow the sidebar row layout. By default: the
 * project and the status at the right; the title on the full width; the branch and tags, then the
 * terminals, machine, subagents, pull request and provider at the right.
 */
interface ThreadCardProps {
  /** The workspace whose group draws the row; null for a row outside any (Needs you, a shelf). */
  workspaceId: string | null;
  thread: EnvironmentThreadShell;
  query: string;
  providerEntries: ReadonlyMap<string, SidebarProviderEntry>;
  nowIso: string;
  focused: boolean;
  selected: boolean;
  dragging: boolean;
  /** The project's name, on the row's first line. */
  projectTitle: string;
  timeLabel?: string | null;
  shelf?: "snoozed" | "settled" | null;
  runningSubagents?: number;
  /** The row id of the workspace this row sits under, for arrow-key navigation. */
  treeParent?: string | undefined;
  onOpen: () => void;
  /** Opens the thread from its title when the row's own click does something else. */
  onOpenThread?: (() => void) | undefined;
  onSelect: (input: { shiftKey: boolean; toggleKey: boolean }) => void;
  onClose: () => void;
  onHold: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  onPickHoldTime: () => Promise<Pick<SnoozePreset, "snoozedUntil"> | null>;
  onRename: (title: string) => void;
  onSetAutoClose: (enabled: boolean) => void;
  onWake?: () => void;
  onReopen?: () => void;
  onDropOnThread: (source: WorkspaceDragSource, target: ThreadDropTarget) => void;
  /** Where a drag over this row lands in its workspace; absent, the row is a plain drop on it. */
  resolveDropTarget?:
    | ((point: ThreadDragPoint, source: WorkspaceDragSource) => ThreadDropTarget | null)
    | undefined;
  /** Lists the other workspaces in the thread menu; absent hides Move to workspace. */
  workspaceMove?: ThreadActionMenuWorkspaceInput | undefined;
  /** Supplies New thread on branch; absent hides that item. */
  handleNewThread?: NewThreadHandler | undefined;
}

function ThreadCardRow({
  workspaceId,
  thread,
  query,
  providerEntries,
  nowIso,
  focused,
  selected,
  dragging,
  projectTitle,
  timeLabel = null,
  shelf = null,
  runningSubagents = 0,
  treeParent,
  onOpen,
  onOpenThread,
  onSelect,
  onClose,
  onHold,
  onPickHoldTime,
  onRename,
  onSetAutoClose,
  onWake,
  onReopen,
  onDropOnThread,
  resolveDropTarget,
  workspaceMove,
  handleNewThread,
}: ThreadCardProps) {
  const t = useT();
  const openThread = onOpenThread ?? onOpen;
  const [renaming, setRenaming] = useState(false);
  const [actionsHovered, setActionsHovered] = useState(false);
  const [holdMenuOpen, setHoldMenuOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [holdPresets, setHoldPresets] = useState<ReadonlyArray<SnoozePreset>>([]);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { name: branchName } = useThreadBranch(thread);
  const state = resolveThreadRowState(thread, nowIso);
  // The open thread: its chat is the focused tab, or its own route is showing.
  const routeActive = useLocation({
    select: (location) =>
      isThreadRoutePathname(location.pathname, scopeThreadRef(thread.environmentId, thread.id)),
  });
  const active = focused || routeActive;
  const rowPullRequest = resolveRowPullRequest(thread);
  const providerEntry = providerEntries.get(thread.providerInstanceId);
  // Read when the menu opens, not on every render: the presets carry the clock's now.
  const openHoldMenu = (open: boolean) => {
    setHoldMenuOpen(open);
    if (open) {
      setHoldPresets(resolveSnoozePresets(new Date(), timestampFormat, thread.environmentId));
    }
  };
  const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const searchHighlight = useSearchHighlight(threadKey);
  const fileDrop = useRowFileDrop(thread);
  const jumpHint = useThreadJumpHint(threadKey);
  const bulkMenu = useContext(ThreadBulkMenuContext);
  const sweep = useContext(RowActionSweepContext);
  const regeneratingTitle = thread.titleRegeneration != null;
  const canHold = canSnooze(thread, { now: nowIso });
  const actionsVisible = actionsHovered || holdMenuOpen || actionsMenuOpen;
  const [previewOpen, setPreviewOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const actionsButtonRef = useRef<HTMLButtonElement | null>(null);
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const startRename = () => setRenaming(true);
  const timeNode = (
    <span data-thread-time="" className={cn(SIDEBAR_TABULAR_CLS, SIDEBAR_THREAD_META_TEXT_CLASS)}>
      {timeLabel ?? <ThreadTimeText timestamp={thread.latestUserMessageAt ?? thread.updatedAt} />}
    </span>
  );
  const openCardMenu = async (position: { x: number; y: number }) => {
    setActionsMenuOpen(true);
    await openMenu(position).finally(() => setActionsMenuOpen(false));
  };
  const openCardMenuFromButton = () => {
    const rect = actionsButtonRef.current?.getBoundingClientRect();
    if (rect === undefined || rect === null) return;
    void openCardMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  // A selected row in a multi-selection opens the menu for the whole selection.
  const openRowMenu = (position: { x: number; y: number }) => {
    if (selected && bulkMenu !== null) bulkMenu(position);
    else void openCardMenu(position);
  };
  const openCardMenuFromRow = () => {
    const rect = rowRef.current?.getBoundingClientRect();
    if (rect === undefined || rect === null) return;
    openRowMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  const projectFilterLookup = useProjectFilterLookup();
  const { openMenu } = useThreadActionMenu({
    threadRef,
    thread,
    // Resolved when the menu opens, so this row does not depend on the filter's value.
    projectFilter: () =>
      projectFilterLookup?.({
        environmentId: thread.environmentId,
        projectId: thread.projectId,
      }) ?? null,
    onStartRename: startRename,
    handleNewThread,
    workspace: workspaceMove,
    onCloseThread: onClose,
    onHoldThread: (snoozedUntil) => onHold({ snoozedUntil }),
    onSetAutoSettle: onSetAutoClose,
    onReopenThread: onReopen,
    onWakeThread: onWake,
  });

  const applyPreset = (preset: Pick<SnoozePreset, "snoozedUntil"> | undefined) => {
    if (preset !== undefined) onHold(preset);
  };

  // Hidden, not disabled, while the actions are in use: a disabled tooltip ignores the pointer
  // leaving the row, so a hover open still pending would land after the pointer was gone.
  const previewSuppressed = actionsHovered || holdMenuOpen || actionsMenuOpen;

  const isPhone = useIsPhone();
  const parentThreadId = useThreadMembershipStore(
    (store) => store.byThread.get(threadKey)?.parentThreadId ?? null,
  );
  const startRowDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    // The phone shell has no drag; a child follows its parent; an archived or side thread stays put.
    if (renaming || isPhone || !isThreadDraggable(thread, { parentThreadId })) return;
    const target = event.target;
    if (target instanceof Element) {
      if (target.closest("input, textarea, [contenteditable='true']") !== null) return;
      // The title button starts the drag; the row's other controls keep their click.
      const control = target.closest("button, a, [role='button']");
      if (control !== null && !control.hasAttribute("data-card-open")) return;
    }
    beginThreadDrag(event, {
      workspaceId,
      threadId: thread.id,
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      title: thread.title,
    });
  };
  useThreadDropZone(
    rowRef,
    (point, source) => {
      if (
        shelf !== null ||
        workspaceId === null ||
        ("threadId" in source && source.threadId === thread.id)
      ) {
        return null;
      }
      if (resolveDropTarget !== undefined) return resolveDropTarget(point, source);
      return dragSourceWorkspaceId(source) === workspaceId
        ? null
        : { kind: "workspace", workspaceId };
    },
    onDropOnThread,
  );

  // A closed row keeps its "Closed 2h" age even when its last run left an unseen status behind.
  const closedInPlace = shelf === null && thread.settledOverride === "settled";
  const statusShown =
    shelf === null && !closedInPlace && (threadHasStatus(thread, state) || state === "back");
  const backShown = statusShown && state === "back";

  const layout = useSidebarRowLayout();
  const rowCls = cn(
    sidebarThreadRowCls({
      dragging,
      fileDropOver: fileDrop.over,
      selected,
      highlighted: searchHighlight.highlighted,
      active,
      sameHeight: layout.keepLines.length > 0,
    }),
    MOTION_FEEDBACK,
    FOCUS_ROW_CLS,
    SIDEBAR_THREAD_ROW_INDENT_CLS,
    ROW_SCROLL_MARGIN_CLS,
  );
  const environmentInfo = useThreadEnvironmentInfo(thread);
  const terminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const hasDraft = useThreadHasUnsentDraft(threadRef) && !focused;
  const issueCount = thread.issues?.length ?? 0;
  const tags = thread.tags ?? [];
  const worktreeShown = Boolean(thread.worktreePath?.trim());
  const subagentsLabel =
    runningSubagents === 1
      ? t("1 subagent running")
      : t("{count} subagents running", { count: runningSubagents });
  const hasContent = (token: SidebarRowToken): boolean => {
    switch (token.id) {
      case "branch":
        return branchName !== null || worktreeShown;
      case "tags":
        return tags.length > 0;
      case "terminals":
        return terminalIds.length > 0;
      case "subagents":
        return runningSubagents > 0;
      case "pullRequest":
        return rowPullRequest !== null;
      case "issues":
        return issueCount > 0;
      case "environment":
        return environmentInfo.remote || (token.form === "wide" && environmentInfo.multiple);
      default:
        return true;
    }
  };
  const visibleLines = SIDEBAR_ROW_VISIBLE_LINES.filter((name) =>
    layout[name].some((token) => token.id === "title"),
  );
  const titleLine = visibleLines[0] ?? "middle";
  const titleToken = layout[titleLine].find((token) => token.id === "title");
  const titleForm = titleToken?.form === "wrap" ? "wrap" : "truncate";
  const resolvedLines = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: layout.keepLines,
    hasContent,
  });
  // The draft mark is fixed to the meta line, so a draft keeps that line open.
  const shownLines = {
    ...resolvedLines,
    bottom:
      resolvedLines.bottom ?? (hasDraft ? layout.bottom.filter((t) => t.id !== "agents") : null),
  };
  const timeAtEnd = !SIDEBAR_ROW_VISIBLE_LINES.some((name) =>
    layout[name].some((token) => token.id === "time"),
  );
  // One derivation per row: the line below renders it instead of reading the shell again.
  const waitingReason = threadWaitReason(thread);

  // Status (or age) and hover actions share one cell, which travels with the time item.
  const timeCell = (atEnd: boolean) => (
    <>
      {/* Back is a button: it stays beside the swapped cell, never under the hover actions. */}
      {backShown ? (
        <span className={cn("flex shrink-0 items-center", atEnd && "ml-auto")}>
          <ThreadStatusWord thread={thread} state={state} nowIso={nowIso} />
        </span>
      ) : null}
      {/* Status (or age) and hover actions share one cell; hidden actions leave the flow. */}
      <span
        className={cn(
          "relative grid h-4 shrink-0 grid-rows-1 items-center justify-items-end",
          backShown ? "ml-1" : atEnd && "ml-auto",
        )}
      >
        <span
          className={cn(
            "col-start-1 row-start-1 flex min-w-7 items-center justify-end",
            ROW_STATUS_RECEDE,
            MOTION_FEEDBACK_OPACITY,
            actionsVisible && ROW_STATUS_HIDDEN,
          )}
        >
          {jumpHint !== null ? (
            <JumpHintBadge label={jumpHint} />
          ) : shelf === "snoozed" ? (
            <span data-thread-held="" className={SIDEBAR_THREAD_STATUS_CLASS}>
              <span
                role="img"
                aria-label={t("On hold")}
                className="inline-grid size-3.5 shrink-0 place-items-center"
              >
                <ThreadStatusKindGlyph kind="back" />
              </span>
              {timeNode}
            </span>
          ) : shelf !== null ? (
            timeNode
          ) : backShown ? null : statusShown ? (
            <ThreadStatusWord thread={thread} state={state} nowIso={nowIso} />
          ) : (
            timeNode
          )}
        </span>
        <span
          className={cn(
            "col-start-1 row-start-1 flex h-5 items-center gap-0.5",
            MOTION_FEEDBACK_OPACITY,
            actionsVisible ? ROW_ACTIONS_IN_FLOW : ROW_ACTIONS_OUT_OF_FLOW,
            actionsVisible ? ROW_ACTIONS_VISIBLE : ROW_ACTIONS_REVEAL,
          )}
          onMouseEnter={() => setActionsHovered(true)}
          onMouseLeave={() => setActionsHovered(false)}
        >
          {shelf !== null ? (
            <button
              type="button"
              aria-label={shelf === "snoozed" ? t("Wake thread now") : t("Reopen thread")}
              {...sweepActionProps(shelf === "snoozed" ? "wake" : "reopen")}
              onPointerDown={(event) =>
                sweep?.(event, shelf === "snoozed" ? "wake" : "reopen", threadKey)
              }
              onClick={shelf === "snoozed" ? onWake : onReopen}
              className={cn(SIDEBAR_THREAD_TEXT_ACTION_CLS, FOCUS_ACTION_CLS)}
            >
              {shelf === "snoozed" ? (
                <>
                  <AlarmClockOffIcon aria-hidden className="size-3.5" />
                  {t("Wake")}
                </>
              ) : (
                <>
                  <Undo2Icon aria-hidden className="size-3.5" />
                  {t("Reopen")}
                </>
              )}
            </button>
          ) : (
            <>
              {canHold ? (
                <Menu onOpenChange={openHoldMenu}>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label={t("Hold")}
                        className={cn(SIDEBAR_THREAD_ICON_ACTION_CLS, FOCUS_ACTION_CLS)}
                      >
                        <ClockIcon aria-hidden className="size-3.5" />
                      </button>
                    }
                  />
                  <MenuPopup side="bottom" align="end">
                    <HoldMenuItems
                      presets={holdPresets}
                      onPick={applyPreset}
                      onPickTime={onPickHoldTime}
                    />
                  </MenuPopup>
                </Menu>
              ) : null}
              <button
                type="button"
                aria-label={t("Close thread")}
                {...sweepActionProps("close")}
                onPointerDown={(event) => sweep?.(event, "close", threadKey)}
                onClick={onClose}
                className={cn(SIDEBAR_THREAD_TEXT_ACTION_CLS, FOCUS_ACTION_CLS)}
              >
                <XIcon aria-hidden className="size-3.5" />
                {t("Close")}
              </button>
              <button
                ref={actionsButtonRef}
                type="button"
                aria-label={t("Thread actions for {title}", { title: thread.title })}
                aria-haspopup="menu"
                onClick={openCardMenuFromButton}
                className={cn(SIDEBAR_THREAD_ICON_ACTION_CLS, FOCUS_ACTION_CLS)}
              >
                <MoreHorizontalIcon aria-hidden className="size-3.5" />
              </button>
            </>
          )}
        </span>
      </span>
    </>
  );
  const titleTextWidthCls = titleForm === "wrap" ? ROW_TITLE_WRAP_CLS : "min-w-0 flex-1 truncate";
  const titleNode = () => (
    <>
      {renaming ? (
        <ThreadTitleInput
          title={thread.title}
          onCommit={(next) => {
            setRenaming(false);
            onRename(next);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <button
          type="button"
          data-card-open=""
          onClick={(event) => {
            if (shelf === null && (event.shiftKey || event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              onSelect({
                shiftKey: event.shiftKey,
                toggleKey: event.metaKey || event.ctrlKey,
              });
              return;
            }
            // The second click of a double-click renames; it must not open the thread again.
            if (isTrailingDoubleClick(event.detail)) return;
            openThread();
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            startRename();
          }}
          onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
            if (event.key === "F2") {
              event.preventDefault();
              startRename();
            }
          }}
          aria-current={active ? "true" : undefined}
          className={SIDEBAR_THREAD_TITLE_BUTTON_CLS}
        >
          <span
            className={cn(
              titleTextWidthCls,
              ROW_TITLE_TEXT_CLS,
              regeneratingTitle && SIDEBAR_THREAD_TITLE_REGENERATING_CLS,
            )}
          >
            <HighlightedText text={thread.title} query={query} />
          </span>
        </button>
      )}
    </>
  );

  const metaItem = (token: SidebarRowToken): ReactNode => {
    switch (token.id) {
      case "branch":
        if (branchName !== null) {
          return (
            <RowMetaItem
              key={token.key}
              label={`Branch ${branchName}`}
              {...(token.form === "compact" ? {} : { minWidth: BRANCH_MIN_WIDTH_PX })}
            >
              <span data-thread-branch="" className="inline-flex min-w-0 items-center gap-1">
                <ThreadCheckoutMark thread={thread} />
                {token.form === "compact" ? null : (
                  <span className="min-w-0 truncate">{branchName}</span>
                )}
              </span>
            </RowMetaItem>
          );
        }
        return worktreeShown ? (
          <RowMetaItem key={token.key} label="Worktree">
            <ThreadCheckoutMark thread={thread} />
          </RowMetaItem>
        ) : null;
      case "tags":
        return (
          <Fragment key={token.key}>
            {tags.map((tag) => (
              <RowMetaItem key={tag} label={`#${tag}`} dropsFirst>
                <span data-thread-tag="" className={SIDEBAR_THREAD_TAG_CLASS}>
                  #{tag}
                </span>
              </RowMetaItem>
            ))}
          </Fragment>
        );
      case "terminals":
        return <ThreadTerminalItem key={token.key} thread={thread} onActivate={onOpen} />;
      case "environment":
        return (
          <ThreadEnvironmentItem
            key={token.key}
            thread={thread}
            info={environmentInfo}
            form={token.form === "wide" ? "wide" : "compact"}
          />
        );
      case "subagents":
        return runningSubagents > 0 ? (
          <RowMetaItem key={token.key} dropsFirst label={subagentsLabel}>
            <span
              role="img"
              aria-label={subagentsLabel}
              className={cn("inline-flex shrink-0 items-center gap-1", SIDEBAR_TABULAR_CLS)}
            >
              <UsersIcon aria-hidden className="size-3.5 shrink-0" />
              <span aria-hidden>{runningSubagents}</span>
            </span>
          </RowMetaItem>
        ) : null;
      case "issues": {
        const label =
          issueCount === 1
            ? t("1 linked issue")
            : t("{count} linked issues", { count: issueCount });
        return issueCount > 0 ? (
          <RowMetaItem key={token.key} dropsFirst label={label}>
            <span
              role="img"
              aria-label={label}
              data-thread-issues=""
              className={cn("inline-flex shrink-0 items-center gap-1", SIDEBAR_TABULAR_CLS)}
            >
              <IssueGlyph.issue aria-hidden className="size-3.5 shrink-0" />
              <span aria-hidden>{issueCount}</span>
            </span>
          </RowMetaItem>
        ) : null;
      }
      default:
        return null;
    }
  };

  const fixedItem = (token: SidebarRowToken): ReactNode => {
    switch (token.id) {
      case "projectName":
        return (
          <span
            key={token.key}
            data-thread-project=""
            className={cn("flex min-w-0 items-center gap-1.5", SIDEBAR_THREAD_META_TEXT_CLASS)}
          >
            <span aria-hidden className={SIDEBAR_PROJECT_ICON_BOX_CLS}>
              <FolderIcon className="size-3" />
            </span>
            <span className={SIDEBAR_THREAD_PROJECT_CLS}>{projectTitle}</span>
          </span>
        );
      case "title":
        return <Fragment key={token.key}>{titleNode()}</Fragment>;
      case "time":
        return <Fragment key={token.key}>{timeCell(false)}</Fragment>;
      case "pullRequest":
        return rowPullRequest === null ? null : (
          <span key={token.key} data-thread-pr-slot="" className="inline-flex shrink-0">
            <ThreadRowPullRequestBadge
              threadRef={threadRef}
              pullRequest={rowPullRequest}
              pullRequestCount={thread.pullRequests.length}
              onOpenThread={onOpen}
            />
          </span>
        );
      case "agents":
        // A fixed slot, so the marks line up under the statuses whatever the row carries; a thread
        // with no known provider has nothing to line up and leaves no slot.
        return providerEntry !== undefined ? (
          <span
            key={token.key}
            data-thread-provider-mark=""
            className="inline-grid size-4 shrink-0 place-items-center"
          >
            <SidebarProviderStack
              thread={thread}
              providerEntryByInstanceId={providerEntries}
              quiet
            />
          </span>
        ) : null;
      default:
        return null;
    }
  };

  // Items that may drop behind +N sit in a RowMeta; the rest keep their place beside it.
  const renderLine = (tokens: ReadonlyArray<SidebarRowToken>, withDraft: boolean): ReactNode[] => {
    const entries: Array<SidebarRowToken | "draft"> = [...tokens];
    if (withDraft) {
      const terminals = entries.findIndex((entry) => entry !== "draft" && entry.id === "terminals");
      const afterSpacer =
        entries.findLastIndex((entry) => entry !== "draft" && entry.id === "spacer") + 1;
      entries.splice(
        terminals >= 0 ? terminals : afterSpacer > 0 ? afterSpacer : entries.length,
        0,
        "draft",
      );
    }
    const out: ReactNode[] = [];
    let run: Array<SidebarRowToken | "draft"> = [];
    const flush = () => {
      if (run.length === 0) return;
      const droppable = run.some((entry) => entry === "draft" || ROW_META_ITEM_IDS.has(entry.id));
      const first = run[0];
      const key = first === "draft" ? "draft" : (first?.key ?? "run");
      out.push(
        droppable ? (
          <RowMeta key={`meta-${key}`}>
            {run.map((entry) =>
              entry === "draft" ? (
                <ThreadDraftItem key="draft" thread={thread} focused={focused} />
              ) : entry.id === "spacer" ? (
                <RowMetaSpacer key={entry.key} />
              ) : (
                metaItem(entry)
              ),
            )}
          </RowMeta>
        ) : (
          run.map((entry) =>
            entry === "draft" ? null : (
              <span key={entry.key} aria-hidden data-thread-spacer="" className="min-w-0 flex-1" />
            ),
          )
        ),
      );
      run = [];
    };
    for (const entry of entries) {
      if (entry === "draft" || entry.id === "spacer" || ROW_META_ITEM_IDS.has(entry.id)) {
        run.push(entry);
      } else {
        flush();
        out.push(fixedItem(entry));
      }
    }
    flush();
    return out;
  };

  const lineCls = (name: SidebarRowVisibleLine) => {
    const holdsTitle = name === titleLine;
    return cn(
      "flex min-w-0 items-center gap-2",
      SIDEBAR_THREAD_META_TEXT_CLASS,
      holdsTitle
        ? renaming
          ? "h-auto items-start"
          : titleForm === "wrap"
            ? "min-h-5"
            : "h-5"
        : "h-4",
    );
  };

  return (
    <Tooltip open={previewOpen && !previewSuppressed} onOpenChange={setPreviewOpen}>
      <TooltipTrigger
        render={
          <div
            ref={(element) => {
              rowRef.current = element;
              searchHighlight.attach(element);
            }}
            data-search-highlighted={searchHighlight.highlighted || undefined}
            data-file-drop-over={fileDrop.over || undefined}
            {...fileDrop.handlers}
            onPointerDown={startRowDrag}
            tabIndex={-1}
            data-thread-key={threadKey}
            data-thread-row=""
            data-sidebar-row={threadKey}
            data-sidebar-parent={treeParent}
            data-thread-current={active ? "" : undefined}
            aria-busy={regeneratingTitle || undefined}
            onContextMenu={(event) => {
              if (renaming) return;
              event.preventDefault();
              openRowMenu({ x: event.clientX, y: event.clientY });
            }}
            onKeyDown={(event) => {
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                openCardMenuFromRow();
                return;
              }
              // The row's own keys; its buttons keep theirs.
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                if (shelf === null && (event.shiftKey || event.metaKey || event.ctrlKey)) {
                  onSelect({ shiftKey: event.shiftKey, toggleKey: event.metaKey || event.ctrlKey });
                } else {
                  onOpen();
                }
              } else if (event.key === "F2") {
                event.preventDefault();
                startRename();
              }
            }}
            onClick={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest("button, input, [role='button'], [role='menu']") !== null
              ) {
                return;
              }
              if (shelf === null && (event.shiftKey || event.metaKey || event.ctrlKey)) {
                onSelect({ shiftKey: event.shiftKey, toggleKey: event.metaKey || event.ctrlKey });
                return;
              }
              onOpen();
            }}
            className={rowCls}
          />
        }
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {SIDEBAR_ROW_VISIBLE_LINES.map((name) => {
            const tokens = shownLines[name];
            if (tokens === null) return null;
            return (
              <div
                key={name}
                data-thread-line={name}
                {...ROW_LINE_ATTRIBUTES[name]}
                className={lineCls(name)}
              >
                {renderLine(tokens, name === "bottom" && hasDraft)}
                {name === "top" && timeAtEnd ? timeCell(true) : null}
              </div>
            );
          })}
          {waitingReason === null ? null : (
            <Suspense fallback={null}>
              <ThreadWaitingLine
                thread={thread}
                reason={waitingReason}
                variant="sidebar"
                className="h-4 ps-1"
              />
            </Suspense>
          )}
        </div>{" "}
        {selected ? (
          <span className={SIDEBAR_SR_ONLY_CLS} aria-live="polite">
            Selected
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom" align="start" className="max-w-65">
        <ThreadHoverCard
          thread={thread}
          workspaceTitle={projectTitle}
          providerEntries={providerEntries}
          branchName={branchName}
        />
      </TooltipPopup>
    </Tooltip>
  );
}

/** The back word's instant: only a row that says "Back" reads the clock for it. */
function backWordAt(row: ThreadCardProps): string | null {
  return threadWokeAt(row.thread, { now: row.nowIso }) ?? row.thread.unsettledAt;
}

/** Whether the two move-to-workspace menus offer the same workspaces. */
function sameWorkspaceMove(
  previous: ThreadActionMenuWorkspaceInput | undefined,
  next: ThreadActionMenuWorkspaceInput | undefined,
): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  if (previous.targets.length !== next.targets.length) return false;
  return previous.targets.every(
    (target, index) =>
      target.workspaceId === next.targets[index]?.workspaceId &&
      target.name === next.targets[index]?.name,
  );
}

/**
 * Rows re-render only when something they draw changes. Handlers are left out on purpose:
 * they are rebuilt each render but capture only the row's thread, the workspace id and the
 * rail's latest-stable callbacks, so a kept copy still dispatches with current state.
 */
function sameThreadCardProps(previous: ThreadCardProps, next: ThreadCardProps): boolean {
  if (
    previous.workspaceId !== next.workspaceId ||
    previous.thread !== next.thread ||
    previous.query !== next.query ||
    previous.providerEntries !== next.providerEntries ||
    previous.focused !== next.focused ||
    previous.selected !== next.selected ||
    previous.dragging !== next.dragging ||
    previous.projectTitle !== next.projectTitle ||
    previous.timeLabel !== next.timeLabel ||
    previous.shelf !== next.shelf ||
    previous.runningSubagents !== next.runningSubagents ||
    previous.treeParent !== next.treeParent ||
    !sameWorkspaceMove(previous.workspaceMove, next.workspaceMove)
  ) {
    return false;
  }
  if (previous.nowIso === next.nowIso) return true;
  // The minute moved: keep the row unless one of its time-derived values did.
  return (
    resolveThreadRowState(previous.thread, previous.nowIso) ===
      resolveThreadRowState(next.thread, next.nowIso) &&
    canSnooze(previous.thread, { now: previous.nowIso }) ===
      canSnooze(next.thread, { now: next.nowIso }) &&
    backWordAt(previous) === backWordAt(next)
  );
}

export const ThreadCard = memo(ThreadCardRow, sameThreadCardProps);
// The render counter names components by this, and the row is still "ThreadCard" to the rail.
(ThreadCardRow as { displayName?: string }).displayName = "ThreadCard";

export function HoldMenuItems({
  presets,
  onPick,
  onPickTime,
}: {
  presets: ReadonlyArray<SnoozePreset>;
  onPick: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  onPickTime: () => Promise<Pick<SnoozePreset, "snoozedUntil"> | null>;
}) {
  const t = useT();
  return (
    <>
      <div className={SIDEBAR_MENU_HEADING_CLS}>{t("Hold until")}</div>
      {presets.map((preset) => (
        <MenuItem key={preset.id} onClick={() => onPick(preset)}>
          {preset.label}
          <span className={SIDEBAR_MENU_HINT_CLS}>{preset.whenLabel}</span>
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        onClick={() => {
          void (async () => {
            const picked = await onPickTime();
            if (picked !== null) onPick(picked);
          })();
        }}
      >
        {t("Pick a time…")}
      </MenuItem>
    </>
  );
}
