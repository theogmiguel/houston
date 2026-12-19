import { scopedThreadKey } from "@houston-app/client-runtime/environment";
import type { ScopedThreadRef } from "@houston-app/contracts";
import { create } from "zustand";

import type { LayoutState } from "../layout/layoutModel";
import { selectFocusedTab } from "../layout/layoutModel";
import { useLayoutStore } from "../layout/layoutStore";

/** Rows the switcher lists. */
export const SWITCHER_MAX_ENTRIES = 8;

/**
 * Focus history kept beyond the rows shown: archived and deleted threads are dropped at read
 * time, so the history needs spare entries to still fill the list after a few of them go.
 */
const MAX_FOCUS_HISTORY = 64;

/** Threads in the order they last took focus in any pane, newest first. Lives for the session. */
export const useThreadFocusHistoryStore = create<{
  readonly recent: ReadonlyArray<ScopedThreadRef>;
}>(() => ({ recent: [] }));

export function recordThreadFocus(ref: ScopedThreadRef): void {
  const key = scopedThreadKey(ref);
  useThreadFocusHistoryStore.setState((state) => {
    if (state.recent[0] !== undefined && scopedThreadKey(state.recent[0]) === key) return state;
    const rest = state.recent.filter((candidate) => scopedThreadKey(candidate) !== key);
    return { recent: [ref, ...rest].slice(0, MAX_FOCUS_HISTORY) };
  });
}

/**
 * The thread the focused tab belongs to: a chat's own thread, or the thread a surface tab
 * (terminal, files, browser) is attached to. A launcher, page or draft has none.
 */
export function focusedThreadRef(layout: LayoutState): ScopedThreadRef | null {
  const content = selectFocusedTab(layout)?.content;
  if (content?.kind === "surface") return content.threadRef;
  if (content?.kind === "chat" && content.target.kind === "server") return content.target.threadRef;
  return null;
}

/** Feeds the history from layout focus, wherever it moves: tabs, panes, columns, workspaces. */
export function installThreadFocusRecorder(): () => void {
  const record = (layout: LayoutState) => {
    const ref = focusedThreadRef(layout);
    if (ref !== null) recordThreadFocus(ref);
  };
  record(useLayoutStore.getState().layout);
  return useLayoutStore.subscribe((state, previous) => {
    if (state.layout !== previous.layout) record(state.layout);
  });
}

/** The history's threads that can still be opened, newest first, up to the switcher's rows. */
export function selectSwitcherThreads(
  recent: ReadonlyArray<ScopedThreadRef>,
  canOpen: (ref: ScopedThreadRef) => boolean,
): ScopedThreadRef[] {
  const entries: ScopedThreadRef[] = [];
  for (const ref of recent) {
    if (entries.length === SWITCHER_MAX_ENTRIES) break;
    if (canOpen(ref)) entries.push(ref);
  }
  return entries;
}

/**
 * Where a forward press starts: the previously focused thread, one below the current thread.
 * With no current thread in the list (focus is on a page), the newest entry is the previous one.
 */
export function initialSwitcherIndex(
  entries: ReadonlyArray<ScopedThreadRef>,
  current: ScopedThreadRef | null,
  direction: 1 | -1 = 1,
): number {
  const head = entries[0];
  const currentIsHead =
    current !== null && head !== undefined && scopedThreadKey(head) === scopedThreadKey(current);
  const last = Math.max(entries.length - 1, 0);
  // Backwards starts at the oldest thread; the current one sits at the head, so only a
  // one-entry list can land on it.
  if (direction === -1) return last;
  return Math.min(currentIsHead ? 1 : 0, last);
}

/** One step down (`1`) or up (`-1`) the list, wrapping at both ends. */
export function stepSwitcherIndex(index: number, length: number, direction: 1 | -1): number {
  if (length === 0) return 0;
  return (index + direction + length) % length;
}
