import { InlineEditInput, useInlineEdit } from "../components/ui/inline-edit-field";
import { reportFailure } from "../components/sidebar/reportFailure";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { threadEnvironment } from "../state/threads";
import { useT } from "../i18n/useT";
import type { LayoutTab } from "./layoutModel";
import { renamableTabThread, stopLayoutTabRename } from "./layoutTabRename";

/**
 * The in-place title editor of a thread's tab. It saves through the command the sidebar's rename
 * uses, so every place that shows the thread's title follows. A blank title is never saved.
 */
export function LayoutTabRenameInput({ tab, title }: { tab: LayoutTab; title: string }) {
  const t = useT();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const edit = useInlineEdit({
    initialValue: title,
    onCommit: (next) => {
      stopLayoutTabRename();
      const ref = renamableTabThread(tab);
      if (ref === null || next === title) return null;
      void (async () => {
        const result = await updateThreadMetadata({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, title: next },
        });
        reportFailure(t("Failed to rename thread"), result);
      })();
      return null;
    },
    onCancel: stopLayoutTabRename,
  });
  return (
    // The tab drags and opens its menu from pointer events; the field must keep them for itself.
    <span
      className="flex min-w-0 flex-1"
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <InlineEditInput edit={edit} label={t("Thread title")} scale="tab" />
    </span>
  );
}
