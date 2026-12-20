/** Surface stores own resources; this sync owns their tabs. Hiding tabs keeps resources alive, while
 * closing a surface releases it through closeThreadSurface. */
import { isPhoneViewport } from "../mobile/usePhone";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@houston-app/client-runtime/environment";
import type { ScopedThreadRef } from "@houston-app/contracts";
import { useEffect } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  PULL_REQUESTS_PANEL_REF,
  selectThreadRightPanelState,
  useRightPanelStore,
  type ThreadRightPanelState,
} from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useHiddenCompanionsStore } from "./hiddenCompanions";
import { getLayoutBehavior } from "./layoutBehavior";
import {
  createLayoutTab,
  DEFAULT_LAYOUT_COMPANION_SIZES,
  findLayoutChatForThread,
  findLayoutPane,
  findLayoutSurfaceTabs,
  findLayoutTab,
  layoutChatSwaps,
  layoutShownChats,
  layoutTabContentKey,
  measureLayoutBeside,
  selectFocusedPane,
  selectFocusedTab,
  selectFocusedWorkspace,
  shareLayoutBeside,
  THREAD_TERMINAL_SURFACE_ID,
  type LayoutCompanionKind,
  type LayoutDirection,
  type LayoutState,
  type LayoutTab,
  type LayoutTabDestination,
  type LayoutTabLocation,
  type LayoutTabPlacement,
} from "./layoutModel";
import { readableLayoutColumnShare, useLayoutStore } from "./layoutStore";

const PULL_REQUESTS_PANEL_KEY = scopedThreadKey(PULL_REQUESTS_PANEL_REF);

/** Where the next surfaces a thread opens go, set right before opening them. */
export type LayoutSurfacePlacement =
  | { kind: "beside" }
  | { kind: "below" }
  | { kind: "pane"; paneId: string; index?: number; replaceTabId?: string }
  | { kind: "split"; paneId: string; side: LayoutDirection; exact?: boolean }
  | { kind: "column"; workspaceId: string; index: number }
  | { kind: "workspace"; workspaceId: string };

interface PlacementRequest {
  readonly threadKey: string;
  readonly placement: LayoutSurfacePlacement;
  /** A surface open took it; each request places one open. */
  used: boolean;
}

/** The opens running right now, innermost last. A request lives exactly as long as its open. */
const runningPlacements: PlacementRequest[] = [];

/**
 * Run `open` with `placement` set for the thread's next surface: beside its chat (alt+cmd+B),
 * below it (cmd+J), in a pane (a launcher, which it replaces), and so on. The surface stores
 * report a new surface synchronously, so the open that makes it is the one that claims the
 * placement; an open that makes none leaves nothing behind for a later open to take. An open that
 * finishes later (a browser session, a side chat, a setup dialog) claims it first through
 * `holdLayoutSurfacePlacement`.
 */
export function openLayoutSurfaceAt<T>(
  threadRef: ScopedThreadRef,
  placement: LayoutSurfacePlacement,
  open: () => T,
): T {
  const request: PlacementRequest = { threadKey: scopedThreadKey(threadRef), placement, used: false };
  runningPlacements.push(request);
  try {
    return open();
  } finally {
    runningPlacements.splice(runningPlacements.indexOf(request), 1);
  }
}

/**
 * Claim the placement of the open that is running for this thread, for a surface that is added
 * later. The returned function runs that add with the placement set again; it places exactly this
 * open however long it took and whatever else opened meanwhile. With no placement running it
 * runs the add as it is.
 */
export function holdLayoutSurfacePlacement(threadRef: ScopedThreadRef): <T>(add: () => T) => T {
  const placement = takePlacement(scopedThreadKey(threadRef), false);
  return placement === undefined
    ? (add) => add()
    : (add) => openLayoutSurfaceAt(threadRef, placement, add);
}

function takePlacement(threadKey: string, terminal: boolean): LayoutSurfacePlacement | undefined {
  for (let index = runningPlacements.length - 1; index >= 0; index -= 1) {
    const request = runningPlacements[index]!;
    if (request.used || request.threadKey !== threadKey) continue;
    const { kind } = request.placement;
    // Below (cmd+J) is for the thread's terminal, beside (alt+cmd+B) for its
    // other surfaces; the other kind's open leaves it for its own.
    if (kind === "below" ? !terminal : kind === "beside" ? terminal : false) continue;
    request.used = true;
    return request.placement;
  }
  return undefined;
}

/**
 * Where Settings › Layout puts a thread's terminal or side pane, relative to its chat. A phone
 * shows one pane at a time, so there they are tabs of the chat's own pane whatever Settings says.
 */
