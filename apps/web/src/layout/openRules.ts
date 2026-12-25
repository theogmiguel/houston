/** Surface toggles reuse saved placement and hide tabs without ending resources; ordinary opens
 * create tabs. */
import type { ScopedThreadRef } from "@houston-app/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import type { ThreadRouteTarget } from "../threadRoutes";
import {
  createLayoutLauncherContent,
  findLayoutLauncherFor,
  findLayoutPane,
  findLayoutSurfaceTabs,
  selectFocusedWorkspace,
  THREAD_TERMINAL_SURFACE_ID,
  type LayoutState,
  type LayoutTabLocation,
  type LayoutTabDestination,
} from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import {
  atDestination,
  findThreadChat,
  hideThreadTerminalPane,
  layoutSurfaceDestination,
  layoutSurfacePlacement,
  openLayoutSurfaceAt,
  placeMissingSurfaceTabs,
  shareWithChat,
} from "./surfaceSync";

/** Hides a thread's side panes; their surfaces and resources stay, and show again when asked. */
function hideThreadSurfaces(threadRef: ScopedThreadRef): void {
  useRightPanelStore.getState().syncFromLayout(threadRef, { open: false });
}

function onScreen(layout: LayoutState, location: LayoutTabLocation): boolean {
  return (
    location.pane.activeTabId === location.tab.id &&
    selectFocusedWorkspace(layout).id === location.workspace.id
  );
}

/**
 * Move tabs into one pane beside (`right`) or below (`down`) a chat's pane,
 * at the share that side remembers, showing the one that was showing.
 */
function gatherBeside(tabs: LayoutTabLocation[], chat: LayoutTabLocation, side: "right" | "down") {
  gatherAt(tabs, chat, { kind: "split", paneId: chat.pane.id, side });
}

function gatherAt(
  tabs: LayoutTabLocation[],
  chat: LayoutTabLocation,
  destination: LayoutTabDestination,
) {
  const store = useLayoutStore.getState();
  const [first, ...rest] = tabs;
  if (!first) return;
  store.moveTab(first.tab.id, destination);
  if (destination.kind === "split") {
    shareWithChat(first.tab.id, chat.tab.id, destination.side === "down" ? "terminal" : "panel");
  }
  const pane = useLayoutStore
    .getState()
    .layout.workspaces.flatMap((workspace) => workspace.columns)
    .flatMap((column) => column.panes)
    .find((candidate) => candidate.tabs.some((tab) => tab.id === first.tab.id));
  if (!pane) return;
  for (const location of rest) store.moveTab(location.tab.id, { kind: "pane", paneId: pane.id });
  const shown = tabs.find((location) => location.pane.activeTabId === location.tab.id) ?? first;
  store.focusTab(shown.tab.id);
}

/**
 * alt+cmd+B for a thread. `openDefault` opens the surface Settings says the
 * side pane opens on and returns whether it did.
 */
export function toggleThreadSidePane(threadRef: ScopedThreadRef, openDefault: () => boolean): void {
  const store = useLayoutStore.getState();
  const layout = store.layout;
  const chat = findThreadChat(layout, threadRef);
  const tabs = findLayoutSurfaceTabs(layout, threadRef).filter(
    (location) =>
      location.tab.content.kind === "surface" &&
      location.tab.content.surfaceId !== THREAD_TERMINAL_SURFACE_ID,
  );
  if (tabs.length > 0) {
    // With the chat closed there is no beside, and hiding them would leave
    // nothing of the thread to bring them back from.
    if (!chat) return;
    const besideShowing = tabs.some(
      (location) => onScreen(layout, location) && atDestination(location, chat, false),
    );
    if (besideShowing) {
      hideThreadSurfaces(threadRef);
      return;
    }
    gatherAt(tabs, chat, layoutSurfaceDestination(chat, false));
    return;
  }
  const launcher =
    chat && chat.tab.content.kind === "chat"
      ? findLayoutLauncherFor(layout, chat.tab.content.target)
      : null;
  if (launcher) {
    store.closeTab(launcher.tab.id);
    if (chat) store.focusTab(chat.tab.id);
    return;
  }
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  const open = (): boolean => {
    if (state.surfaces.length === 0) return openDefault();
    // Open in the store with no tab shown: showing again would change nothing.
    if (state.isOpen) placeMissingSurfaceTabs(threadRef, true);
    else useRightPanelStore.getState().show(threadRef);
    return true;
  };
  if (chat ? openLayoutSurfaceAt(threadRef, layoutSurfacePlacement(chat, false), open) : open()) {
    return;
  }
  if (!chat || chat.tab.content.kind !== "chat") return;
  store.placeContent(
    createLayoutLauncherContent(chat.tab.content.target),
    layoutSurfaceDestination(chat, false),
  );
}

