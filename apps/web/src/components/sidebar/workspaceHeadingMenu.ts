import type { ContextMenuItem } from "@houston-app/contracts";
import type { Translate } from "~/i18n/useT";

export type WorkspaceHeadingMenuAction =
  | "new-thread"
  | "rename"
  | "icon"
  | "toggle-pin"
  | "move-up"
  | "move-down"
  | "hide"
  | "delete"
  | "close-ready"
  | "new-workspace"
  | "hidden-workspaces"
  | `show-workspace:${string}`;

const SHOW_WORKSPACE_PREFIX = "show-workspace:";

/** The workspace heading's menu, shared by its actions button, right-click and the context-menu key. */
export function workspaceHeadingMenuItems(input: {
  pinned: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  readyCount: number;
  hiddenWorkspaces: ReadonlyArray<{ id: string; name: string }>;
  translate?: Translate;
}): ReadonlyArray<ContextMenuItem<WorkspaceHeadingMenuAction>> {
  const t = input.translate ?? ((source: string) => source);
  const items: ContextMenuItem<WorkspaceHeadingMenuAction>[] = [
    { id: "new-thread", label: t("New thread"), icon: "message-square-plus" },
    { id: "rename", label: t("Rename workspace"), icon: "pencil" },
    { id: "icon", label: t("Workspace icon…"), icon: "smile" },
    {
      id: "toggle-pin",
      label: input.pinned ? t("Unpin workspace") : t("Pin workspace"),
      icon: input.pinned ? "pin-off" : "pin",
      separatorBefore: true,
    },
    { id: "move-up", label: t("Move workspace up"), icon: "arrow-up", disabled: !input.canMoveUp },
    {
      id: "move-down",
      label: t("Move workspace down"),
      icon: "arrow-down",
      disabled: !input.canMoveDown,
    },
    { id: "hide", label: t("Hide workspace"), icon: "eye-off" },
    { id: "delete", label: t("Delete workspace…"), icon: "trash", destructive: true },
    {
      id: "close-ready",
      label: t("Close all ready"),
      icon: "circle-check",
      disabled: input.readyCount === 0,
      separatorBefore: true,
    },
    { id: "new-workspace", label: t("New workspace"), icon: "plus", separatorBefore: true },
  ];
  if (input.hiddenWorkspaces.length > 0) {
    items.push({
      id: "hidden-workspaces",
      label: t("Show hidden workspaces"),
      icon: "eye",
      children: input.hiddenWorkspaces.map((workspace) => ({
        id: `${SHOW_WORKSPACE_PREFIX}${workspace.id}`,
        label: workspace.name,
      })),
    });
  }
  return items;
}

/** The hidden workspace a `show-workspace:` action names, or null for every other action. */
export function hiddenWorkspaceIdFromAction(action: WorkspaceHeadingMenuAction): string | null {
  return action.startsWith(SHOW_WORKSPACE_PREFIX)
    ? action.slice(SHOW_WORKSPACE_PREFIX.length)
    : null;
}