export function layoutSurfaceDestination(
  chat: LayoutTabLocation,
  terminal: boolean,
): LayoutTabDestination {
  const behavior = getLayoutBehavior();
  const placement =
    typeof window !== "undefined" && isPhoneViewport()
      ? "new-tab"
      : terminal
        ? behavior.terminalPlacement
        : behavior.sidePanePlacement;
  if (placement === "new-tab") {
    return {
      kind: "pane",
      paneId: chat.pane.id,
      index: behavior.newTabPosition === "end" ? chat.pane.tabs.length : chat.tabIndex + 1,
    };
  }
  if (placement === "new-column") {
    return {
      kind: "column",
      workspaceId: chat.workspace.id,
      index: terminal
        ? chat.workspace.columns.findIndex((column) => column.id === chat.column.id) + 1
        : chat.workspace.columns.length,
    };
  }
  return { kind: "split", paneId: chat.pane.id, side: terminal ? "down" : "right" };
}

export function layoutSurfacePlacement(
  chat: LayoutTabLocation,
  terminal: boolean,
): LayoutSurfacePlacement {
  const destination = layoutSurfaceDestination(chat, terminal);
  return destination.kind === "split" ? { kind: terminal ? "below" : "beside" } : destination;
}

/** Whether a surface tab sits where Settings puts it relative to its chat. */
export function atDestination(
  tab: LayoutTabLocation,
  chat: LayoutTabLocation,
  terminal: boolean,
): boolean {
  const destination = layoutSurfaceDestination(chat, terminal);
  if (destination.kind === "pane") return tab.pane.id === chat.pane.id;
  if (tab.workspace.id !== chat.workspace.id) return false;
  if (destination.kind === "column") {
    return (
      tab.column.id !== chat.column.id &&
      chat.workspace.columns[terminal ? destination.index : destination.index - 1]?.id ===
        tab.column.id
    );
  }
  return terminal
    ? tab.column.id === chat.column.id &&
        chat.column.panes[chat.column.panes.indexOf(chat.pane) + 1]?.id === tab.pane.id
    : chat.workspace.columns[chat.workspace.columns.indexOf(chat.column) + 1]?.id === tab.column.id;
}

/** The placement that opens a surface where a tab drop would put one. */
export function layoutSurfacePlacementForDestination(
  destination: LayoutTabDestination,
): LayoutSurfacePlacement {
  if (destination.kind === "pane") {
    return {
      kind: "pane",
      paneId: destination.paneId,
      ...(destination.index === undefined ? {} : { index: destination.index }),
    };
  }
  if (destination.kind === "split") {
    return {
      kind: "split",
      paneId: destination.paneId,
      side: destination.side,
      ...(destination.exact === undefined ? {} : { exact: destination.exact }),
    };
  }
  return { kind: "column", workspaceId: destination.workspaceId, index: destination.index };
}

function isTerminalTab(tab: LayoutTab): boolean {
  return tab.content.kind === "surface" && tab.content.surfaceId === THREAD_TERMINAL_SURFACE_ID;
}

function surfaceIdOf(tab: LayoutTab): string | null {
  return tab.content.kind === "surface" ? tab.content.surfaceId : null;
}

/** The chat tab showing a thread, a draft's included. */
export function findThreadChat(
  layout: LayoutState,
  threadRef: ScopedThreadRef,
): LayoutTabLocation | null {
  const draftId = useComposerDraftStore.getState().getDraftIdByRef(threadRef);
  return findLayoutChatForThread(layout, threadRef, draftId);
}

// The sync's own layout changes are not the user's.
let syncing = false;
function layoutUpdate(update: () => void) {
  const was = syncing;
  syncing = true;
  try {
    update();
  } finally {
    syncing = was;
  }
}

/** The remembered or template share for a beside or below placement. */
function besideShare(kind: LayoutCompanionKind): number {
  return (
    useLayoutStore.getState().companionShares[kind] ??
    getLayoutBehavior().companionShares[kind] ??
    DEFAULT_LAYOUT_COMPANION_SIZES[kind]
  );
}

/** Size the pane just placed beside or below its chat. */
export function shareWithChat(tabId: string, chatTabId: string, kind: LayoutCompanionKind) {
  useLayoutStore.setState((state) => ({
    layout: shareLayoutBeside(
      state.layout,
      tabId,
      chatTabId,
      kind,
      besideShare(kind),
      getLayoutBehavior().whenNoRoom,
      getLayoutBehavior().whenNoRoom === "shrink-then-scroll" ? readableLayoutColumnShare() : 0,
    ),
  }));
}

