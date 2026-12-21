/**
 * Workspace operations the switcher needs on top of the layout model: naming with the server's
 * bound, reordering any workspace, and deleting one. A refusal comes back as text that names the
 * offending value and the rule, so the surface can show it as is.
 */
import { scopedThreadKey } from "@houston-app/client-runtime/environment";
import {
  HOUSTON_LAYOUT_WORKSPACE_LIMITS,
  type HoustonLayoutWorkspaceIcon,
} from "@houston-app/contracts/houston/layoutWorkspaces";

import {
  appendEmptyLayoutWorkspace,
  findLayoutPane,
  findLayoutTabByContent,
  focusLayoutPane,
  focusLayoutWorkspace,
  isBlankLayoutWorkspace,
  isEmptyWorkspaceRetained,
  keepLayoutWorkspaceWhenEmpty,
  moveLayoutTab,
  normalizeLayout,
  placeLayoutContent,
  renameLayoutWorkspace,
  selectFocusedPane,
  type LayoutState,
  type LayoutTabContent,
  type LayoutTab,
  type LayoutWorkspace,
  workspaceIconKey,
} from "./layoutModel";

/** The longest name the server stores; a longer one is refused here before it is saved. */
export const WORKSPACE_NAME_MAX_CHARS = HOUSTON_LAYOUT_WORKSPACE_LIMITS.nameChars;

export interface WorkspaceResult {
  readonly state: LayoutState;
  /** Why nothing changed, or null when the operation applied. */
  readonly refusal: string | null;
}

/**
 * Workspaces as a person counts them: every one with something in it, every one the server stores
 * or the user created, those threads belong to, plus the empty one while it has focus. The unfocused trailing empty
 * workspace is plumbing, not a workspace.
 */
export function listLayoutWorkspaces(state: LayoutState): LayoutWorkspace[] {
  return state.workspaces.filter(
    (workspace) =>
      !isBlankLayoutWorkspace(workspace) ||
      workspace.keepWhenEmpty === true ||
      workspace.id === state.focusedWorkspaceId ||
      isEmptyWorkspaceRetained(workspace.id),
  );
}

/** What a workspace is called where it is listed: its name, else `resolveTitle`'s, else its place. */
export function workspaceDisplayName(
  workspace: LayoutWorkspace,
  position: number,
  resolveTitle?: (workspace: LayoutWorkspace) => string | null,
): string {
  const named = workspace.name?.trim();
  if (named) return named;
  // A blank workspace's only tab is a launcher, which says nothing about the workspace.
  const blank = isBlankLayoutWorkspace(workspace);
  const title = blank ? undefined : resolveTitle?.(workspace)?.trim();
  if (title) return title;
  return blank ? "Empty workspace" : `Workspace ${position + 1}`;
}

function describe(workspace: LayoutWorkspace, state: LayoutState): string {
  return workspace.name ?? `Workspace ${state.workspaces.indexOf(workspace) + 1}`;
}

function nameRefusal(name: string): string | null {
  const length = name.trim().length;
  return length > WORKSPACE_NAME_MAX_CHARS
    ? `A workspace name is at most ${WORKSPACE_NAME_MAX_CHARS} characters; got ${length}.`
    : null;
}

/** The name a new workspace starts with: the next number after those listed that no name uses. */
export function nextDefaultWorkspaceName(state: LayoutState): string {
  const taken = new Set(
    state.workspaces.map((workspace) => workspace.name?.trim().toLowerCase()).filter(Boolean),
  );
  let number = listLayoutWorkspaces(state).length + 1;
  while (taken.has(`workspace ${number}`)) number += 1;
  return `Workspace ${number}`;
}

/**
 * Go to a new workspace at the end of the list and name it. It stays after its last tab closes.
 * Only the unused spare at the bottom is taken over, shown if it was hidden; a workspace the user
 * made, empty or not, hidden or not, keeps its name, id and threads.
 */
export function createLayoutWorkspaceNamed(state: LayoutState, name: string): WorkspaceResult {
  const refusal = nameRefusal(name);
  if (refusal) return { state, refusal };
  const last = state.workspaces.at(-1)!;
  let base = state;
  let id = last.id;
  if (!isTrailingBlankWorkspace(last)) {
    const appended = appendEmptyLayoutWorkspace(state);
    base = appended.state;
    id = appended.workspaceId;
  }
  const focused = focusLayoutWorkspace(base, id);
  const named = renameLayoutWorkspace(focused, id, name);
  // The spare can be a hidden one; the workspace being named must be shown.
  const shown = setLayoutWorkspaceHidden(named, id, false);
  return { state: keepLayoutWorkspaceWhenEmpty(shown, id), refusal: null };
}

