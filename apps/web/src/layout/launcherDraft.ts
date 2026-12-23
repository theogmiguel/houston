import { createContext } from "react";

import { composerDraftHasUserContent, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { DETACHED_DRAFT_KEY_PREFIX } from "../hooks/useHandleNewThread";
import type { ThreadRouteTarget } from "../threadRoutes";
import { layoutDraftIds, type LayoutState } from "./layoutModel";

/** What the chat of a launcher tab needs to know about the launcher around it. */
export interface LauncherHost {
  /** The launcher's tab, or null for an empty workspace. */
  readonly tabId: string | null;
  /** The thread the launcher was opened from. */
  readonly context: ThreadRouteTarget | null;
  /** The draft was sent: the tab becomes its chat. */
  readonly start: () => void;
}

export const LauncherHostContext = createContext<LauncherHost | null>(null);

/** A launcher tab's draft shares its stored content id, so it comes back after a reload. */
export function launcherDraftId(contentId: string): DraftId {
  return DraftId.make(contentId);
}

/** An empty workspace has no tab, so its draft is named by the workspace; a sent one is skipped. */
export function emptyWorkspaceDraftId(workspaceId: string): DraftId {
  const { getPromotedDraftRedirect } = useComposerDraftStore.getState();
  const base = `launcher-ws-${workspaceId}`;
  let draftId = DraftId.make(base);
  for (let n = 2; getPromotedDraftRedirect(draftId) !== null; n += 1) {
    draftId = DraftId.make(`${base}-${n}`);
  }
  return draftId;
}

/** Forget the untouched drafts of launchers that are gone; one with text stays in the sidebar. */
export function pruneLauncherDrafts(layout: LayoutState): void {
  const store = useComposerDraftStore.getState();
  const kept = layoutDraftIds(layout);
  for (const workspace of layout.workspaces) {
    kept.add(`launcher-ws-${workspace.id}`);
    for (const column of workspace.columns) {
      for (const pane of column.panes) {
        for (const tab of pane.tabs) {
          if (tab.content.kind === "launcher") kept.add(tab.content.id);
        }
      }
    }
  }
  for (const [key, draftId] of Object.entries(
    store.logicalProjectDraftThreadKeyByLogicalProjectKey,
  )) {
    if (!key.startsWith(DETACHED_DRAFT_KEY_PREFIX) || kept.has(draftId)) continue;
    const id = DraftId.make(draftId);
    if (composerDraftHasUserContent(store.getComposerDraft(id))) continue;
    if (store.getDraftSession(id)?.promotedTo != null) continue;
    store.clearDraftThread(id);
  }
}