/** Remember how big the thread's beside or below pane was before it hides. */
function rememberShare(threadRef: ScopedThreadRef, kind: LayoutCompanionKind) {
  const layout = useLayoutStore.getState().layout;
  const chat = findThreadChat(layout, threadRef);
  if (!chat) return;
  const tab = findLayoutSurfaceTabs(layout, threadRef).find(
    (location) => isTerminalTab(location.tab) === (kind === "terminal"),
  );
  if (!tab) return;
  const share = measureLayoutBeside(
    layout,
    tab.tab.id,
    chat.tab.id,
    kind,
    getLayoutBehavior().whenNoRoom,
  );
  if (share === null) return;
  useLayoutStore.setState((state) => ({
    companionShares: { ...state.companionShares, [kind]: share },
  }));
}

/** Hide the terminal pane by keeping its tab beside its chat. */
export function hideThreadTerminalPane(threadRef: ScopedThreadRef): void {
  const store = useLayoutStore.getState();
  const chat = findThreadChat(store.layout, threadRef);
  const terminal = findLayoutSurfaceTabs(store.layout, threadRef).find((location) =>
    isTerminalTab(location.tab),
  );
  if (!chat || !terminal) return;
  rememberShare(threadRef, "terminal");
  layoutUpdate(() => {
    if (terminal.pane.id !== chat.pane.id) {
      store.moveTab(terminal.tab.id, {
        kind: "pane",
        paneId: chat.pane.id,
        index: chat.tabIndex + 1,
      });
    }
    store.focusTab(chat.tab.id);
  });
}

/**
 * Place new surface tabs of a thread. Returns the placement used, so a beside
 * or below one can be sized.
 */
function placeSurfaceTabs(
  threadRef: ScopedThreadRef,
  tabs: LayoutTab[],
  options: {
    activate: string | null;
    focus: boolean;
    terminal: boolean;
    /** Where the tabs go when no open claims a placement. */
    fallback?: LayoutSurfacePlacement | undefined;
  },
): void {
  const store = useLayoutStore.getState();
  const layout = store.layout;
  const pending = takePlacement(scopedThreadKey(threadRef), options.terminal) ?? options.fallback;
  const chat = findThreadChat(layout, threadRef);
  let placement: LayoutTabPlacement | null = null;
  let sizeAs: LayoutCompanionKind | null = null;
  let replaceTabId: string | null = null;
  if (
    pending?.kind === "pane" &&
    pending.replaceTabId !== undefined &&
    findLayoutTab(layout, (tab) => tab.id === pending.replaceTabId)?.tab.content.kind === "launcher"
  ) {
    placement = { kind: "after", tabId: pending.replaceTabId! };
    replaceTabId = pending.replaceTabId!;
  } else if (pending?.kind === "pane") {
    // The pane may have closed while the open was in flight: then the default chain.
    if (findLayoutPane(layout, pending.paneId)) {
      placement = {
        kind: "pane",
        paneId: pending.paneId,
        ...(pending.index === undefined ? {} : { index: pending.index }),
      };
    }
  } else if (pending?.kind === "split") {
    if (findLayoutPane(layout, pending.paneId)) {
      placement = {
        kind: "split",
        paneId: pending.paneId,
        side: pending.side,
        ...(pending.exact === undefined ? {} : { exact: pending.exact }),
      };
    }
  } else if (pending?.kind === "column") {
    if (layout.workspaces.some((workspace) => workspace.id === pending.workspaceId)) {
      placement = pending;
    }
  } else if (pending?.kind === "workspace") {
    const workspace = layout.workspaces.find((candidate) => candidate.id === pending.workspaceId);
    if (workspace) {
      placement = {
        kind: "column",
        workspaceId: workspace.id,
        index: workspace.columns.length,
      };
    }
  } else if (pending && chat) {
    placement = {
      kind: "split",
      paneId: chat.pane.id,
      side: pending.kind === "below" ? "down" : "right",
    };
    sizeAs = pending.kind === "below" ? "terminal" : "panel";
  }
  if (!placement) {
    // Next to the thread's other surfaces (its terminal keeps to itself).
    const siblings = findLayoutSurfaceTabs(layout, threadRef).filter(
      (location) =>
        isTerminalTab(location.tab) === options.terminal && !tabs.includes(location.tab),
    );
    const anchor =
      siblings.find((location) => location.pane.activeTabId === location.tab.id) ?? siblings.at(-1);
    if (anchor) placement = { kind: "after", tabId: anchor.tab.id };
    else if (chat) placement = { kind: "after", tabId: chat.tab.id };
    else {
      const pane = selectFocusedPane(layout);
      placement = pane
        ? { kind: "pane", paneId: pane.id }
        : {
            kind: "column",
            workspaceId: layout.focusedWorkspaceId,
            index: selectFocusedWorkspace(layout).columns.length,
          };
    }
  }
  layoutUpdate(() => {
    store.placeTabs(tabs, placement, {
      // A new pane shows its first tab at least.
      activate: options.activate ?? (replaceTabId !== null ? tabs[0]!.id : null),
      focus: options.focus,
    });
    if (replaceTabId !== null) store.closeTab(replaceTabId);
    if (sizeAs && chat) shareWithChat(tabs[0]!.id, chat.tab.id, sizeAs);
    if (!options.focus) {
      for (const tab of tabs) store.markTabUnseen(tab.id);
    }
  });
}

