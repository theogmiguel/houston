import { threadWorkflowItems } from "@houston-app/client-runtime/workflow-thread";
import type { EnvironmentId } from "@houston-app/contracts";

import type { TimelineEntry } from "../session-logic";
import { useWorkflowApprovals, useWorkflowRuns } from "../state/workflows";
import { useNowMinuteMs } from "./useNowMinute";

/**
 * The workflow requests and runs of one thread as timeline entries. They come from the workflow
 * streams, not from the thread's turn items, so the thread's own projection is left as it is.
 */
export function useThreadWorkflowEntries(
  environmentId: EnvironmentId | null,
  threadId: string | null,
): ReadonlyArray<TimelineEntry> {
  const approvals = useWorkflowApprovals(threadId === null ? null : environmentId);
  const { snapshot } = useWorkflowRuns(threadId === null ? null : environmentId);
  // A request that expires while the thread is open leaves within the minute.
  const nowMs = useNowMinuteMs();
  return threadId === null
    ? EMPTY
    : threadWorkflowItems({ threadId, approvals, runs: snapshot.runs, nowMs }).map(
        (item): TimelineEntry => ({
          id: item.id,
          kind: "workflow",
          createdAt: item.createdAt,
          item,
        }),
      );
}

const EMPTY: ReadonlyArray<TimelineEntry> = [];

/** The thread's entries with the workflow ones placed by the time they happened. */
export function mergeWorkflowEntries(
  entries: ReadonlyArray<TimelineEntry>,
  workflow: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  if (workflow.length === 0) return entries;
  const merged = [...entries];
  for (const entry of workflow) {
    const at = merged.findIndex((candidate) => candidate.createdAt > entry.createdAt);
    merged.splice(at === -1 ? merged.length : at, 0, entry);
  }
  return merged;
}
