import { useSyncExternalStore } from "react";

/**
 * The workflow run each thread has open in place of its conversation, by scoped thread key. A run
 * is a child of the thread whose agent started it, so it opens inside that thread.
 */
let opened: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openWorkflowRun(threadKey: string, runId: string | null): void {
  if ((opened.get(threadKey) ?? null) === runId) return;
  const next = new Map(opened);
  if (runId === null) next.delete(threadKey);
  else next.set(threadKey, runId);
  opened = next;
  for (const listener of listeners) listener();
}

export function useOpenWorkflowRun(threadKey: string | null): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (threadKey === null ? null : (opened.get(threadKey) ?? null)),
    () => null,
  );
}