/** Points the thread's layout tabs showing surface `from` at surface `to`. */
function retargetReplacedSurface(threadRef: ScopedThreadRef, from: string, to: string) {
  layoutUpdate(() => {
    for (const location of findLayoutSurfaceTabs(useLayoutStore.getState().layout, threadRef)) {
      if (surfaceIdOf(location.tab) !== from) continue;
      useLayoutStore
        .getState()
        .replaceTabContent(location.tab.id, { kind: "surface", threadRef, surfaceId: to });
    }
  });
}

function closeTabs(ids: readonly string[]) {
  if (ids.length === 0) return;
  const set = new Set(ids);
  layoutUpdate(() => useLayoutStore.getState().closeTabsWhere((tab) => set.has(tab.id)));
}

const EMPTY_THREAD_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
};

/** Bring a thread's surface tabs in line with its store state after a change to it. */
function syncThreadSurfaces(
  threadRef: ScopedThreadRef,
  before: ThreadRightPanelState,
  after: ThreadRightPanelState,
  opened: { byUser: boolean; closing: boolean },
) {
  const layout = useLayoutStore.getState().layout;
  const tabs = findLayoutSurfaceTabs(layout, threadRef).filter(
    (location) => !isTerminalTab(location.tab),
  );
  if (!after.isOpen) {
    if (before.isOpen && tabs.length > 0) {
      rememberShare(threadRef, "panel");
      closeTabs(tabs.map((location) => location.tab.id));
    }
    return;
  }
  const focus = opened.byUser && !opened.closing;
  const threadKey = scopedThreadKey(threadRef);
  // Asking for a surface that followed its chat off screen brings that one back.
  if (focus && after.activeSurfaceId !== null) {
    useHiddenCompanionsStore.getState().forgetSurface(threadKey, after.activeSurfaceId);
  }
  const held = new Set(useHiddenCompanionsStore.getState().byThreadKey[threadKey]?.surfaceIds);
  const ids = new Set<string>(
    after.surfaces.flatMap((surface) => (held.has(surface.id) ? [] : [surface.id])),
  );
  closeTabs(
    tabs.filter((location) => !ids.has(surfaceIdOf(location.tab) ?? "")).map((l) => l.tab.id),
  );
  const placed = new Set(tabs.map((location) => surfaceIdOf(location.tab)));
  const missing = after.surfaces.filter(
    (surface) => ids.has(surface.id) && !placed.has(surface.id),
  );
  if (missing.length > 0) {
    // Shown again after hiding: back together beside the chat, as alt+cmd+B does.
    const chat = !before.isOpen && tabs.length === 0 ? findThreadChat(layout, threadRef) : null;
    const newTabs = missing.map((surface) =>
      createLayoutTab({ kind: "surface", threadRef, surfaceId: surface.id }),
    );
    const active = newTabs.find((tab) => surfaceIdOf(tab) === after.activeSurfaceId);
    placeSurfaceTabs(threadRef, newTabs, {
      activate: focus ? (active?.id ?? null) : null,
      focus: focus && active !== undefined,
      terminal: false,
      fallback: chat ? layoutSurfacePlacement(chat, false) : undefined,
    });
    if (active && focus) return;
  }
  // A user's open or pick of a surface that already has a tab shows it.
  if (focus && after.activeSurfaceId !== null) {
    const tab = findLayoutSurfaceTabs(useLayoutStore.getState().layout, threadRef).find(
      (location) => surfaceIdOf(location.tab) === after.activeSurfaceId,
    );
    if (tab) layoutUpdate(() => useLayoutStore.getState().focusTab(tab.tab.id));
  }
}

/**
 * Give an open thread's surfaces that have no tab one (alt+cmd+B when the
 * store already reads open): `focus` as a user's open does.
 */
export function placeMissingSurfaceTabs(threadRef: ScopedThreadRef, focus: boolean): void {
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  if (!state.isOpen) return;
  syncThreadSurfaces(threadRef, EMPTY_THREAD_STATE, state, { byUser: focus, closing: false });
}

