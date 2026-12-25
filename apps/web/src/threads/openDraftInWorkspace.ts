import type { DraftId } from "../composerDraftStore";
import { runInNewLayoutTab, useLayoutStore } from "../layout/layoutStore";

/** Opens the draft `start` creates as a tab of `workspaceId`; `start` resolves to null when it opens none. */
export function openDraftInWorkspace(
  workspaceId: string,
  start: () => Promise<{ readonly draftId: DraftId } | null>,
): Promise<void> {
  return runInNewLayoutTab(
    async () => {
      const opened = await start();
      if (opened === null) return;
      const { layout, placeContent } = useLayoutStore.getState();
      const workspace = layout.workspaces.find((candidate) => candidate.id === workspaceId);
      if (workspace === undefined) return;
      // A reused empty draft may already have a tab in another workspace; moving it keeps one.
      placeContent(
        { kind: "chat", target: { kind: "draft", draftId: opened.draftId } },
        { kind: "column", workspaceId, index: workspace.columns.length },
      );
    },
    { workspaceId },
  );
}
