import type { ContextMenuItem } from "@houston-app/contracts";
import type { SnoozePreset } from "@houston-app/client-runtime/state/thread-settled";
import type { Translate } from "~/i18n/useT";

export type ThreadActionMenuId =
  | "find"
  | "new-thread-on-branch"
  | "move-to-workspace"
  | `move-to-workspace:${string}`
  | "move-to-new-workspace"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "rename"
  | "regenerate-title"
  | "tags"
  | "tag-edit"
  | `tag-toggle:${string}`
  | "mark-unread"
  | "filter-by-project"
  | "turn-into-project"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "project-settings"
  | "archive"
  | "delete"
  | "hand-off"
  | "fork-thread"
  | "organise";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(options: {
  readonly hasPath: boolean;
  readonly hasBranch: boolean;
  readonly hasProject: boolean;
  readonly translate?: Translate;
}): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  const t = options.translate ?? ((source: string) => source);
  return [
    {
      id: "copy",
      label: t("Copy"),
      icon: "copy",
      disabled: !options.hasPath && !options.hasBranch,
      children: [
        ...(options.hasPath
          ? [{ id: "copy-path" as const, label: t("Path"), icon: "folder" }]
          : []),
        ...(options.hasBranch
          ? [{ id: "copy-branch" as const, label: t("Branch"), icon: "git-branch" }]
          : []),
      ],
    },
    ...(options.hasProject
      ? [{ id: "project-settings" as const, label: t("Project settings"), icon: "settings" }]
      : []),
    {
      id: "discard",
      label: t("Discard draft"),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

/** The workspaces a thread can move to; absent when it cannot move (a child follows its parent). */
export interface ThreadActionMenuWorkspaceState {
  readonly targets: ReadonlyArray<{ readonly workspaceId: string; readonly name: string }>;
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  readonly canFind?: boolean;
  /** The surface owns thread creation, so it can start one on the thread's branch. */
  readonly canStartBranchThread?: boolean;
  /** The thread has a run to fork from and the surface can open the fork. */
  readonly canFork?: boolean;
  /** False on the sidebar, whose menu stays short; the thread header shows Auto-close behavior. */
  readonly showAutoSettle?: boolean;
  /** False when no thread is behind the surface yet (a draft), so thread actions are left out. */
  readonly hasThread?: boolean;
  readonly branch: string | null;
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  /** The tags on the thread, and others in the workspace offered as toggles. */
  readonly tags: ReadonlyArray<string>;
  readonly tagSuggestions: ReadonlyArray<string>;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  readonly workspace?: ThreadActionMenuWorkspaceState | undefined;
  readonly translate?: Translate;
}

/** Local navigation, read markers, copying and workspace moves remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  if (
    action === "find" ||
    action === "new-thread-on-branch" ||
    action === "move-to-workspace" ||
    action.startsWith("move-to-workspace:") ||
    action === "move-to-new-workspace" ||
    action === "project-settings" ||
    action === "mark-unread" ||
    action === "copy" ||
    action.startsWith("copy-") ||
    action === "hand-off" ||
    action === "organise"
  ) {
    return false;
  }
  return true;
}

type ThreadActionMenuItem = ContextMenuItem<ThreadActionMenuId>;

/** The groups are separated by one rule each; an empty group leaves no dangling rule. */
function joinGroups(
  groups: ReadonlyArray<ReadonlyArray<ThreadActionMenuItem | null>>,
): ReadonlyArray<ThreadActionMenuItem> {
  return groups
    .map((group) => group.filter((entry): entry is ThreadActionMenuItem => entry !== null))
    .filter((group) => group.length > 0)
    .flatMap((group, index) =>
      group.map((item, position) =>
        index > 0 && position === 0 ? { ...item, separatorBefore: true } : item,
      ),
    );
}

/** A submenu is left out when none of its entries apply, so no empty parent is offered. */
function submenu(
  item: Omit<ThreadActionMenuItem, "children">,
  children: ReadonlyArray<ThreadActionMenuItem | null>,
): ThreadActionMenuItem | null {
  const present = children.filter((entry): entry is ThreadActionMenuItem => entry !== null);
  return present.length === 0 ? null : { ...item, children: present };
}

/**
 * Frequent actions first (hold, close, unread), then editing, then the related groups behind
 * Hand off, Organise and Copy, and the removing actions last.
 */
export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const t = state.translate ?? ((source: string) => source);
  if (state.hasThread === false) return [];
  const status: ReadonlyArray<ThreadActionMenuItem | null> = [
    state.supports.snooze
      ? state.isSnoozed
        ? { id: "unsnooze", label: t("Bring thread back"), icon: "clock" }
        : {
            id: "snooze",
            label: t("Hold"),
            icon: "clock",
            disabled: !state.canSnoozeNow,
            children: [
              ...state.snoozePresets.map((preset) => ({
                id: `snooze:${preset.id}` as const,
                label: t("{label} ({when})", {
                  label: preset.label,
                  when: preset.whenLabel,
                }),
              })),
              {
                id: "snooze:custom" as const,
                label: t("Custom…"),
                separatorBefore: state.snoozePresets.length > 0,
              },
            ],
          }
      : null,
    state.supports.settlement
      ? state.isSettled
        ? { id: "unsettle", label: t("Reopen thread"), icon: "circle-check" }
        : { id: "settle", label: t("Close thread"), icon: "circle-check" }
      : null,
    { id: "mark-unread", label: t("Mark unread"), icon: "mail-open" },
  ];
  const edit: ReadonlyArray<ThreadActionMenuItem | null> = [
    { id: "rename", label: t("Rename thread"), icon: "pencil" },
    state.supports.titleRegeneration
      ? {
          id: "regenerate-title",
          label: state.isRegeneratingTitle ? t("Regenerating…") : t("Regenerate title"),
          icon: "refresh-cw",
          disabled: state.isRegeneratingTitle,
        }
      : null,
    // The sidebar keeps the menu short; the thread's own header carries this rarely used setting.
    state.supports.autoSettleOptOut && state.showAutoSettle !== false
      ? {
          id: "auto-settle",
          label: t("Auto-close behavior"),
          icon: "timer",
          children: [
            {
              id: "auto-settle:enabled" as const,
              label: t("Enabled"),
              checked: state.autoSettleEnabled,
            },
            {
              id: "auto-settle:disabled" as const,
              label: t("Disabled"),
              checked: !state.autoSettleEnabled,
            },
          ],
        }
      : null,
    state.canFind ? { id: "find", label: t("Find in thread"), icon: "text-search" } : null,
  ];
  const related: ReadonlyArray<ThreadActionMenuItem | null> = [
    submenu({ id: "hand-off", label: t("Hand off"), icon: "arrow-up-right" }, [
      state.branch && state.canStartBranchThread === true
        ? {
            id: "new-thread-on-branch",
            label: t("New thread on {branch}", { branch: state.branch }),
            icon: "message-square-plus",
          }
        : null,
      state.canFork === true
        ? {
            id: "fork-thread",
            label: t("Fork thread"),
            icon: "git-fork",
            disabled: state.isRunning,
          }
        : null,
    ]),
    submenu({ id: "organise", label: t("Organise"), icon: "folder-tree" }, [
      state.workspace !== undefined
        ? {
            id: "move-to-workspace",
            label: t("Move to workspace"),
            icon: "layout-grid",
            children: [
              ...state.workspace.targets.map((target) => ({
                id: `move-to-workspace:${target.workspaceId}` as const,
                label: target.name,
              })),
              {
                id: "move-to-new-workspace" as const,
                label: t("New workspace"),
                separatorBefore: state.workspace.targets.length > 0,
              },
            ],
          }
        : null,
      {
        id: "tags",
        label: t("Tags"),
        icon: "tag",
        children: [
          ...state.tagSuggestions.map((tag) => ({
            id: `tag-toggle:${tag}` as const,
            label: tag,
            checked: state.tags.includes(tag),
          })),
          {
            id: "tag-edit" as const,
            label: t("Edit tags…"),
            separatorBefore: state.tagSuggestions.length > 0,
          },
        ],
      },
      state.projectFilter
        ? {
            id: "filter-by-project",
            label: state.projectFilter.isActive
              ? t("Show all projects")
              : t("Filter by {project}", { project: state.projectFilter.label }),
            icon: "folder-tree",
          }
        : null,
      { id: "project-settings", label: t("Project settings"), icon: "settings" },
      state.canTurnIntoProject
        ? {
            id: "turn-into-project",
            label: t("Turn into project"),
            icon: "folder-plus",
            disabled: state.isRunning,
          }
        : null,
    ]),
    {
      id: "copy",
      label: t("Copy"),
      icon: "copy",
      children: [
        { id: "copy-path", label: t("Path"), icon: "folder" },
        ...(state.branch
          ? [{ id: "copy-branch" as const, label: t("Branch"), icon: "git-branch" }]
          : []),
        { id: "copy-thread", label: t("Thread"), icon: "message-square" },
        { id: "copy-thread-id", label: t("Thread ID"), icon: "hash" },
      ],
    },
  ];
  const danger: ReadonlyArray<ThreadActionMenuItem | null> = [
    { id: "archive", label: t("Archive thread"), icon: "archive", disabled: state.isRunning },
    { id: "delete", label: t("Delete"), destructive: true, icon: "trash" },
  ];
  const items = joinGroups([status, edit, related, danger]);
  return state.canOperate ? items : items.map(disableOperateActions);
}

function disableOperateActions(item: ThreadActionMenuItem): ThreadActionMenuItem {
  if (threadActionRequiresOperate(item.id)) {
    return {
      ...item,
      disabled: true,
      ...(item.children ? { children: item.children.map(disableAll) } : {}),
    };
  }
  return item.children ? { ...item, children: item.children.map(disableOperateActions) } : item;
}

function disableAll(item: ThreadActionMenuItem): ThreadActionMenuItem {
  return {
    ...item,
    disabled: true,
    ...(item.children ? { children: item.children.map(disableAll) } : {}),
  };
}