function syncThreadTerminal(threadRef: ScopedThreadRef, open: boolean, focus = true) {
  const layout = useLayoutStore.getState().layout;
  const tab = findLayoutSurfaceTabs(layout, threadRef).find((location) =>
    isTerminalTab(location.tab),
  );
  if (!open) {
    if (tab) {
      rememberShare(threadRef, "terminal");
      closeTabs([tab.tab.id]);
    }
    return;
  }
  if (tab) return;
  const newTab = createLayoutTab({
    kind: "surface",
    threadRef,
    surfaceId: THREAD_TERMINAL_SURFACE_ID,
  });
  placeSurfaceTabs(threadRef, [newTab], { activate: newTab.id, focus, terminal: true });
}

/**
 * Threads whose surfaces were open before the layout showed them as tabs: set once per page load,
 * and emptied as each thread's chat tab adopts them.
 */
let legacySurfaceThreadKeys: Set<string> | null = null;

function layoutHoldsSurfaceTabs(layout: LayoutState): boolean {
  return layout.workspaces.some((workspace) =>
    workspace.columns.some((column) =>
      column.panes.some((pane) => pane.tabs.some((tab) => tab.content.kind === "surface")),
    ),
  );
}

/** A chat tab for a thread whose surfaces were open becomes that thread's surface tabs. */
function adoptLegacySurfaceTabs(layout: LayoutState) {
  if (!legacySurfaceThreadKeys?.size) return;
  for (const workspace of layout.workspaces) {
    for (const column of workspace.columns) {
      for (const pane of column.panes) {
        for (const tab of pane.tabs) {
          if (tab.content.kind !== "chat") continue;
          const target = tab.content.target;
          const draft =
            target.kind === "draft"
              ? useComposerDraftStore.getState().getDraftSession(target.draftId)
              : null;
          const threadRef =
            target.kind === "server"
              ? target.threadRef
              : draft
                ? { environmentId: draft.environmentId, threadId: draft.threadId }
                : null;
          if (!threadRef) continue;
          if (!legacySurfaceThreadKeys.delete(scopedThreadKey(threadRef))) continue;
          const focused = selectFocusedTab(useLayoutStore.getState().layout);
          const panel = selectThreadRightPanelState(
            useRightPanelStore.getState().byThreadKey,
            threadRef,
          );
          syncThreadSurfaces(threadRef, EMPTY_THREAD_STATE, panel, {
            byUser: true,
            closing: false,
          });
          if (
            selectThreadTerminalUiState(
              useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
              threadRef,
            ).terminalOpen
          ) {
            openLayoutSurfaceAt(threadRef, { kind: "below" }, () =>
              syncThreadTerminal(threadRef, true, false),
            );
          }
          if (focused) layoutUpdate(() => useLayoutStore.getState().focusTab(focused.id));
        }
      }
    }
  }
}

/**
 * Once the layout and both surface stores have loaded: surfaces left open by earlier builds become
 * tabs, tabs whose surface is gone close, and each store's open state matches what the layout shows.
 */