/**
 * cmd+D and cmd+L for a thread: the diff or linked pull requests tab hidden behind another
 * tab comes forward; otherwise `toggle` opens it where the side pane goes or hides it.
 */
export function toggleThreadSurfaceTab(
  threadRef: ScopedThreadRef,
  surfaceId: "diff" | "pull-requests",
  toggle: () => void,
): void {
  const layout = useLayoutStore.getState().layout;
  const tab = findLayoutSurfaceTabs(layout, threadRef).find(
    (location) =>
      location.tab.content.kind === "surface" && location.tab.content.surfaceId === surfaceId,
  );
  if (tab && !onScreen(layout, tab)) {
    useLayoutStore.getState().focusTab(tab.tab.id);
    return;
  }
  toggle();
}

/** cmd+J for a thread. `open` starts or reattaches its terminal sessions and shows them. */
export function toggleThreadTerminalPane(threadRef: ScopedThreadRef, open: () => void): void {
  const layout = useLayoutStore.getState().layout;
  const chat = findThreadChat(layout, threadRef);
  const tab = findLayoutSurfaceTabs(layout, threadRef).find(
    (location) =>
      location.tab.content.kind === "surface" &&
      location.tab.content.surfaceId === THREAD_TERMINAL_SURFACE_ID,
  );
  if (!tab) {
    if (chat) openLayoutSurfaceAt(threadRef, layoutSurfacePlacement(chat, true), open);
    else open();
    return;
  }
  const placed = chat !== null && atDestination(tab, chat, true);
  if (onScreen(layout, tab) && (placed || !chat)) {
    if (chat) hideThreadTerminalPane(threadRef);
    else useTerminalUiStateStore.getState().setTerminalOpen(threadRef, false);
    return;
  }
  if (chat && !placed) {
    gatherAt([tab], chat, layoutSurfaceDestination(chat, true));
    useLayoutStore.getState().showHint({ kind: "terminal", threadRef });
    return;
  }
  useLayoutStore.getState().focusTab(tab.tab.id);
  useLayoutStore.getState().showHint({ kind: "terminal", threadRef });
}

/**
 * Show a thread's chat: focus its tab, or open one left of `paneId` (the
 * surface pane asking for it, e.g. a browser sending an annotation).
 */
export function showThreadChatBeside(threadRef: ScopedThreadRef, paneId: string | null): void {
  const store = useLayoutStore.getState();
  const chat = findThreadChat(store.layout, threadRef);
  if (chat) {
    store.focusTab(chat.tab.id);
    return;
  }
  const draftId = readThreadShell(threadRef)
    ? null
    : useComposerDraftStore.getState().getDraftIdByRef(threadRef);
  const target: ThreadRouteTarget = draftId
    ? { kind: "draft", draftId }
    : { kind: "server", threadRef };
  const content = { kind: "chat", target } as const;
  if (paneId !== null && findLayoutPane(store.layout, paneId)) {
    store.placeContent(content, { kind: "split", paneId, side: "left" });
  } else {
    store.openTab(content);
  }
}

/**
 * A workspace for one pull request (pen u9hG1h): move (or open) the thread
 * into a new workspace named after the PR, bring its surfaces along beside it
 * and open its terminal below it.
 */
export function openPullRequestWorkspace(threadRef: ScopedThreadRef, number: number): void {
  const store = useLayoutStore.getState();
  store.showChatInNewWorkspace({ kind: "server", threadRef }, `PR #${number}`);
  const layout = useLayoutStore.getState().layout;
  const chat = findThreadChat(layout, threadRef);
  let terminalBelow = false;
  if (chat) {
    const tabs = findLayoutSurfaceTabs(layout, threadRef);
    const isTerminal = (location: LayoutTabLocation) =>
      location.tab.content.kind === "surface" &&
      location.tab.content.surfaceId === THREAD_TERMINAL_SURFACE_ID;
    gatherBeside(
      tabs.filter((location) => !isTerminal(location)),
      chat,
      "right",
    );
    // An open terminal comes along below; opening it again would not move it.
    const terminal = tabs.find(isTerminal);
    if (terminal) gatherBeside([terminal], chat, "down");
    else terminalBelow = true;
    store.focusTab(chat.tab.id);
  }
  const openTerminal = () => useTerminalUiStateStore.getState().setTerminalOpen(threadRef, true);
  if (terminalBelow) openLayoutSurfaceAt(threadRef, { kind: "below" }, openTerminal);
  else openTerminal();
}
