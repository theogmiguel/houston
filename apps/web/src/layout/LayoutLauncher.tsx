import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import type { ScopedThreadRef } from "@houston-app/contracts";
import { useEffect, useState } from "react";

import { DraftHeroProjects } from "../components/chat/DraftHeroProjects";
import { useLauncherProjects } from "../components/chat/useLauncherProjects";
import {
  LayoutLauncherComposerSpace,
  LayoutLauncherFrame,
  LayoutLauncherList,
} from "../components/ui/layout-launcher";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { useStableCallback } from "../hooks/useStableCallback";
import { useQuietThreadShell } from "../state/entities";
import type { ThreadRouteTarget } from "../threadRoutes";
import type { ThreadOpenIntent } from "../threads/threadOpenContext";
import { LauncherOpeners } from "./LauncherOpeners";
import {
  emptyWorkspaceDraftId,
  launcherDraftId,
  LauncherHostContext,
  pruneLauncherDrafts,
} from "./launcherDraft";
import { LayoutChatGate } from "./LayoutChatGate";
import { LayoutChatTab } from "./LayoutChatTab";
import { createLayoutLauncherContent, type LayoutTab } from "./layoutModel";
import { useLayoutPane } from "./layoutPaneContext";
import { chatTargetThreadRef } from "./layoutThreadRef";
import { useLayoutStore } from "./layoutStore";

type OpenThread = (
  ref: ScopedThreadRef,
  intent: ThreadOpenIntent | undefined,
  from: ScopedThreadRef | null,
) => void;

/**
 * A chat tab or a launcher tab. Both draw the same tree, so a launcher that sends its draft
 * turns into the chat without remounting it.
 */
export function LayoutDraftSlot({
  tab,
  split,
  onOpenThread,
}: {
  readonly tab: LayoutTab;
  readonly split: boolean;
  readonly onOpenThread: OpenThread;
}) {
  const content = tab.content;
  const launcher = content.kind === "launcher" ? content : null;
  const draftId = launcher === null ? null : launcherDraftId(launcher.id);
  const contextRef = contextThreadRef(launcher?.context ?? null);
  const ready = useLauncherDraft(draftId, contextRef);
  const target: ThreadRouteTarget | null =
    content.kind === "chat"
      ? content.target
      : draftId !== null && ready
        ? { kind: "draft", draftId }
        : null;
  if (target === null) {
    return <LauncherPending threadRef={contextRef} tabId={tab.id} />;
  }
  const host =
    launcher === null || draftId === null
      ? null
      : {
          tabId: tab.id,
          context: launcher.context,
          start: () =>
            useLayoutStore
              .getState()
              .replaceTabContent(tab.id, { kind: "chat", target: { kind: "draft", draftId } }),
        };
  return (
    <LauncherHostContext value={host}>
      <LayoutChatGate target={target}>
        <LayoutChatTab tab={tab} target={target} split={split} onOpenThread={onOpenThread} />
      </LayoutChatGate>
    </LauncherHostContext>
  );
}

/** The launcher of a workspace with no tab: the same screen, whose sent draft opens a tab. */
export function LayoutLauncher() {
  const { split } = useLayoutPane();
  const workspaceId = useLayoutStore((state) => state.layout.focusedWorkspaceId);
  // Only the workspace in front owns a draft; the others show what can be opened.
  const draftId = split ? null : emptyWorkspaceDraftId(workspaceId);
  const ready = useLauncherDraft(draftId, null);
  const [tab] = useState<LayoutTab>(() => ({
    id: "",
    content: createLayoutLauncherContent(null),
  }));
  if (draftId === null || !ready) return <LauncherPending threadRef={null} tabId={null} />;
  const target = { kind: "draft", draftId } as const;
  return (
    <LauncherHostContext
      value={{
        tabId: null,
        context: null,
        start: () => useLayoutStore.getState().openTab({ kind: "chat", target }),
      }}
    >
      <LayoutChatTab tab={tab} target={target} split={false} onOpenThread={() => {}} />
    </LauncherHostContext>
  );
}

function contextThreadRef(context: ThreadRouteTarget | null) {
  return context === null ? null : chatTargetThreadRef(context);
}

/** Makes the launcher's own draft, in the context thread's project or the first one. */
function useLauncherDraft(draftId: DraftId | null, contextRef: ScopedThreadRef | null): boolean {
  const session = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const promoted = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const contextShell = useQuietThreadShell(contextRef);
  const contextDraft = useComposerDraftStore((store) =>
    contextRef === null ? null : store.getDraftThreadByRef(contextRef),
  );
  const context = contextShell ?? contextDraft;
  const { entries } = useLauncherProjects(
    context === null ? null : scopeProjectRef(context.environmentId, context.projectId),
    { ordered: draftId !== null },
  );
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();
  const openThread = useNewThreadHandler();
  const first = entries[0]?.targetProject;
  const environmentId = first?.environmentId ?? null;
  const projectId = first?.id ?? null;
  const scratch = scratchEnvironmentId(contextRef?.environmentId ?? null);
  const missing = draftId !== null && session === null && promoted === null;
  const create = useStableCallback(async (id: DraftId, isCancelled: () => boolean) => {
    const project =
      environmentId !== null && projectId !== null
        ? { environmentId, id: projectId }
        : scratch === null
          ? null
          : await openScratchProject(scratch);
    if (isCancelled() || !project) return;
    pruneLauncherDrafts(useLayoutStore.getState().layout);
    await openThread(scopeProjectRef(project.environmentId, project.id), {
      navigate: false,
      detachedDraftId: id,
    });
  });

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- creates the launcher's draft in the composer store once a project can hold it
  useEffect(() => {
    if (!missing || draftId === null || (projectId === null && scratch === null)) return;
    let cancelled = false;
    void create(draftId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [create, draftId, missing, projectId, scratch]);

  return session !== null || promoted !== null;
}

/** Before the draft exists, or when nothing can hold one. */
function LauncherPending({
  threadRef,
  tabId,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly tabId: string | null;
}) {
  return (
    <LayoutLauncherFrame data-new-tab-launcher="">
      <LayoutLauncherList aria-label="New tab">
        <DraftHeroProjects draftId={null} activeProjectRef={null} />
        <LayoutLauncherComposerSpace />
        <LauncherOpeners threadRef={threadRef} tabId={tabId} />
      </LayoutLauncherList>
    </LayoutLauncherFrame>
  );
}