function reconcileOnLoad() {
  const rightPanel = useRightPanelStore.getState();
  let layout = useLayoutStore.getState().layout;
  // A layout that has never held a surface tab meets stores that still read open: those
  // surfaces predate the layout's tabs, so they become tabs rather than being hidden.
  if (legacySurfaceThreadKeys === null) {
    legacySurfaceThreadKeys = layoutHoldsSurfaceTabs(layout)
      ? new Set()
      : new Set([
          ...Object.entries(rightPanel.byThreadKey)
            .filter(([key, state]) => state.isOpen && key !== PULL_REQUESTS_PANEL_KEY)
            .map(([key]) => key),
          ...Object.entries(useTerminalUiStateStore.getState().terminalUiStateByThreadKey)
            .filter(([, state]) => state.terminalOpen)
            .map(([key]) => key),
        ]);
  }
  adoptLegacySurfaceTabs(layout);
  layout = useLayoutStore.getState().layout;
  // Tabs whose surface is gone.
  const threadKeys = new Set<string>();
  const gone: string[] = [];
  const terminalThreads: ScopedThreadRef[] = [];
  for (const workspace of layout.workspaces) {
    for (const column of workspace.columns) {
      for (const pane of column.panes) {
        for (const tab of pane.tabs) {
          if (tab.content.kind !== "surface") continue;
          const key = scopedThreadKey(tab.content.threadRef);
          if (tab.content.surfaceId === THREAD_TERMINAL_SURFACE_ID) {
            terminalThreads.push(tab.content.threadRef);
            continue;
          }
          const state = rightPanel.byThreadKey[key];
          if (!state?.surfaces.some((surface) => surface.id === surfaceIdOfContent(tab))) {
            gone.push(tab.id);
          } else threadKeys.add(key);
        }
      }
    }
  }
  closeTabs(gone);
  // Open where the layout shows them; hidden where it does not.
  for (const [key, state] of Object.entries(useRightPanelStore.getState().byThreadKey)) {
    if (key === PULL_REQUESTS_PANEL_KEY || legacySurfaceThreadKeys.has(key)) continue;
    const threadRef = parseScopedThreadKey(key);
    if (!threadRef) continue;
    const shown = threadKeys.has(key);
    if (state.isOpen !== shown) rightPanel.syncFromLayout(threadRef, { open: shown });
  }
  // A shown thread's surface added just before a reload whose layout save never landed.
  for (const key of threadKeys) {
    const threadRef = key === PULL_REQUESTS_PANEL_KEY ? null : parseScopedThreadKey(key);
    if (threadRef) placeMissingSurfaceTabs(threadRef, false);
  }
  const terminals = useTerminalUiStateStore.getState();
  const terminalKeys = new Set(terminalThreads.map((threadRef) => scopedThreadKey(threadRef)));
  for (const threadRef of terminalThreads) {
    if (
      !selectThreadTerminalUiState(terminals.terminalUiStateByThreadKey, threadRef).terminalOpen
    ) {
      terminals.setTerminalOpen(threadRef, true);
    }
  }
  for (const [key, state] of Object.entries(terminals.terminalUiStateByThreadKey)) {
    if (!state.terminalOpen || terminalKeys.has(key) || legacySurfaceThreadKeys.has(key)) continue;
    const threadRef = parseScopedThreadKey(key);
    if (threadRef) terminals.setTerminalOpen(threadRef, false);
  }
  adoptLegacySurfaceTabs(useLayoutStore.getState().layout);
}

function surfaceIdOfContent(tab: LayoutTab): string {
  return tab.content.kind === "surface" ? tab.content.surfaceId : "";
}

function chatThreadRef(target: ThreadRouteTarget): ScopedThreadRef | null {
  if (target.kind === "server") return target.threadRef;
  const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
  return draft ? scopeThreadRef(draft.environmentId, draft.threadId) : null;
}

/**
 * A thread's terminal and side panes follow its chat: when the chat leaves a pane for another
 * thread's, the ones at their default place hide (shells and browsers keep running), and the
 * chat that takes its place brings back what an earlier swap hid. Companions the user moved
 * elsewhere stay, and a chat tab that closed leaves its surfaces as they are.
 */
function followChatCompanions(layout: LayoutState, previous: LayoutState) {
  const hidden = new Set<string>();
  for (const swap of layoutChatSwaps(previous, layout, chatThreadRef)) {
    const from = chatThreadRef(swap.from);
    const to = chatThreadRef(swap.to);
    if (from && to && scopedThreadKey(from) === scopedThreadKey(to)) continue;
    if (from) {
      hidden.add(scopedThreadKey(from));
      hideFollowingCompanions(from, previous, layout);
    }
    if (to) showFollowingCompanions(to);
  }
  if (previous.focusedWorkspaceId !== layout.focusedWorkspaceId) return;
  // A chat that came back on screen without taking another's place brings back what it had hidden.
  const shownBefore = new Set(
    [...layoutShownChats(previous, chatThreadRef).values()].map((chat) =>
      layoutTabContentKey(chat),
    ),
  );
  const shownNow = [...layoutShownChats(layout, chatThreadRef).values()];
  for (const chat of shownNow) {
    if (shownBefore.has(layoutTabContentKey(chat))) continue;
    const threadRef = chatThreadRef(chat.target);
    if (threadRef) showFollowingCompanions(threadRef);
  }
  // A chat covered by one that moved in from another pane took no swap, yet left the screen.
  const threadsNow = new Set(
    shownNow.flatMap((chat) => {
      const threadRef = chatThreadRef(chat.target);
      return threadRef ? [scopedThreadKey(threadRef)] : [];
    }),
  );
  for (const chat of layoutShownChats(previous, chatThreadRef).values()) {
    const threadRef = chatThreadRef(chat.target);
    if (!threadRef) continue;
    const key = scopedThreadKey(threadRef);
    if (threadsNow.has(key) || hidden.has(key)) continue;
    hideFollowingCompanions(threadRef, previous, layout);
  }
}

/**
 * Whether a side pane still sits in a column of its own to the right of its chat. A column that
 * slid in between (another chat moved there) leaves it where the layout put it.
 */
