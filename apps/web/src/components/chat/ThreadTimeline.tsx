import type { ScopedThreadRef } from "@houston-app/contracts";
import { type ComponentProps, use, useLayoutEffect } from "react";
import {
  mergeWorkflowEntries,
  useThreadWorkflowEntries,
} from "../../hooks/useThreadWorkflowEntries";
import { ChatShownContext, useValueWhileShown } from "../../hooks/useWhileShown";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useChildThreadInputs, useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { MessagesTimeline } from "./MessagesTimeline";

/**
 * The timeline with the live turn items, so a reasoning delta re-renders it and not ChatView,
 * whose atoms are quiet; assistant text reaches only its own row (useAssistantMessageText).
 * While the chat is not shown the timeline is left as it was last drawn.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  ...timelineProps
}: Omit<
  ComponentProps<typeof MessagesTimeline>,
  "timelineEntries" | "syncing" | "subagentRequests"
> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const shown = use(ChatShownContext);
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const serverEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...entriesInput,
    visibleTurnItems,
  });
  const workflowEntries = useThreadWorkflowEntries(
    threadDetailRef?.environmentId ?? null,
    threadDetailRef?.threadId ?? null,
  );
  const childInputs = useChildThreadInputs(threadDetailRef);
  const subagentRequests =
    childInputs.length === 0
      ? undefined
      : new Map(
          childInputs.map(
            (child) => [child.id, child.hasPendingApprovals ? "approval" : "user_input"] as const,
          ),
        );
  const baseEntries = draftEntries ?? serverEntries;
  const entries = mergeWorkflowEntries(baseEntries, workflowEntries);
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: peekRememberedThreadTimeline<typeof entries>(activeThreadKey),
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    // A hidden chat's entries mix held rows with live ones.
    if (
      !shown ||
      detailLoading ||
      entries.length === 0 ||
      timelineHasEphemeralPreviewUrls(entries)
    ) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries, shown]);
  // The same element again keeps React out of the timeline, so held rows never meet newer props.
  return useValueWhileShown(
    <MessagesTimeline
      {...timelineProps}
      syncing={syncing}
      subagentRequests={subagentRequests}
      timelineEntries={displayedEntries}
    />,
  );
}
