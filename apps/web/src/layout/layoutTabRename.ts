import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@houston-app/contracts";
import { create } from "zustand";

import { readEnvironmentScope } from "../state/session";
import type { LayoutTab } from "./layoutModel";

/** The tab whose title is being edited in place, if any. One tab edits at a time. */
export const useLayoutTabRenameStore = create<{ tabId: string | null }>(() => ({ tabId: null }));

export function startLayoutTabRename(tabId: string): void {
  useLayoutTabRenameStore.setState({ tabId });
}

export function stopLayoutTabRename(): void {
  if (useLayoutTabRenameStore.getState().tabId !== null) {
    useLayoutTabRenameStore.setState({ tabId: null });
  }
}

/**
 * The thread a tab can rename: a chat on a server thread whose environment lets the user operate
 * it. A draft, a page and a surface have no title of their own to edit.
 */
export function renamableTabThread(tab: LayoutTab): ScopedThreadRef | null {
  if (tab.content.kind !== "chat" || tab.content.target.kind !== "server") return null;
  const ref = tab.content.target.threadRef;
  return readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope) ? ref : null;
}