function inSideColumnAfter(tab: LayoutTabLocation, chat: LayoutTabLocation): boolean {
  if (layoutSurfaceDestination(chat, false).kind === "pane") return false;
  if (tab.workspace.id !== chat.workspace.id) return false;
  const columns = chat.workspace.columns;
  return (
    columns.findIndex((column) => column.id === tab.column.id) >
      columns.findIndex((column) => column.id === chat.column.id) &&
    tab.column.panes.every((pane) => pane.tabs.every((other) => other.content.kind === "surface"))
  );
}

function hideFollowingCompanions(
  threadRef: ScopedThreadRef,
  previous: LayoutState,
  layout: LayoutState,
) {
  const chat = findThreadChat(previous, threadRef);
  // A chat tab that closed leaves its surfaces as they are; only one swapped off the pane hides them.
  if (!chat || !findLayoutTab(layout, (tab) => tab.id === chat.tab.id)) return;
  const tabs = findLayoutSurfaceTabs(previous, threadRef);
  // A tab this very change moved is the user arranging, not following.
  if (
    tabs.some(
      (tab) => findLayoutTab(layout, (other) => other.id === tab.tab.id)?.pane.id !== tab.pane.id,
    )
  ) {
    return;
  }
  const followsChat = (tab: LayoutTabLocation, terminal: boolean) =>
    tab.pane.id === chat.pane.id ||
    atDestination(tab, chat, terminal) ||
    (!terminal && inSideColumnAfter(tab, chat));
  const terminal = tabs.filter((location) => isTerminalTab(location.tab));
  const panel = tabs.filter((location) => !isTerminalTab(location.tab));
  const following = panel.filter((tab) => followsChat(tab, false));
  const hidePanel = panel.length > 0 && following.length === panel.length;
  // A tab the user took away stays where they arranged it; the rest still follow the chat.
  const hideTabs = hidePanel ? [] : following;
  const hideTerminal = terminal.length > 0 && terminal.every((tab) => followsChat(tab, true));
  if (!hidePanel && !hideTerminal && hideTabs.length === 0) return;
  useHiddenCompanionsStore.getState().remember(scopedThreadKey(threadRef), {
    panel: hidePanel,
    terminal: hideTerminal,
    surfaceIds: hideTabs.flatMap((location) => surfaceIdOf(location.tab) ?? []),
  });
  if (hidePanel) useRightPanelStore.getState().syncFromLayout(threadRef, { open: false });
  closeTabs(hideTabs.map((location) => location.tab.id));
  if (hideTerminal) useTerminalUiStateStore.getState().setTerminalOpen(threadRef, false);
}

function showFollowingCompanions(threadRef: ScopedThreadRef) {
  const store = useLayoutStore.getState();
  const chat = findThreadChat(store.layout, threadRef);
  if (!chat) return;
  const hidden = useHiddenCompanionsStore.getState().take(scopedThreadKey(threadRef));
  if (!hidden) return;
  const focused = selectFocusedTab(store.layout);
  if (hidden.panel) useRightPanelStore.getState().syncFromLayout(threadRef, { open: true });
  if (hidden.surfaceIds?.length) {
    // Beside the chat again, not next to the tab that stayed away.
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
    if (state.isOpen) {
      openLayoutSurfaceAt(threadRef, layoutSurfacePlacement(chat, false), () =>
        syncThreadSurfaces(threadRef, state, state, { byUser: false, closing: false }),
      );
    }
  }
  if (hidden.terminal) {
    openLayoutSurfaceAt(threadRef, layoutSurfacePlacement(chat, true), () =>
      useTerminalUiStateStore.getState().setTerminalOpen(threadRef, true),
    );
  }
  if (focused) layoutUpdate(() => useLayoutStore.getState().focusTab(focused.id));
}