export function renameLayoutWorkspaceChecked(
  state: LayoutState,
  workspaceId: string,
  name: string,
): WorkspaceResult {
  if (!state.workspaces.some((workspace) => workspace.id === workspaceId)) {
    return {
      state,
      refusal: `Workspace '${workspaceId}' does not exist, so it cannot be renamed.`,
    };
  }
  const refusal = nameRefusal(name);
  if (refusal) return { state, refusal };
  return { state: renameLayoutWorkspace(state, workspaceId, name), refusal: null };
}

/** The unfocused placeholder workspace at the bottom of the stack, which is not a real workspace. */
function isTrailingBlankWorkspace(workspace: LayoutWorkspace): boolean {
  return (
    isBlankLayoutWorkspace(workspace) &&
    workspace.keepWhenEmpty !== true &&
    !isEmptyWorkspaceRetained(workspace.id)
  );
}

/**
 * Swap a workspace with the one below (1) or above (-1) without moving focus. The empty workspace
 * at the bottom stays there.
 */
export function moveLayoutWorkspaceById(
  state: LayoutState,
  workspaceId: string,
  delta: 1 | -1,
): LayoutState {
  const index = state.workspaces.findIndex((workspace) => workspace.id === workspaceId);
  const workspace = state.workspaces[index];
  const other = state.workspaces[index + delta];
  if (
    !workspace ||
    !other ||
    isTrailingBlankWorkspace(workspace) ||
    isTrailingBlankWorkspace(other)
  ) {
    return state;
  }
  const workspaces = [...state.workspaces];
  workspaces[index] = other;
  workspaces[index + delta] = workspace;
  return { ...state, workspaces };
}

function chatTabsOf(workspace: LayoutWorkspace): LayoutTab[] {
  return workspace.columns
    .flatMap((column) => column.panes)
    .flatMap((pane) => pane.tabs)
    .filter((tab) => tab.content.kind === "chat");
}

/**
 * Remove a workspace. The chats of its surviving threads move to the end of the last pane of the
 * first remaining workspace, as the server does when it deletes one. Everything else goes with it:
 * the chats of `deletedThreads`, unsent drafts, surfaces, launchers and pages.
 * The last workspace is refused: one must always remain.
 */
export function deleteLayoutWorkspace(
  state: LayoutState,
  workspaceId: string,
  options: {
    /** `scopedThreadKey`s of the threads the caller deleted along with the workspace. */
    readonly deletedThreads?: ReadonlySet<string>;
  } = {},
): WorkspaceResult {
  const target = state.workspaces.find((workspace) => workspace.id === workspaceId);
  if (!target) {
    const known = state.workspaces.map((workspace) => workspace.id).join(", ");
    return {
      state,
      refusal: `Workspace '${workspaceId}' does not exist, so it cannot be deleted. Known workspaces: ${known}.`,
    };
  }
  const counted = listLayoutWorkspaces(state);
  if (!counted.includes(target)) {
    return { state, refusal: "An empty workspace that is not open has nothing to delete." };
  }
  if (counted.length <= 1) {
    return {
      state,
      refusal: `'${describe(target, state)}' is the last workspace (${counted.length} of ${counted.length}); at least 1 must remain.`,
    };
  }
  const home = state.workspaces.find((workspace) => workspace !== target)!;
  let moved = state;
  const survives = (tab: LayoutTab) =>
    tab.content.kind === "chat" &&
    tab.content.target.kind === "server" &&
    options.deletedThreads?.has(scopedThreadKey(tab.content.target.threadRef)) !== true;
  for (const tab of chatTabsOf(target).filter(survives)) {
    const homeNow = moved.workspaces.find((workspace) => workspace.id === home.id)!;
    const lastColumn = homeNow.columns.at(-1);
    const lastPane = lastColumn?.panes.at(-1);
    moved = moveLayoutTab(
      moved,
      tab.id,
      lastPane
        ? { kind: "pane", paneId: lastPane.id }
        : { kind: "column", workspaceId: home.id, index: 0 },
    );
  }
  const remaining = moved.workspaces.filter((workspace) => workspace.id !== target.id);
  const focusedWorkspaceId =
    state.focusedWorkspaceId === target.id ? home.id : state.focusedWorkspaceId;
  const next = normalizeLayout({ workspaces: remaining, focusedWorkspaceId });
  return { state: next, refusal: null };
}

