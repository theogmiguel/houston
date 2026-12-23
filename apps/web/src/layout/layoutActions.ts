/**
 * Layout actions shared by the keyboard, the tab menu and the notch buttons.
 */
import { launcherDraftId } from "./launcherDraft";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { useClosedViewStore } from "../closedViewStore";
import { composerDraftHasUserContent, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { requestReopenClosedView } from "../components/ReopenClosedViewShortcut";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { confirmTerminalClose } from "../lib/terminalCloseConfirm";
import { readSurfaceTerminalLabels } from "./surfaceTerminalLabels";
import { getLayoutBehavior } from "./layoutBehavior";
import {
  createLayoutLauncherContent,
  findLayoutPane,
  findLayoutTab,
  findLayoutTabByContent,
  selectFocusedChatTab,
  selectFocusedTab,
  type LayoutLauncherContent,
  type LayoutOpenPlacement,
  type LayoutTabContent,
} from "./layoutModel";
import { readThreadLineage } from "../state/entities";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useLayoutStore } from "./layoutStore";
import {
  clearPaneTabSelection,
  isLayoutTabSelected,
  readSelectedLayoutTabIds,
} from "./paneTabSelection";
import type { ScopedProjectRef, ScopedThreadRef } from "@houston-app/contracts";

/**
 * Closes a surface tab's resources (a terminal's shells, an agent's browser) and then its tab.
 * The surface stores register it; with none registered the tab only closes.
 */
export type LayoutSurfaceCloser = (
  threadRef: ScopedThreadRef,
  surfaceId: string,
  options: { bulk?: boolean },
) => Promise<void> | void;

let surfaceCloser: LayoutSurfaceCloser | null = null;

export function registerLayoutSurfaceCloser(closer: LayoutSurfaceCloser): () => void {
  surfaceCloser = closer;
  return () => {
    if (surfaceCloser === closer) surfaceCloser = null;
  };
}

/**
 * Remove a parked or discarded thread everywhere, without settling it again. `chatOnly` leaves its
 * surface tabs, which end through their own close because they may run something.
 */
export function closeLayoutThread(
  threadRef: ScopedThreadRef,
  options: { readonly chatOnly?: boolean } = {},
): void {
  const matches = (target: ThreadRouteTarget): boolean => {
    const draft =
      target.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
    const ref =
      target.kind === "server"
        ? target.threadRef
        : draft
          ? (draft.promotedTo ?? scopeThreadRef(draft.environmentId, draft.threadId))
          : null;
    return ref?.environmentId === threadRef.environmentId && ref.threadId === threadRef.threadId;
  };
  const store = useLayoutStore.getState();
  store.closeTabsWhere((tab) =>
    tab.content.kind === "chat"
      ? matches(tab.content.target)
      : options.chatOnly !== true &&
        tab.content.kind === "surface" &&
        matches({ kind: "server", threadRef: tab.content.threadRef }),
  );
  // The final close leaves a launcher. It must not offer the discarded thread's surfaces.
  for (const workspace of useLayoutStore.getState().layout.workspaces) {
    for (const column of workspace.columns) {
      for (const pane of column.panes) {
        for (const tab of pane.tabs) {
          if (
            tab.content.kind === "launcher" &&
            tab.content.context &&
            matches(tab.content.context)
          ) {
            store.replaceTabContent(tab.id, createLayoutLauncherContent(null));
          }
        }
      }
    }
  }
}

/** Project removal also clears the project's unsent drafts. */
export function closeLayoutProject(
  projectRef: ScopedProjectRef,
  threadRefs: readonly ScopedThreadRef[] = [],
): void {
  for (const threadRef of threadRefs) closeLayoutThread(threadRef);
  const drafts = useComposerDraftStore.getState();
  for (const [draftId, draft] of Object.entries(drafts.draftThreadsByThreadKey)) {
    if (
      draft.environmentId !== projectRef.environmentId ||
      draft.projectId !== projectRef.projectId
    )
      continue;
    closeLayoutThread(scopeThreadRef(draft.environmentId, draft.threadId));
    drafts.clearDraftThread(DraftId.make(draftId));
  }
}

/**
 * Open a launcher tab: in the focused pane (cmd+T, "+"), in a new column
 * after it (cmd+\), or in a new pane below it (cmd+shift+D). Focus moves to
 * it. Its surfaces open for the thread focus was on.
 */
export function openLayoutNewTab(placement: LayoutOpenPlacement = "active-pane"): void {
  useLayoutStore.getState().openTab(createLayoutNewTabContent(null), {
    placement,
    position: getLayoutBehavior().newTabPosition,
  });
}

/**
 * The launcher a new tab shows. It offers the surfaces of the thread the pane's active tab
 * shows, or of the focused tab when `paneId` is null.
 */