/** A layout change the sync did not make: surface tabs that went away, focus that moved. */
function onLayoutChange(layout: LayoutState, previous: LayoutState) {
  if (syncing || layout === previous) return;
  followChatCompanions(layout, previous);
  const before = surfaceTabsOf(previous);
  const after = surfaceTabsOf(layout);
  const lostByThread = new Map<string, { threadRef: ScopedThreadRef; surfaceIds: string[] }>();
  for (const [tabId, content] of before) {
    if (after.has(tabId)) continue;
    const key = scopedThreadKey(content.threadRef);
    const entry = lostByThread.get(key) ?? { threadRef: content.threadRef, surfaceIds: [] };
    entry.surfaceIds.push(content.surfaceId);
    lostByThread.set(key, entry);
  }
  for (const [key, { threadRef, surfaceIds }] of lostByThread) {
    if (surfaceIds.includes(THREAD_TERMINAL_SURFACE_ID)) {
      // A terminal's tab gone some other way hides it; its shells keep running.
      useTerminalUiStateStore.getState().setTerminalOpen(threadRef, false);
    }
    const others = surfaceIds.filter((id) => id !== THREAD_TERMINAL_SURFACE_ID);
    if (others.length === 0) continue;
    const remaining = [...after.values()].some(
      (content) =>
        scopedThreadKey(content.threadRef) === key &&
        content.surfaceId !== THREAD_TERMINAL_SURFACE_ID,
    );
    const held = useHiddenCompanionsStore.getState().byThreadKey[key]?.surfaceIds?.length;
    // None left, on screen or held back: the thread's surfaces hide. Some left: the ones gone close.
    useRightPanelStore
      .getState()
      .syncFromLayout(threadRef, remaining || held ? { dropSurfaceIds: others } : { open: false });
  }
  // The store's shown surface follows focus.
  const focused = selectFocusedTab(layout);
  if (
    focused?.content.kind === "surface" &&
    focused.content.surfaceId !== THREAD_TERMINAL_SURFACE_ID &&
    focused.id !== selectFocusedTab(previous)?.id
  ) {
    useRightPanelStore
      .getState()
      .syncFromLayout(focused.content.threadRef, { activeSurfaceId: focused.content.surfaceId });
  }
}

function surfaceTabsOf(
  layout: LayoutState,
): Map<string, Extract<LayoutTab["content"], { kind: "surface" }>> {
  const tabs = new Map<string, Extract<LayoutTab["content"], { kind: "surface" }>>();
  for (const workspace of layout.workspaces) {
    for (const column of workspace.columns) {
      for (const pane of column.panes) {
        for (const tab of pane.tabs) {
          if (tab.content.kind === "surface") tabs.set(tab.id, tab.content);
        }
      }
    }
  }
  return tabs;
}

let running = 0;
let stop: (() => void) | null = null;

function start(): () => void {
  reconcileOnLoad();
  const unsubscribers = [
    useRightPanelStore.subscribe((state, previous) => {
      if (state.byThreadKey === previous.byThreadKey) return;
      const keys = new Set([
        ...Object.keys(state.byThreadKey),
        ...Object.keys(previous.byThreadKey),
      ]);
      for (const key of keys) {
        if (key === PULL_REQUESTS_PANEL_KEY) continue;
        const before = previous.byThreadKey[key] ?? EMPTY_THREAD_STATE;
        const after = state.byThreadKey[key] ?? EMPTY_THREAD_STATE;
        if (before === after) continue;
        const threadRef = parseScopedThreadKey(key);
        if (!threadRef) continue;
        const replacement = state.surfaceReplacementByThreadKey[key];
        if (replacement && replacement !== previous.surfaceReplacementByThreadKey[key]) {
          retargetReplacedSurface(threadRef, replacement.from, replacement.to);
        }
        syncThreadSurfaces(threadRef, before, after, {
          byUser:
            (state.userActionRevisionByThreadKey[key] ?? 0) !==
            (previous.userActionRevisionByThreadKey[key] ?? 0),
          closing:
            (state.closeRevisionByThreadKey[key] ?? 0) !==
            (previous.closeRevisionByThreadKey[key] ?? 0),
        });
      }
    }),
    useTerminalUiStateStore.subscribe((state, previous) => {
      if (state.terminalUiStateByThreadKey === previous.terminalUiStateByThreadKey) return;
      const keys = new Set([
        ...Object.keys(state.terminalUiStateByThreadKey),
        ...Object.keys(previous.terminalUiStateByThreadKey),
      ]);
      for (const key of keys) {
        const open = state.terminalUiStateByThreadKey[key]?.terminalOpen ?? false;
        const was = previous.terminalUiStateByThreadKey[key]?.terminalOpen ?? false;
        if (open === was) continue;
        const threadRef = parseScopedThreadKey(key);
        if (threadRef) {
          syncThreadTerminal(threadRef, open);
          if (open) useLayoutStore.getState().showHint({ kind: "terminal", threadRef });
        }
      }
    }),
    useLayoutStore.subscribe((state, previous) => onLayoutChange(state.layout, previous.layout)),
  ];
  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}

/** Mounted by the layout host; the sync runs while any host is mounted. */
export function useLayoutSurfaceSync(): void {
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Start cross-store surface subscriptions for the first mounted host and release them after the last host leaves.
  useEffect(() => {
    running += 1;
    if (running === 1) stop = start();
    return () => {
      running -= 1;
      if (running === 0) {
        stop?.();
        stop = null;
      }
    };
  }, []);
}
