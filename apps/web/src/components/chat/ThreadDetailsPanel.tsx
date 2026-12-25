import type {
  EditorId,
  EnvironmentId,
  OrchestrationV2PlanStep,
  ProjectId,
  ProjectScript,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@houston-app/contracts";

import type { DraftId } from "../../composerDraftStore";
import { useHoustonProjectFileScripts } from "../../hooks/useHoustonProjectFileScripts";
import { type EnvMode, type EnvironmentOption } from "../BranchToolbar.logic";
import { BranchToolbar } from "../BranchToolbar";
import BaseGitActionsControl from "../GitActionsControl";
import ProjectScriptsControl, {
  type NewProjectScriptInput,
  type ProjectScriptActionResult,
} from "../ProjectScriptsControl";
import { memo, useState, type ComponentProps } from "react";
import { FolderTree } from "lucide-react";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { OpenInPicker } from "./OpenInPicker";
import { ThreadDetailsGroup } from "./ThreadDetailsSection";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { ThreadServersPanel } from "./ThreadServersPanel";
import { ThreadDetailsUsage, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import { ThreadDetailsLastRequest } from "./ThreadDetailsLastRequest";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import { resolveThreadDetailsVisibility, THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import { useClientSettings } from "../../hooks/useSettings";
import { ThreadDetailsRowButton, ThreadDetailsRowContent } from "../ui/thread-details-row";
import { Menu, MenuPopup } from "../ui/menu";
import { useT } from "~/i18n/useT";

const GitActionsControl = memo(BaseGitActionsControl);

interface ThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  | "anchor"
  | "handle"
  | "defaultOpen"
  | "allowInline"
  | "open"
  | "onOpenChange"
  | "animateFollow"
  | "sheet"
> {
  forceNewWorktree?: boolean;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  draftId?: DraftId;
  activeProjectName: string | undefined;
  activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  preferredScriptId: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  showOpenInPicker: boolean;
  openInShortcutEnabled: boolean;
  gitCwd: string | null;
  isGitRepo: boolean;
  envLocked: boolean;
  availableEnvironments: readonly EnvironmentOption[];
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest: () => void;
  onOpenChanges?: () => void;
  /** The phone's Files entry: opens the Files surface and leaves the details sheet. */
  onOpenFiles?: () => void;
  onRunProjectScript: (script: ProjectScript) => void;
  onAddProjectScript: (input: NewProjectScriptInput) => Promise<ProjectScriptActionResult>;
  onUpdateProjectScript: (
    scriptId: string,
    input: NewProjectScriptInput,
  ) => Promise<ProjectScriptActionResult>;
  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  usage: ThreadDetailsUsageInput;
  /** The agent's current list; null hides the group. */
  tasks?: ReadonlyArray<OrchestrationV2PlanStep> | null;
}

export function ThreadDetailsPanel(props: ThreadDetailsPanelProps) {
  const t = useT();
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  // The phone sheet always shows limits and context, whatever the desktop card hides.
  const phoneSheetOpen = props.sheet === true && props.open === true;
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const fileScripts = useHoustonProjectFileScripts(
    props.environmentId,
    props.activeProjectScripts && visible.scripts ? props.gitCwd : null,
  );
  const activeThreadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const branchToolbarProps = {
    showGitControls: props.isGitRepo,
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: props.projectId,
    worktreePath: props.worktreePath,
    isServerThread: props.isServerThread,
    ...(props.draftId ? { draftId: props.draftId } : {}),
    onEnvModeChange: props.onEnvModeChange,
    startFromOrigin: props.startFromOrigin,
    onStartFromOriginChange: props.onStartFromOriginChange,
    envMode: props.envMode,
    ...(props.activeThreadBranchOverride !== undefined
      ? { activeThreadBranchOverride: props.activeThreadBranchOverride }
      : {}),
    ...(props.onActiveThreadBranchOverrideChange
      ? { onActiveThreadBranchOverrideChange: props.onActiveThreadBranchOverrideChange }
      : {}),
    envLocked: props.envLocked,
    forceNewWorktree: props.forceNewWorktree ?? false,
    onComposerFocusRequest: props.onComposerFocusRequest,
    ...(props.onCheckoutPullRequestRequest
      ? { onCheckoutPullRequestRequest: props.onCheckoutPullRequestRequest }
      : {}),
  };

  const runContextProps = {
    layout: "panel",
    availableEnvironments: props.availableEnvironments,
    ...(props.onEnvironmentChange ? { onEnvironmentChange: props.onEnvironmentChange } : {}),
    autoEnvironmentLabel: props.autoEnvironmentLabel,
    onAutoEnvironment: props.onAutoEnvironment,
    ...branchToolbarProps,
  } satisfies ComponentProps<typeof BranchToolbar>;

  return (
    <ThreadDetailsCard
      threadRef={{ environmentId: props.environmentId, threadId: props.threadId }}
      anchor={props.anchor}
      handle={props.handle}
      defaultOpen={props.defaultOpen ?? false}
      allowInline={props.allowInline ?? true}
      {...(props.open === undefined ? {} : { open: props.open })}
      {...(props.onOpenChange === undefined ? {} : { onOpenChange: props.onOpenChange })}
      animateFollow={props.animateFollow ?? false}
      sheet={props.sheet ?? false}
      contentKey={THREAD_DETAILS_ITEMS.filter((item) => visible[item.id])
        .map((item) => item.id)
        .join(",")}
      onContextMenu={(event) => {
        // Popups the card opens bubble here through React; they, fields, links, and selected text
        // keep their own menus.
        const target = event.target;
        const selection = window.getSelection();
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest("input, textarea, [contenteditable], a[href]") ||
          (selection &&
            !selection.isCollapsed &&
            (event.currentTarget.contains(selection.anchorNode) ||
              event.currentTarget.contains(selection.focusNode)))
        )
          return;
        event.preventDefault();
        setMenuPosition({ x: event.clientX, y: event.clientY });
      }}
    >
      {(density) => {
        const gitShown =
          props.gitCwd !== null &&
          props.activeProjectName !== undefined &&
          (visible.branch || visible.gitActions || (visible.changes && props.isGitRepo));
        const environment = density !== "essential" && visible.environment;
        const workspace = density !== "essential" && visible.workspace;
        const openIn = density !== "essential" && visible.openIn && props.showOpenInPicker;
        const tasks = <ThreadDetailsTasks steps={props.tasks ?? []} />;
        const full = density === "full" && !props.draftId;
        return (
          <>
            <div className="group/details-items">
              {gitShown ? (
                <GitActionsControl
                  showDelivery={visible.branch}
                  showActions={visible.gitActions}
                  showChanges={visible.changes}
                  gitCwd={props.gitCwd}
                  activeThreadRef={activeThreadRef}
                  onComposerFocusRequest={props.onComposerFocusRequest}
                  between={tasks}
                  {...(props.draftId ? { draftId: props.draftId } : {})}
                  {...(props.onOpenChanges ? { onOpenChanges: props.onOpenChanges } : {})}
                />
              ) : (
                tasks
              )}

              <ThreadDetailsGroup>
                {environment && workspace ? (
                  <BranchToolbar {...runContextProps} panelSection="run" />
                ) : environment ? (
                  <BranchToolbar {...runContextProps} panelSection="machine" badgeWorkspaceMode />
                ) : workspace ? (
                  <BranchToolbar {...runContextProps} panelSection="workspace" />
                ) : null}
                {props.gitCwd !== null && props.isGitRepo && visible.branch ? (
                  <BranchToolbar layout="panel" panelSection="branch" {...branchToolbarProps} />
                ) : null}
                {openIn ? (
                  <OpenInPicker
                    keybindings={props.keybindings}
                    environmentId={props.environmentId}
                    availableEditors={props.availableEditors}
                    openInCwd={props.gitCwd}
                    enableShortcut={props.openInShortcutEnabled}
                    displayMode="panel"
                  />
                ) : null}
              </ThreadDetailsGroup>

              <ThreadDetailsGroup>
                {visible.scripts && props.activeProjectScripts ? (
                  <ProjectScriptsControl
                    environmentId={props.environmentId}
                    displayMode="panel"
                    scripts={props.activeProjectScripts}
                    fileScripts={fileScripts}
                    preferredScriptId={props.preferredScriptId}
                    onRunScript={props.onRunProjectScript}
                    onAddScript={props.onAddProjectScript}
                    onUpdateScript={props.onUpdateProjectScript}
                    onDeleteScript={props.onDeleteProjectScript}
                  />
                ) : null}
                {full && visible.servers ? (
                  <ThreadServersPanel
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                  />
                ) : null}
                {full && visible.automations ? (
                  <ThreadAutomationsPanel
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                  />
                ) : null}
                {full && (visible.lineage || visible.sideChats) ? (
                  <ThreadRelationshipsPanel
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                    showLineage={visible.lineage}
                    showSideChats={visible.sideChats}
                  />
                ) : null}
              </ThreadDetailsGroup>

              <ThreadDetailsGroup>
                {visible.usage || visible.context || visible.memory || phoneSheetOpen ? (
                  <ThreadDetailsUsage
                    {...props.usage}
                    showLimits={visible.usage || phoneSheetOpen}
                    showContext={visible.context || phoneSheetOpen}
                    memory={
                      visible.memory
                        ? { environmentId: props.environmentId, threadId: props.threadId }
                        : null
                    }
                  />
                ) : null}
                {visible.context || phoneSheetOpen ? (
                  <ThreadDetailsLastRequest
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                  />
                ) : null}
              </ThreadDetailsGroup>

              {props.onOpenFiles === undefined ? null : (
                <ThreadDetailsGroup>
                  <ThreadDetailsRowButton onClick={props.onOpenFiles}>
                    <ThreadDetailsRowContent icon={<FolderTree aria-hidden />} label={t("Files")} />
                  </ThreadDetailsRowButton>
                </ThreadDetailsGroup>
              )}

              {/* Shown only when no group above has content, so an emptied card can be refilled. */}
              <div className="p-1.5 group-has-[[data-details-group]:not(:empty)]/details-items:hidden">
                <ThreadDetailsRowButton
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuPosition({ x: rect.left, y: rect.bottom });
                  }}
                >
                  <span className="min-w-0 truncate">Choose what to show</span>
                </ThreadDetailsRowButton>
              </div>
            </div>

            <Menu
              open={menuPosition !== null}
              onOpenChange={(open) => !open && setMenuPosition(null)}
            >
              <MenuPopup
                anchor={
                  menuPosition
                    ? {
                        getBoundingClientRect: () =>
                          new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                      }
                    : undefined
                }
                align="start"
                side="bottom"
              >
                <ThreadDetailsItemsMenuItems />
              </MenuPopup>
            </Menu>
          </>
        );
      }}
    </ThreadDetailsCard>
  );
}