export function createLayoutNewTabContent(paneId: string | null): LayoutLauncherContent {
  const layout = useLayoutStore.getState().layout;
  const pane = paneId === null ? null : findLayoutPane(layout, paneId)?.pane;
  const from =
    paneId === null
      ? selectFocusedChatTab(layout)?.tab.content
      : pane?.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
  // A surface's launcher offers that surface's thread, as its "+" did.
  const context: ThreadRouteTarget | null =
    from?.kind === "chat"
      ? from.target
      : from?.kind === "launcher"
        ? from.context
        : from?.kind === "surface"
          ? { kind: "server", threadRef: from.threadRef }
          : null;
  return createLayoutLauncherContent(context);
}

/**
 * Split a tab's pane: a tab that shares its pane moves into the new pane; a
 * pane's only tab gets a launcher beside or below it.
 */
export function splitLayoutTab(tabId: string, side: "right" | "down"): void {
  const store = useLayoutStore.getState();
  const location = findLayoutTab(store.layout, (tab) => tab.id === tabId);
  if (!location) return;
  if (location.pane.tabs.length > 1) {
    store.moveTab(tabId, { kind: "split", paneId: location.pane.id, side });
    return;
  }
  store.focusTab(tabId);
  openLayoutNewTab(side === "right" ? "new-column" : "split-down");
}

/** The chat a closing tab leaves behind: a chat's own, or a launcher's draft that holds text. */
function closedChatTarget(content: LayoutTabContent): ThreadRouteTarget | null {
  if (content.kind === "chat") return content.target;
  if (content.kind !== "launcher") return null;
  const draftId = launcherDraftId(content.id);
  return composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(draftId))
    ? { kind: "draft", draftId }
    : null;
}

/**
 * Remember a chat tab for the reopen shortcut. Closing an unsent draft keeps its text, so say
 * where it went and offer it back.
 */
function rememberClosedChatTab(
  target: ThreadRouteTarget,
  location: { readonly pane: { readonly id: string }; readonly tabIndex: number },
): { threadRef: ScopedThreadRef | null } {
  const drafts = useComposerDraftStore.getState();
  // A draft's tab can name its draft directly, or only carry the draft's thread ref.
  const draftId =
    target.kind === "draft"
      ? target.draftId
      : target.kind === "server"
        ? drafts.getDraftIdByRef(target.threadRef)
        : null;
  const draft = draftId === null ? null : drafts.getDraftSession(draftId);
  const threadRef =
    target.kind === "server"
      ? target.threadRef
      : draft
        ? (draft.promotedTo ?? scopeThreadRef(draft.environmentId, draft.threadId))
        : null;
  if (threadRef)
    useClosedViewStore.getState().remember({
      kind: "chat",
      threadRef,
      paneId: location.pane.id,
      index: location.tabIndex,
      ...(draftId === null ? {} : { draftId }),
    });
  // Closing an unsent draft keeps its text, so say where it went and offer it back.
  if (
    draftId !== null &&
    draft?.promotedTo == null &&
    composerDraftHasUserContent(drafts.getComposerDraft(draftId))
  ) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: "Draft closed",
        description: "Its unsent text is kept until you reopen it.",
        actionProps: {
          children: "Reopen",
          onClick: () => void requestReopenClosedView(),
        },
      }),
    );
  }
  return { threadRef };
}

/**
 * A user's close of any tab (its close button, middle click, its menu,
 * cmd+W). A surface asks first where it runs something (a terminal, a
 * browser an agent drives) and ends its resources. Closing a chat leaves
 * its thread active.
 */
export function closeLayoutTabByUser(tabId: string, options: { bulk?: boolean } = {}): void {
  const store = useLayoutStore.getState();
  const location = findLayoutTab(store.layout, (candidate) => candidate.id === tabId);
  const tab = location?.tab;
  // A surface closes through its store, which closes its tab once it is done.
  if (tab?.content.kind === "surface") {
    if (surfaceCloser) void surfaceCloser(tab.content.threadRef, tab.content.surfaceId, options);
    else store.closeTab(tab.id);
    return;
  }
  const closed = tab === undefined ? null : closedChatTarget(tab.content);
  if (location && closed !== null) {
    const { threadRef } = rememberClosedChatTab(closed, location);
    const lineage =
      threadRef && !options.bulk && selectFocusedTab(store.layout)?.id === tabId
        ? readThreadLineage(threadRef)
        : null;
    if (threadRef && lineage?.relationshipToParent === "subagent" && lineage.parentThreadId) {
      const parent: LayoutTabContent = {
        kind: "chat",
        target: {
          kind: "server",
          threadRef: scopeThreadRef(threadRef.environmentId, lineage.parentThreadId),
        },
      };
      const parentTab = findLayoutTabByContent(store.layout, parent);
      if (parentTab) {
        store.focusTab(parentTab.tab.id);
        store.closeTab(tabId);
      } else {
        store.replaceTabContent(tabId, parent);
      }
      return;
    }
  }
  store.closeTabByUser(tabId);
}

/**
 * Close tabs of one pane together. Terminals among them ask once for the whole group, and
 * declining closes nothing (the result is false). The tabs close in one layout update, and the
 * active one is remembered last so the reopen shortcut brings it back first. A surface tab
 * closes through its store, one after another, and a chat does not hand its place to a parent.
 */