function mapWorkspace(
  state: LayoutState,
  workspaceId: string,
  change: (workspace: LayoutWorkspace) => LayoutWorkspace,
): LayoutState {
  let changed = false;
  const workspaces = state.workspaces.map((workspace) => {
    if (workspace.id !== workspaceId) return workspace;
    const next = change(workspace);
    changed = next !== workspace;
    return next;
  });
  return changed ? { ...state, workspaces } : state;
}

/** Pin a workspace (`now` is when) or unpin it. The sidebar lists pinned workspaces first. */
export function setLayoutWorkspacePinned(
  state: LayoutState,
  workspaceId: string,
  pinned: boolean,
  now: string,
): LayoutState {
  return mapWorkspace(state, workspaceId, (workspace) => {
    const isPinned = (workspace.pinnedAt ?? null) !== null;
    if (isPinned === pinned) return workspace;
    return { ...workspace, pinnedAt: pinned ? now : null };
  });
}

/** Set a workspace's sidebar icon, or remove it with null. */
export function setLayoutWorkspaceIcon(
  state: LayoutState,
  workspaceId: string,
  icon: HoustonLayoutWorkspaceIcon | null,
): LayoutState {
  return mapWorkspace(state, workspaceId, (workspace) => {
    if (workspaceIconKey(workspace.icon) === workspaceIconKey(icon)) return workspace;
    const { icon: _previous, ...rest } = workspace;
    return icon === null ? rest : { ...rest, icon };
  });
}

/** Hide a workspace from the sidebar's list, or show it again. The strip still holds it. */
export function setLayoutWorkspaceHidden(
  state: LayoutState,
  workspaceId: string,
  hidden: boolean,
): LayoutState {
  return mapWorkspace(state, workspaceId, (workspace) =>
    (workspace.hidden ?? false) === hidden ? workspace : { ...workspace, hidden },
  );
}

/**
 * Put a workspace just before or after another (a drag in the sidebar). The empty workspace at
 * the bottom of the stack stays last, so a drop beside it lands above it.
 */
export function reorderLayoutWorkspace(
  state: LayoutState,
  workspaceId: string,
  targetId: string,
  side: "before" | "after",
): LayoutState {
  if (workspaceId === targetId) return state;
  const moving = state.workspaces.find((workspace) => workspace.id === workspaceId);
  const target = state.workspaces.find((workspace) => workspace.id === targetId);
  if (!moving || !target || isTrailingBlankWorkspace(moving)) return state;
  const rest = state.workspaces.filter((workspace) => workspace.id !== workspaceId);
  let index = rest.indexOf(target) + (side === "after" ? 1 : 0);
  if (isTrailingBlankWorkspace(rest.at(-1)!)) index = Math.min(index, rest.length - 1);
  const workspaces = [...rest.slice(0, index), moving, ...rest.slice(index)];
  return workspaces.every((workspace, i) => workspace === state.workspaces[i])
    ? state
    : { ...state, workspaces };
}

/**
 * Put a thread's chat at the end of a workspace: move the tab that shows it, or open one there.
 * The user stays where they were unless the moved tab was the one they were on.
 */
export function moveLayoutChatToWorkspace(
  state: LayoutState,
  content: Extract<LayoutTabContent, { kind: "chat" }>,
  workspaceId: string,
): WorkspaceResult {
  const target = state.workspaces.find((workspace) => workspace.id === workspaceId);
  if (!target) {
    const known = state.workspaces.map((workspace) => workspace.id).join(", ");
    return {
      state,
      refusal: `Workspace '${workspaceId}' does not exist, so the thread cannot move there. Known workspaces: ${known}.`,
    };
  }
  const existing = findLayoutTabByContent(state, content);
  if (existing?.workspace.id === workspaceId) return { state, refusal: null };
  const focusedPaneId = selectFocusedPane(state)?.id ?? null;
  const placed = placeLayoutContent(state, content, {
    kind: "column",
    workspaceId,
    index: target.columns.length,
  });
  const stays =
    focusedPaneId !== null &&
    existing?.pane.id !== focusedPaneId &&
    findLayoutPane(placed, focusedPaneId) !== null;
  return { state: stays ? focusLayoutPane(placed, focusedPaneId) : placed, refusal: null };
}
