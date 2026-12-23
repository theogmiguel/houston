import { formatAttachmentUploadProgress } from "../lib/attachmentUploadState";
import { useT } from "~/i18n/useT";
import { useAttachmentUploadStore } from "../lib/attachmentUploadQueue";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { formatFilePathForClipboard } from "@houston-app/client-runtime/media-actions";
import { readLocalApi } from "../localApi";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { ComposerContextLabel, ContextChevron } from "./ComposerContextLabel";
import { scopeProjectRef, scopeThreadRef } from "@houston-app/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@houston-app/contracts";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  FolderGit2Icon,
  FolderGitIcon,
  FolderIcon,
  LaptopIcon,
  PlusIcon,
  ScaleIcon,
} from "lucide-react";
import {
  type Ref,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  memo,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { useComposerDraftStore, useComposerThreadDraft, type DraftId } from "../composerDraftStore";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { useProject, useQuietThreadShell, useThreadShellsForProjectRefs } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { vcsEnvironment } from "../state/vcs";
import {
  ADD_TO_MACHINE_LABEL_CLASS,
  type EnvMode,
  type EnvironmentOption,
  resolveBranchToolbarValue,
  resolveContextStripLabelsCompact,
  resolveContextStripLabelsNarrow,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  BranchToolbarBranchSelector,
  type BranchToolbarBranchSelectorHandle,
} from "./BranchToolbarBranchSelector";
import { BranchToolbarEnvironmentSelector } from "./BranchToolbarEnvironmentSelector";
import { openAddProjectToMachine } from "./AddProjectToMachineDialog";
import { type AddProjectTarget, useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { BranchToolbarEnvModeSelector } from "./BranchToolbarEnvModeSelector";
import { PreviousWorktreeItemContent } from "./PreviousWorktreeItemContent";
import { ThreadDetailsControl } from "./chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./chat/threadDetailsPanelStyles";
import { ComposerControl } from "./chat/ComposerControl";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { CornerIconBadge } from "./ui/corner-icon-badge";
import { DETAILS_ROW_END_CLS } from "./ui/thread-details-recipes";
import { Separator } from "./ui/separator";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { MiddleTruncate } from "./ui/middle-truncate";
import { ComposerSurface } from "./chat/ComposerSurface";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import {
  CHIP_LABEL_ICON_ONLY_CLS,
  CONTEXT_CHIP_BRANCH_CLS,
  CONTEXT_CHIP_CHEVRON_CLS,
  CONTEXT_CHIP_BRANCH_MONO_CLS,
  CONTEXT_CHIP_LOCKED_CLS,
  CONTEXT_RUN_HIDDEN_WIDE_CLS,
  CONTEXT_CHIP_PANEL_CLS,
  CONTEXT_CHIP_TRIGGER_CLS,
} from "./ui/composer-anatomy-recipes";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";

export interface BranchToolbarHandle {
  openBranchPicker: () => void;
  usePreviousWorktree: () => void;
}

interface BranchToolbarProps {
  layout?: "composer" | "panel";
  /**
   * The strip under the card, the chips folded into the composer's own toolbar, or the tray
   * attached to the top of a wide composer.
   */
  variant?: "strip" | "inline" | "tray";
  /** The composer measured itself narrow: the workspace controls collapse into one chip. */
  forceNarrow?: boolean;
  /** The folded workspace chip shows its icon and chevron only; its label stays in the tooltip. */
  workspaceIconOnly?: boolean;
  /** The pull request chip shows its mark only. */
  prIconOnly?: boolean;
  panelSection?: "all" | "machine" | "workspace" | "run" | "branch";
  /** The workspace row is hidden: the machine row's icon marks local checkout or worktree. */
  badgeWorkspaceMode?: boolean;
  /** The screen already names the project next to the composer. */
  hideProjectLabel?: boolean;
  forceNewWorktree?: boolean;
  ref?: Ref<BranchToolbarHandle>;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  showGitControls: boolean;
  draftId?: DraftId;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
  /** Shown at the end of the composer strip, such as the new thread's permissions. */
  trailing?: ReactNode;
  availableEnvironments?: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
}

function showWorkspaceContextMenu(
  event: ReactMouseEvent,
  workspacePath: string,
  t: (source: string) => string,
) {
  const api = readLocalApi();
  if (!api) return;
  event.preventDefault();
  event.stopPropagation();
  void api.contextMenu
    .show([{ id: "copy-path", label: t("Copy full path"), icon: "copy" }], {
      x: event.clientX,
      y: event.clientY,
    })
    .then((action) => {
      if (action !== "copy-path") return;
      const clipboardPath = formatFilePathForClipboard(workspacePath);
      void writeTextToClipboard(clipboardPath, "workspace path").then(
        (didCopy) => {
          if (didCopy) {
            toastManager.add({
              type: "success",
              title: t("Path copied"),
              description: clipboardPath,
            });
          }
        },
        (error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Failed to copy path"),
              description: error instanceof Error ? error.message : t("An error occurred."),
            }),
          );
        },
      );
    });
}

