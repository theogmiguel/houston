/**
 * A pane's tab multi-selection. It lives on this device only and ends with the session: the
 * layout the server syncs between devices never carries it, and it sits outside `useLayoutStore`
 * so selecting never notifies layout subscribers.
 */
import { create } from "zustand";

import { selectTabRange } from "../lib/tabSelection";
import { isMacPlatform } from "../lib/utils";
import { findLayoutPane, findLayoutTab, selectFocusedPane } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";

const EMPTY_IDS: ReadonlySet<string> = new Set();

interface PaneTabSelectionState {
  readonly paneId: string | null;
  /** The tab a Shift-click range starts from. */
  readonly anchorId: string | null;
  /** The tabs toggled by Cmd/Ctrl-click, before a Shift-click range joined them. */
  readonly baseIds: ReadonlySet<string>;
  /** The selected tabs of `paneId`; empty unless there are two or more. */
  readonly selectedIds: ReadonlySet<string>;
}

const EMPTY_SELECTION: PaneTabSelectionState = {
  paneId: null,
  anchorId: null,
  baseIds: EMPTY_IDS,
  selectedIds: EMPTY_IDS,
};

const usePaneTabSelectionStore = create<PaneTabSelectionState>()(() => EMPTY_SELECTION);

/** Does nothing, without allocating, while nothing is selected. */
export function clearPaneTabSelection(): void {
  if (usePaneTabSelectionStore.getState().paneId === null) return;
  usePaneTabSelectionStore.setState(EMPTY_SELECTION);
}

/** A tab's own selected flag, so a selection change re-renders only the tabs it flips. */
export function useIsLayoutTabSelected(tabId: string): boolean {
  return usePaneTabSelectionStore((state) => state.paneId !== null && state.selectedIds.has(tabId));
}

export function isLayoutTabSelected(tabId: string): boolean {
  return usePaneTabSelectionStore.getState().selectedIds.has(tabId);
}

export function hasPaneTabSelection(): boolean {
  return usePaneTabSelectionStore.getState().selectedIds.size >= 2;
}

/** The selected tabs of `paneId` (any pane when absent) in the pane's tab order. */
export function readSelectedLayoutTabIds(paneId?: string): readonly string[] {
  const state = usePaneTabSelectionStore.getState();
  if (state.paneId === null || state.selectedIds.size < 2) return [];
  if (paneId !== undefined && state.paneId !== paneId) return [];
  const pane = findLayoutPane(useLayoutStore.getState().layout, state.paneId)?.pane;
  if (!pane) return [];
  return pane.tabs.filter((tab) => state.selectedIds.has(tab.id)).map((tab) => tab.id);
}

/** Cmd on macOS, Ctrl elsewhere. */
export function isTabToggleModifier(event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
}): boolean {
  if (event.altKey) return false;
  return typeof navigator !== "undefined" && isMacPlatform(navigator.platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

function focusPaneForSelection(paneId: string): void {
  const store = useLayoutStore.getState();
  if (selectFocusedPane(store.layout)?.id !== paneId) store.focusPane(paneId);
}

/** Shift-click: the range from the anchor (the pane's active tab at first) to this tab. */
function selectPaneTabRange(tabId: string): void {
  const location = findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === tabId);
  if (!location) return;
  const { pane } = location;
  focusPaneForSelection(pane.id);
  const current = usePaneTabSelectionStore.getState();
  const samePane = current.paneId === pane.id;
  const anchorId = (samePane ? current.anchorId : null) ?? pane.activeTabId;
  if (anchorId === null) return;
  const baseIds = samePane ? current.baseIds : EMPTY_IDS;
  const range = selectTabRange(pane.tabs, (tab) => tab.id, anchorId, tabId);
  if (range.length === 0) return;
  const selectedIds = new Set<string>(baseIds);
  for (const tab of range) selectedIds.add(tab.id);
  if (selectedIds.size < 2) {
    clearPaneTabSelection();
    return;
  }
  usePaneTabSelectionStore.setState({ paneId: pane.id, anchorId, baseIds, selectedIds });
}

/** Cmd/Ctrl-click: toggle one tab, starting from the pane's active tab. */
function togglePaneTabSelection(tabId: string): void {
  const location = findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === tabId);
  if (!location) return;
  const { pane } = location;
  focusPaneForSelection(pane.id);
  const current = usePaneTabSelectionStore.getState();
  const samePane = current.paneId === pane.id;
  const next = new Set<string>(
    samePane ? current.selectedIds : pane.activeTabId !== null ? [pane.activeTabId] : [],
  );
  let anchorId: string | null = samePane ? current.anchorId : pane.activeTabId;
  if (next.has(tabId)) {
    next.delete(tabId);
    if (anchorId === tabId) {
      anchorId =
        pane.activeTabId !== null && next.has(pane.activeTabId)
          ? pane.activeTabId
          : (pane.tabs.find((tab) => next.has(tab.id))?.id ?? null);
    }
  } else {
    next.add(tabId);
    anchorId = tabId;
  }
  if (next.size < 2) {
    clearPaneTabSelection();
    return;
  }
  usePaneTabSelectionStore.setState({
    paneId: pane.id,
    anchorId,
    baseIds: next,
    selectedIds: next,
  });
}

/**
 * A click on a tab. Returns true when it was a selection gesture, or it ended a selection on the
 * active tab, so the caller must not also show the tab.
 */
export function handlePaneTabClick(
  event: {
    readonly shiftKey: boolean;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    preventDefault: () => void;
  },
  tabId: string,
  options: { readonly active?: boolean } = {},
): boolean {
  if (event.shiftKey) {
    event.preventDefault();
    selectPaneTabRange(tabId);
    return true;
  }
  if (isTabToggleModifier(event)) {
    event.preventDefault();
    togglePaneTabSelection(tabId);
    return true;
  }
  if (usePaneTabSelectionStore.getState().paneId !== null) {
    clearPaneTabSelection();
    return options.active === true;
  }
  return false;
}

// The selection ends when its pane loses focus, its active tab changes, one of its tabs leaves
// the pane, the focused workspace changes, or the overview opens.
useLayoutStore.subscribe((state, previous) => {
  const selection = usePaneTabSelectionStore.getState();
  if (selection.paneId === null) return;
  if (state.overviewOpen && !previous.overviewOpen) {
    clearPaneTabSelection();
    return;
  }
  if (state.layout === previous.layout) return;
  if (state.layout.focusedWorkspaceId !== previous.layout.focusedWorkspaceId) {
    clearPaneTabSelection();
    return;
  }
  const focusedPane = selectFocusedPane(state.layout);
  if (!focusedPane || focusedPane.id !== selection.paneId) {
    clearPaneTabSelection();
    return;
  }
  const previousPane = findLayoutPane(previous.layout, selection.paneId)?.pane ?? null;
  if (previousPane && previousPane.activeTabId !== focusedPane.activeTabId) {
    clearPaneTabSelection();
    return;
  }
  const currentTabIds = new Set(focusedPane.tabs.map((tab) => tab.id));
  for (const id of selection.selectedIds) {
    if (!currentTabIds.has(id)) {
      clearPaneTabSelection();
      return;
    }
  }
});