export async function closeLayoutTabsByUser(tabIds: readonly string[]): Promise<boolean> {
  if (tabIds.length === 0) return true;
  // With no terminal to confirm the close runs before this call returns.
  const [firstLabel, ...otherLabels] = terminalLabelsOf(tabIds);
  if (firstLabel !== undefined && !(await confirmTerminalClose([firstLabel, ...otherLabels]))) {
    return false;
  }
  // A confirmation takes time: close what is still there.
  const store = useLayoutStore.getState();
  const wanted = new Set(tabIds);
  const first = findLayoutTab(store.layout, (tab) => wanted.has(tab.id));
  if (!first) return true;
  clearPaneTabSelection();
  const closing = first.pane.tabs.filter((tab) => wanted.has(tab.id));
  const ordered = closing.toSorted(
    (left, right) =>
      Number(left.id === first.pane.activeTabId) - Number(right.id === first.pane.activeTabId),
  );
  const plain: string[] = [];
  for (const tab of ordered) {
    if (tab.content.kind === "surface") {
      if (surfaceCloser)
        await surfaceCloser(tab.content.threadRef, tab.content.surfaceId, { bulk: true });
      else plain.push(tab.id);
      continue;
    }
    const closed = closedChatTarget(tab.content);
    if (closed !== null) {
      rememberClosedChatTab(closed, {
        pane: first.pane,
        tabIndex: first.pane.tabs.indexOf(tab),
      });
    }
    plain.push(tab.id);
  }
  if (plain.length > 0) useLayoutStore.getState().closeTabsByUser(plain);
  return true;
}

/** A close of the tab that applies to the whole selection when the tab is part of one. */
export function closeLayoutTabOrSelectionByUser(tabId: string): void {
  const selected = isLayoutTabSelected(tabId) ? readSelectedLayoutTabIds() : [];
  if (selected.length >= 2) void closeLayoutTabsByUser(selected);
  else closeLayoutTabByUser(tabId);
}

/**
 * Close every other tab of the tab's pane, each as its own close button would, except the
 * terminals among them ask once together instead of once per tab. Declining closes nothing.
 */
export async function closeOtherLayoutTabsByUser(tabId: string): Promise<void> {
  const location = findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.id === tabId);
  if (!location) return;
  const siblingIds = location.pane.tabs.filter((tab) => tab.id !== tabId).map((tab) => tab.id);
  if (!(await closeLayoutTabsByUser(siblingIds))) return;
  useLayoutStore.getState().focusTab(tabId);
}

/** The labels of every terminal the surface tabs among `tabIds` end. */
function terminalLabelsOf(tabIds: readonly string[]): readonly string[] {
  const layout = useLayoutStore.getState().layout;
  return tabIds.flatMap((id) => {
    const content = findLayoutTab(layout, (tab) => tab.id === id)?.tab.content;
    return content?.kind === "surface"
      ? readSurfaceTerminalLabels(content.threadRef, content.surfaceId)
      : [];
  });
}

/** Fill the window with the focused pane, or bring the others back (alt+cmd+F). */
export function toggleFocusedLayoutFill(): void {
  const store = useLayoutStore.getState();
  const focused = selectFocusedTab(store.layout);
  if (focused) store.toggleMaximizedTab(focused.id);
}

/** What a launcher can open beside a chat. */
export type LayoutBesideKind =
  | "browser"
  | "terminal"
  | "files"
  | "diff"
  | "pull-request"
  | "pull-requests"
  | "device"
  | "side-chat";

interface OpenBesideAction {
  readonly available: ReadonlySet<LayoutBesideKind>;
  readonly open: (
    kind: LayoutBesideKind,
    paneId?: string | null,
    browserProfileId?: string,
  ) => void;
}
let openBesideAction: OpenBesideAction | null = null;

/**
 * The focused chat registers what it can open beside itself, so "Open
 * beside…" in the palette and its notch's "+" can open its surfaces and
 * terminal as tabs of its pane.
 */
export function registerLayoutOpenBesideAction(action: OpenBesideAction): () => void {
  openBesideAction = action;
  return () => {
    if (openBesideAction === action) openBesideAction = null;
  };
}

export function readLayoutOpenBesideKinds(): ReadonlySet<LayoutBesideKind> {
  return openBesideAction?.available ?? new Set();
}

/** Open a surface tab in the palette's originating pane, including companion panes. */
export function openLayoutBeside(kind: LayoutBesideKind): void {
  const layout = useLayoutStore.getState().layout;
  const focused = selectFocusedTab(layout);
  const origin = focused ? findLayoutTab(layout, (tab) => tab.id === focused.id) : null;
  openBesideAction?.open(kind, origin?.pane.id);
}

/** ctrl+Tab / ctrl+shift+Tab: the focused pane's tabs, surfaces included. */
export function focusAdjacentLayoutTab(delta: 1 | -1): void {
  useLayoutStore.getState().focusAdjacentTab(delta);
}