interface RunContextSelectorProps {
  /** The toolbar chip and the `run` row hold both choices; the others show one each. */
  mode?: "toolbar" | "machine" | "workspace" | "run";
  /** The workspace row is hidden, so the machine row's icon carries a small mark for it. */
  badgeWorkspaceMode?: boolean;
  workspaceRoot?: string;
  forceNewWorktree: boolean;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  envModeLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[] | undefined;
  showEnvironmentPicker: boolean;
  showEnvironmentIndicator: boolean;
  onEnvironmentChange: ((environmentId: EnvironmentId) => void) | undefined;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  previousWorktreeLabel: string | null;
  previousWorktreeBranch: string | null;
  onUsePreviousWorktree: () => void;
  addTargets: readonly AddProjectTarget[];
  onAddToMachine: (environmentId: EnvironmentId) => void;
  narrowLabels?: boolean;
}

const RunContextSelector = memo(function RunContextSelector({
  mode = "toolbar",
  badgeWorkspaceMode = false,
  workspaceRoot,
  forceNewWorktree,
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  envModeLocked,
  environmentId,
  availableEnvironments,
  showEnvironmentPicker,
  showEnvironmentIndicator,
  onEnvironmentChange,
  effectiveEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  previousWorktreeBranch,
  onUsePreviousWorktree,
  addTargets,
  onAddToMachine,
  narrowLabels = false,
}: RunContextSelectorProps) {
  const t = useT();
  const composerFloatingLayerProps = useComposerMenuProps();
  const activeEnvironment =
    availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null;
  const WorkspaceIcon =
    effectiveEnvMode === "worktree"
      ? FolderGit2Icon
      : activeWorktreePath
        ? FolderGitIcon
        : FolderIcon;
  const workspaceLabel = forceNewWorktree
    ? resolveEnvModeLabel("worktree", narrowLabels)
    : envModeLocked
      ? resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, narrowLabels)
      : effectiveEnvMode === "worktree"
        ? resolveEnvModeLabel("worktree", narrowLabels)
        : resolveCurrentWorkspaceLabel(activeWorktreePath, narrowLabels);
  const isPanel = mode !== "toolbar";
  const showMachineMenu =
    mode !== "workspace" &&
    ((showEnvironmentPicker && onEnvironmentChange !== undefined) ||
      addTargets.length > 0 ||
      activeEnvironment !== null);
  const showWorkspaceMenu = mode !== "machine";
  // A machine row with nothing to choose or add has no use for a menu.
  const machineMenuUseful =
    showEnvironmentPicker || addTargets.length > 0 || onAutoEnvironment !== undefined;
  const isLocked = envLocked || (mode === "machine" ? !machineMenuUseful : envModeLocked);
  // The toolbar chip shows the machine when it is not a single one; the machine row always does.
  const showMachine = mode === "machine" || (mode === "toolbar" && showEnvironmentIndicator);
  const machineLabel = autoEnvironmentLabel ?? activeEnvironment?.label ?? t("Run on");
  const runMachineLabel =
    mode === "run" ? (autoEnvironmentLabel ?? activeEnvironment?.label) : null;
  const rowAriaLabel = isPanel
    ? t("Run context: {context}", {
        context: showMachine
          ? machineLabel
          : runMachineLabel
            ? `${workspaceLabel}, ${runMachineLabel}`
            : workspaceLabel,
      })
    : undefined;
  const workspacePath =
    forceNewWorktree || (effectiveEnvMode === "worktree" && !activeWorktreePath)
      ? null
      : (activeWorktreePath ?? workspaceRoot);
  const handleContextMenu = (event: ReactMouseEvent) => {
    if (isPanel && workspacePath) {
      showWorkspaceContextMenu(event, workspacePath, t);
    }
  };
  const workspaceIcon = (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
        <WorkspaceIcon className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0"} />
      </TooltipTrigger>
      <TooltipPopup>
        {isPanel
          ? forceNewWorktree
            ? t("Each model starts in its own worktree.")
            : (workspacePath ?? workspaceLabel)
          : workspaceLabel}
      </TooltipPopup>
    </Tooltip>
  );
  const environmentIcon = (
    <Tooltip>
      <TooltipTrigger render={<span className="relative inline-flex shrink-0" />}>
        {autoEnvironmentLabel ? (
          <ScaleIcon
            className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0"}
            aria-hidden="true"
          />
        ) : (
          <EnvironmentMachineIcon
            kind={activeEnvironment?.machine ?? "server"}
            // Wide machine glyphs need a little more box to match the square row icons.
            className={
              isPanel ? cn(THREAD_DETAILS_PANEL_ICON_CLASS, "-mx-px size-4.5") : "size-3 shrink-0"
            }
          />
        )}
        {badgeWorkspaceMode ? <CornerIconBadge icon={WorkspaceIcon} /> : null}
      </TooltipTrigger>
      <TooltipPopup>
        {badgeWorkspaceMode ? `${machineLabel} · ${workspaceLabel}` : machineLabel}
      </TooltipPopup>
    </Tooltip>
  );
  const rowLabel = showMachine
    ? machineLabel
    : mode === "toolbar"
      ? (autoEnvironmentLabel ?? workspaceLabel)
      : workspaceLabel;
  const triggerContent = (
    <>
      {showMachine ? environmentIcon : workspaceIcon}
      <ComposerContextLabel displayMode={isPanel ? "panel" : "toolbar"}>
        {rowLabel}
      </ComposerContextLabel>
      {runMachineLabel ? <span className={DETAILS_ROW_END_CLS}>{runMachineLabel}</span> : null}
    </>
  );

  if (isLocked) {
    return (
      <span
        className={cn(
          "inline-flex min-w-0 flex-initial items-center justify-start",
          isPanel ? THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS : CONTEXT_CHIP_LOCKED_CLS,
        )}
        onContextMenu={handleContextMenu}
        aria-label={rowAriaLabel}
        data-composer-context-control
      >
        {triggerContent}
      </span>
    );
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          isPanel ? (
            <ThreadDetailsControl part={mode === "run" ? "row" : "select"} />
          ) : (
            <ComposerControl size="xs" />
          )
        }
        className={isPanel ? undefined : "min-w-0 max-w-[48%] justify-start"}
        onContextMenu={handleContextMenu}
        onMouseDownCapture={
          isPanel
            ? (event) => {
                if (event.button !== 0 || event.ctrlKey) event.stopPropagation();
              }
            : undefined
        }
        aria-label={rowAriaLabel}
        data-composer-context-control
        data-composer-shortcut={[
          showMachineMenu && showEnvironmentPicker && !envLocked ? "composer.host" : "",
          showWorkspaceMenu && !envModeLocked ? "composer.workspace" : "",
        ].join(" ")}
      >
        {triggerContent}
        {isPanel ? null : <ContextChevron />}
      </MenuTrigger>
      <MenuPopup
        align="start"
        side={isPanel ? "bottom" : "top"}
        className={
          isPanel
            ? "w-(--anchor-width)"
            : previousWorktreeLabel
              ? "w-[min(21rem,calc(100vw-2rem))]"
              : undefined
        }
        {...(!isPanel ? composerFloatingLayerProps : {})}
      >
        {showMachineMenu && availableEnvironments ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>Machine</MenuGroupLabel>
              <MenuRadioGroup
                value={autoEnvironmentLabel ? "auto" : environmentId}
                onValueChange={(value) =>
                  value === "auto"
                    ? onAutoEnvironment?.()
                    : onEnvironmentChange?.(value as EnvironmentId)
                }
              >
                {onAutoEnvironment && (
                  <MenuRadioItem
                    value="auto"
                    disabled={envLocked}
                    closeOnClick
                    onClick={() => {
                      if (autoEnvironmentLabel) onAutoEnvironment?.();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ScaleIcon className="size-3" aria-hidden="true" />
                      <span className="min-w-0 truncate">
                        {autoEnvironmentLabel ?? t("Auto balance")}
                      </span>
                    </span>
                  </MenuRadioItem>
                )}
                {availableEnvironments.map((env) => (
                  <MenuRadioItem
                    key={env.environmentId}
                    disabled={
                      envLocked || (!onEnvironmentChange && env.environmentId !== environmentId)
                    }
                    value={env.environmentId}
                    closeOnClick
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <EnvironmentMachineIcon kind={env.machine} className="size-3" />
                      <span className="min-w-0 truncate">{env.label}</span>
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
              {addTargets.length > 0 ? (
                <MenuSub>
                  <MenuSubTrigger>
                    <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                      <PlusIcon className="size-3" />
                      <span className="min-w-0 truncate">Add to another machine</span>
                    </span>
                  </MenuSubTrigger>
                  <MenuSubPopup {...(!isPanel ? composerFloatingLayerProps : {})}>
                    {addTargets.map((target) => (
                      <MenuItem
                        key={target.environmentId}
                        onClick={() => onAddToMachine(target.environmentId)}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <EnvironmentMachineIcon kind={target.machine} className="size-3" />
                          <span className="min-w-0 truncate">{target.label}</span>
                        </span>
                      </MenuItem>
                    ))}
                  </MenuSubPopup>
                </MenuSub>
              ) : null}
            </MenuGroup>
            {showWorkspaceMenu ? <MenuSeparator /> : null}
          </>
        ) : null}
        {showWorkspaceMenu ? (
          <MenuGroup>
            <MenuGroupLabel>Where</MenuGroupLabel>
            <MenuRadioGroup
              value={effectiveEnvMode}
              onValueChange={(value) => {
                if (value === "previous-worktree") {
                  onUsePreviousWorktree();
                  return;
                }
                onEnvModeChange(value as EnvMode);
              }}
            >
              <MenuRadioItem
                disabled={envModeLocked || forceNewWorktree}
                value="local"
                closeOnClick
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {activeWorktreePath ? (
                    <FolderGitIcon className="size-3" />
                  ) : (
                    <FolderIcon className="size-3" />
                  )}
                  <MiddleTruncate value={resolveCurrentWorkspaceLabel(activeWorktreePath)} />
                </span>
              </MenuRadioItem>
              <MenuRadioItem disabled={envModeLocked} value="worktree" closeOnClick>
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderGit2Icon className="size-3" />
                  <span className="min-w-0 truncate">{resolveEnvModeLabel("worktree")}</span>
                </span>
              </MenuRadioItem>
              {previousWorktreeLabel ? (
                <MenuRadioItem disabled={envModeLocked} value="previous-worktree" closeOnClick>
                  <PreviousWorktreeItemContent branch={previousWorktreeBranch} />
                </MenuRadioItem>
              ) : null}
            </MenuRadioGroup>
          </MenuGroup>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});

const COMPOSER_CONTEXT_LABEL_SELECTOR = "[data-composer-label]";

/**
 * Whether the strip's labels must collapse to icons (below 300px) or use the
 * short labels (below 520px). Widths are measured on the strip, not the window.
 */
function useLabelsOverflow(): readonly [
  attach: (element: HTMLDivElement | null) => (() => void) | undefined,
  compact: boolean,
  narrow: boolean,
] {
  const [layout, setLayout] = useState({ compact: false, narrow: false });
  const attach = (current: HTMLDivElement | null) => {
    if (!current) return;

    const measure = () => {
      const stripWidth = current.clientWidth;
      if (stripWidth === 0) return;
      const stripStyle = getComputedStyle(current);
      const available =
        stripWidth -
        (Number.parseFloat(stripStyle.paddingInlineStart) || 0) -
        (Number.parseFloat(stripStyle.paddingInlineEnd) || 0);
      const committedCompact = current.hasAttribute("data-compact");
      const committedNarrow = current.hasAttribute("data-narrow");
      const nextCompact = resolveContextStripLabelsCompact({
        compact: committedCompact,
        neededWidth: 0,
        availableWidth: available,
      });
      const nextNarrow = resolveContextStripLabelsNarrow(available);
      if (nextCompact === committedCompact && nextNarrow === committedNarrow) return;
      flushSync(() => setLayout({ compact: nextCompact, narrow: nextNarrow }));
    };

    let stopResize = () => {};
    const observeSizes = () => {
      stopResize();
      stopResize = observeResize(
        [
          current,
          ...Array.from(current.children),
          ...Array.from(current.querySelectorAll(COMPOSER_CONTEXT_LABEL_SELECTOR)),
        ],
        measure,
      );
    };
    observeSizes();
    // Text and control changes can alter the layout without resizing the strip.
    const mutations = new MutationObserver(() => measure());
    mutations.observe(current, { childList: true, characterData: true, subtree: true });
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      stopResize();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  };

  return [attach, layout.compact, layout.narrow] as const;
}

export const BranchToolbar = memo(function BranchToolbar({
  layout = "composer",
  variant = "strip",
  forceNarrow,
  workspaceIconOnly = false,
  prIconOnly = false,
  panelSection = "all",
  badgeWorkspaceMode = false,
  forceNewWorktree = false,
  hideProjectLabel = false,
  ref,
  environmentId,
  threadId,
  projectId,
  worktreePath,
  isServerThread,
  showGitControls,
  draftId,
  onEnvModeChange,
  envMode,
  activeThreadBranchOverride,
  onActiveThreadBranchOverrideChange,
  startFromOrigin,
  onStartFromOriginChange,
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
  availableEnvironments,
  onEnvironmentChange,
  trailing,
}: BranchToolbarProps) {
  const branchSelectorRef = useRef<BranchToolbarBranchSelectorHandle>(null);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(threadRef);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerUploadDraft = useComposerThreadDraft(draftId ?? threadRef);
  const uploadsByImageId = useAttachmentUploadStore((store) => store.uploadsByImageId);
  const attachmentIds = [...composerUploadDraft.images, ...composerUploadDraft.files].map(
    (attachment) => attachment.id,
  );
  const runningUploads = attachmentIds.flatMap((attachmentId) => {
    const upload = uploadsByImageId[attachmentId];
    return upload?.status === "uploading" ? [upload] : [];
  });
  const aggregateUploadProgress =
    runningUploads.length > 0
      ? runningUploads.reduce((total, upload) => total + upload.progress, 0) / runningUploads.length
      : null;
  // The composer retains resolved thread details while bootstrap cleanup can remove its shell.
  const activeProjectRef = scopeProjectRef(environmentId, projectId);
  const activeProject = useProject(activeProjectRef);
  const activeWorktreePath = forceNewWorktree ? null : worktreePath;
  const effectiveEnvMode = forceNewWorktree ? "worktree" : envMode;
  const envModeLocked = envLocked || (isServerThread && activeWorktreePath !== null);

  const canUsePreviousWorktree = !isServerThread && !envModeLocked && !forceNewWorktree;
  const projectRefsForWorktreeLookup = canUsePreviousWorktree ? [activeProjectRef] : [];
  const projectThreads = useThreadShellsForProjectRefs(projectRefsForWorktreeLookup);
  const previousWorktreeSeed = canUsePreviousWorktree
    ? resolvePreviousWorktreeSeed({
        threads: projectThreads,
        currentWorktreePath: activeWorktreePath,
      })
    : null;
  const previousWorktreeLabel = previousWorktreeSeed
    ? resolvePreviousWorktreeLabel(previousWorktreeSeed)
    : null;
  const onUsePreviousWorktree = () => {
    if (!previousWorktreeSeed) return;
    setDraftThreadContext(draftId ?? threadRef, {
      branch: previousWorktreeSeed.branch,
      worktreePath: previousWorktreeSeed.worktreePath,
      envMode: "worktree",
      projectRef: activeProjectRef,
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      openBranchPicker: () => branchSelectorRef.current?.open(),
      usePreviousWorktree: () => {
        if (!showGitControls || !canUsePreviousWorktree || !previousWorktreeSeed) return;
        onUsePreviousWorktree();
        onComposerFocusRequest?.();
      },
    }),
    [
      canUsePreviousWorktree,
      onComposerFocusRequest,
      onUsePreviousWorktree,
      previousWorktreeSeed,
      showGitControls,
    ],
  );

  const addTargets = useAddProjectTargets(activeProject, availableEnvironments);
  const onAddToMachine = (targetEnvironmentId: EnvironmentId | null) =>
    openAddProjectToMachine({ projectRef: activeProjectRef, targetEnvironmentId });
  // A project on one machine still gets the picker when it can be added to another.
  const hasMultipleEnvironments = (availableEnvironments?.length ?? 0) > 1 || addTargets.length > 0;
  const showEnvironmentPicker = hasMultipleEnvironments && onEnvironmentChange !== undefined;
  const activeEnvironmentOption =
    availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null;
  // Started threads get no handler but still show which machine they run on,
  // matching the strip visibility ChatView computes from the same inputs.
  const showEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });
  // A local checkout has a branch even when the thread records none: the chip reads it from the
  // checkout's git status, as the branch picker does.
  const checkoutCwd = activeWorktreePath ?? activeProject?.workspaceRoot ?? null;
  const checkoutStatus = useEnvironmentQuery(
    checkoutCwd === null
      ? null
      : // The chip shows the branch name only, which is a local read.
        vcsEnvironment.status({ environmentId, input: { cwd: checkoutCwd, includeRemote: false } }),
  );
  const currentGitBranch = checkoutStatus.data?.refName ?? null;
  const [attachStrip, labelsCompact, labelsNarrow] = useLabelsOverflow();

  if (!activeProject) return null;

  if (layout === "panel") {
    const runContextProps = {
      workspaceRoot: activeProject.workspaceRoot,
      forceNewWorktree,
      autoEnvironmentLabel,
      onAutoEnvironment,
      envLocked,
      envModeLocked,
      environmentId,
      availableEnvironments,
      showEnvironmentPicker,
      showEnvironmentIndicator: activeEnvironmentOption !== null,
      onEnvironmentChange,
      effectiveEnvMode,
      activeWorktreePath,
      onEnvModeChange,
      previousWorktreeLabel,
      previousWorktreeBranch: previousWorktreeSeed?.branch ?? null,
      onUsePreviousWorktree,
      addTargets,
      onAddToMachine,
    } satisfies RunContextSelectorProps;
    // A thread on its only machine keeps just the workspace row.
    const showMachine =
      activeEnvironmentOption !== null ||
      autoEnvironmentLabel !== undefined ||
      showEnvironmentPicker ||
      (!envLocked && addTargets.length > 0);
    return (
      <div className="flex w-full flex-col" data-thread-panel-run-context>
        {panelSection === "run" ? (
          <RunContextSelector {...runContextProps} mode={showMachine ? "run" : "workspace"} />
        ) : null}
        {showMachine && (panelSection === "all" || panelSection === "machine") ? (
          <RunContextSelector
            {...runContextProps}
            mode="machine"
            badgeWorkspaceMode={badgeWorkspaceMode}
          />
        ) : null}
        {panelSection === "all" || panelSection === "workspace" ? (
          <RunContextSelector {...runContextProps} mode="workspace" />
        ) : null}
        {panelSection === "all" || panelSection === "branch" ? (
          <BranchToolbarBranchSelector
            displayMode="panel"
            className="w-full"
            environmentId={environmentId}
            threadId={threadId}
            {...(draftId ? { draftId } : {})}
            envLocked={envLocked}
            effectiveEnvModeOverride={effectiveEnvMode}
            {...(activeThreadBranchOverride !== undefined ? { activeThreadBranchOverride } : {})}
            {...(onActiveThreadBranchOverrideChange ? { onActiveThreadBranchOverrideChange } : {})}
            startFromOrigin={startFromOrigin}
            onStartFromOriginChange={onStartFromOriginChange}
            {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
            {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
          />
        ) : null}
      </div>
    );
  }

  const narrow = forceNarrow ?? labelsNarrow;
  const envModeLabel = resolveEnvModeLabel(effectiveEnvMode, true);
  // The collapsed chip stays one line but its accessible name keeps the checkout's full name.
  const envModeAccessibleLabel = resolveEnvModeLabel(effectiveEnvMode);
  const resolvedBranch =
    resolveBranchToolbarValue({
      envMode: effectiveEnvMode,
      activeWorktreePath,
      activeThreadBranch: activeThreadBranchOverride ?? shell?.branch ?? null,
      currentGitBranch,
    }) ??
    previousWorktreeSeed?.branch ??
    null;
  const branchLabel = resolvedBranch ?? envModeLabel;
  // A branch that is only the mode's name ("Local") would repeat it: show one part.
  const chipLabelClass =
    resolvedBranch === null ? CONTEXT_CHIP_BRANCH_CLS : CONTEXT_CHIP_BRANCH_MONO_CLS;
  const workspaceChipTitle =
    resolvedBranch === null ? envModeAccessibleLabel : `${branchLabel} · ${envModeAccessibleLabel}`;
  const workspaceChipAriaLabel =
    resolvedBranch === null
      ? `Workspace: ${envModeAccessibleLabel}`
      : `Workspace: ${branchLabel}, ${envModeAccessibleLabel}`;

  const projectChip =
    !isServerThread && !hideProjectLabel ? (
      <span
        className="inline-flex min-w-0 max-w-[7rem] shrink-0 items-center gap-1 font-normal"
        data-composer-context-control
        {...(workspaceIconOnly ? { title: activeProject.title } : {})}
      >
        <FolderIcon className="size-3 shrink-0" />
        <span className={cn("min-w-0", workspaceIconOnly && CHIP_LABEL_ICON_ONLY_CLS)}>
          <ComposerContextLabel>{activeProject.title}</ComposerContextLabel>
        </span>
      </span>
    ) : null;
  const hideRunContextWide = isServerThread && variant !== "tray";
  const runContextNode = showGitControls ? (
    <div className={cn("contents", hideRunContextWide && CONTEXT_RUN_HIDDEN_WIDE_CLS)}>
      <RunContextSelector
        forceNewWorktree={forceNewWorktree}
        autoEnvironmentLabel={autoEnvironmentLabel}
        onAutoEnvironment={onAutoEnvironment}
        envLocked={envLocked}
        envModeLocked={envModeLocked}
        environmentId={environmentId}
        availableEnvironments={availableEnvironments}
        showEnvironmentPicker={showEnvironmentPicker}
        showEnvironmentIndicator={showEnvironmentIndicator}
        onEnvironmentChange={onEnvironmentChange}
        effectiveEnvMode={effectiveEnvMode}
        activeWorktreePath={activeWorktreePath}
        onEnvModeChange={onEnvModeChange}
        previousWorktreeLabel={previousWorktreeLabel}
        previousWorktreeBranch={previousWorktreeSeed?.branch ?? null}
        onUsePreviousWorktree={onUsePreviousWorktree}
        addTargets={addTargets}
        onAddToMachine={onAddToMachine}
        narrowLabels={narrow}
      />
    </div>
  ) : null;
  const environmentNode =
    isServerThread && variant !== "tray" && (showGitControls || showEnvironmentIndicator) ? (
      <div
        className={cn(
          "min-h-7 min-w-10 items-center gap-1 sm:min-h-6",
          showGitControls ? "hidden @xl/composer-surface:flex" : "flex",
          "flex-1",
        )}
      >
        {showEnvironmentIndicator && availableEnvironments && (
          <>
            <BranchToolbarEnvironmentSelector
              autoEnvironmentLabel={autoEnvironmentLabel}
              onAutoEnvironment={onAutoEnvironment}
              envLocked={envLocked}
              environmentId={environmentId}
              availableEnvironments={availableEnvironments}
              {...(showEnvironmentPicker ? { onEnvironmentChange } : {})}
              {...(addTargets.length > 0 ? { onAddToMachine: () => onAddToMachine(null) } : {})}
            />
            {showGitControls ? (
              <Separator
                orientation="vertical"
                className="mx-0.5 h-3.5!"
                data-composer-context-control
              />
            ) : null}
          </>
        )}
        {showGitControls ? (
          <BranchToolbarEnvModeSelector
            forceNewWorktree={forceNewWorktree}
            envLocked={envModeLocked}
            effectiveEnvMode={effectiveEnvMode}
            activeWorktreePath={activeWorktreePath}
            onEnvModeChange={onEnvModeChange}
            previousWorktreeLabel={previousWorktreeLabel}
            previousWorktreeBranch={previousWorktreeSeed?.branch ?? null}
            onUsePreviousWorktree={onUsePreviousWorktree}
          />
        ) : null}
      </div>
    ) : null;
  const branchSelector = (part: "all" | "pr" | "branch", className: string, iconOnlyPr = false) => (
    <BranchToolbarBranchSelector
      part={part}
      prIconOnly={iconOnlyPr}
      forceNewWorktree={forceNewWorktree}
      {...(part === "pr" ? {} : { ref: branchSelectorRef })}
      className={className}
      environmentId={environmentId}
      threadId={threadId}
      {...(draftId ? { draftId } : {})}
      envLocked={envLocked}
      effectiveEnvModeOverride={effectiveEnvMode}
      {...(activeThreadBranchOverride !== undefined ? { activeThreadBranchOverride } : {})}
      {...(onActiveThreadBranchOverrideChange ? { onActiveThreadBranchOverrideChange } : {})}
      startFromOrigin={startFromOrigin}
      onStartFromOriginChange={onStartFromOriginChange}
      {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
      {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
    />
  );
  const branchNode = showGitControls
    ? branchSelector("all", "min-w-0 flex-1 justify-end @xl/composer-surface:ml-auto")
    : null;
  const uploadsNode =
    runningUploads.length > 0 && aggregateUploadProgress !== null ? (
      <span
        data-composer-upload-progress="true"
        className="ms-auto inline-flex shrink-0 items-center gap-1 px-1.5 text-2xs text-(--houston) tabular-nums whitespace-nowrap"
      >
        <ArrowUpIcon className="size-3 shrink-0" aria-hidden="true" />
        {runningUploads.length} of {attachmentIds.length} ·{" "}
        {formatAttachmentUploadProgress(aggregateUploadProgress)}
      </span>
    ) : null;

  if (narrow) {
    // One chip holds the checkout, branch and pull request, so the toolbar keeps its row; the
    // trailing control stays outside it and drops its label rather than leaving the row.
    const WorkspaceIcon = effectiveEnvMode === "worktree" ? FolderGit2Icon : LaptopIcon;
    return (
      <>
        {projectChip}
        {projectChip !== null ? (
          <Separator
            orientation="vertical"
            aria-hidden
            data-composer-divider
            className="mx-1 h-4! shrink-0"
          />
        ) : null}
        <Popover>
          <PopoverTrigger
            render={
              <ComposerControl
                size="xs"
                data-composer-context-control
                className={CONTEXT_CHIP_TRIGGER_CLS}
                title={workspaceChipTitle}
                aria-label={workspaceChipAriaLabel}
              />
            }
          >
            <WorkspaceIcon aria-hidden className={CONTEXT_CHIP_CHEVRON_CLS} />
            <span
              data-composer-label
              className={cn(chipLabelClass, workspaceIconOnly && CHIP_LABEL_ICON_ONLY_CLS)}
            >
              {resolvedBranch === null ? (
                branchLabel
              ) : (
                <MiddleTruncate value={branchLabel} className="w-full" />
              )}
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(CONTEXT_CHIP_CHEVRON_CLS, "max-phone:hidden")}
            />
          </PopoverTrigger>
          <PopoverPopup side="top" align="start" padding="none" className="before:hidden">
            <div className={CONTEXT_CHIP_PANEL_CLS}>
              {runContextNode}
              {showGitControls ? branchSelector("branch", "min-w-0 flex-1 justify-end") : null}
              {environmentNode}
            </div>
          </PopoverPopup>
        </Popover>
        {showGitControls ? branchSelector("pr", "ms-0.5 shrink-0", prIconOnly) : null}
        {uploadsNode}
        {trailing}
      </>
    );
  }

  if (variant === "tray") {
    return (
      <div
        ref={attachStrip}
        data-composer-context-tray-content
        className="flex min-w-0 flex-1 items-center gap-1"
      >
        {projectChip}
        {runContextNode}
        {uploadsNode}
        {showGitControls ? branchSelector("all", "min-w-0") : null}
        {trailing ? <div className="ms-auto flex shrink-0">{trailing}</div> : null}
      </div>
    );
  }

  const children = (
    <>
      {projectChip}
      {runContextNode}
      {environmentNode}
      {branchNode}
      {uploadsNode}
      {trailing}
    </>
  );

  if (variant === "inline") {
    return (
      <div
        ref={attachStrip}
        data-compact={labelsCompact ? "" : undefined}
        data-narrow={narrow ? "" : undefined}
        className="flex min-w-0 shrink items-center gap-0.5"
      >
        {children}
      </div>
    );
  }

  return (
    <ComposerSurface.ContextStrip
      ref={attachStrip}
      data-compact={labelsCompact ? "" : undefined}
      data-narrow={narrow ? "" : undefined}
      className="gap-px font-normal"
    >
      {children}
    </ComposerSurface.ContextStrip>
  );
});
