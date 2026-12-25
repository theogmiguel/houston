import { scopedThreadKey } from "@houston-app/client-runtime/environment";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";

import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";

/**
 * The workflow run each thread has open in place of its conversation, by scoped thread key. A run
 * is a child of the thread whose agent started it, so it opens inside that thread. The thread in
 * the address also carries its open run as the `workflowRun` search key, so a reload, a shared
 * link or the back button reaches the same run; this map serves every other pane on screen.
 */
let opened: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

// A person has a handful of threads on a run at once; past this the oldest entry is dropped, so
// threads that were closed or deleted cannot accumulate for the life of the window.
const MAX_OPENED_RUNS = 16;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openWorkflowRun(threadKey: string, runId: string | null): void {
  if ((opened.get(threadKey) ?? null) === runId) return;
  const next = new Map(opened);
  next.delete(threadKey);
  if (runId !== null) {
    next.set(threadKey, runId);
    while (next.size > MAX_OPENED_RUNS) next.delete(next.keys().next().value!);
  }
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

/** The run a thread's address names, or null. */
export function workflowRunOfSearch(search: Record<string, unknown>): string | null {
  const run = search.workflowRun;
  return typeof run === "string" && run.length > 0 ? run : null;
}

/**
 * Keeps the open run of the thread in the address and the run the pane shows as one: a link or
 * the back button that changes the address opens or closes the run, and opening or closing it
 * from the pane writes the address. Mounted once, where the thread route is.
 */
export function useWorkflowRunRouteSync(): void {
  const target = useThreadRouteTarget();
  const ref = target?.kind === "server" ? target.threadRef : null;
  const key = ref === null ? null : scopedThreadKey(ref);
  const fromAddress = useLocation({ select: (location) => workflowRunOfSearch(location.search) });
  const shown = useOpenWorkflowRun(key);
  const navigate = useNavigate();
  const lastShown = useRef(shown);
  // Only the address changing runs this; what the pane shows is read, not reacted to.
  const followAddress = useEffectEvent((threadKey: string, run: string | null) => {
    if (run !== null) openWorkflowRun(threadKey, run);
    else if (lastShown.current !== null && shown === lastShown.current) {
      openWorkflowRun(threadKey, null);
    }
  });
  // Only the pane changing runs this; what the address already says is read, not reacted to.
  const writeAddress = useEffectEvent((run: string | null, thread: typeof ref) => {
    const changed = lastShown.current !== run;
    lastShown.current = run;
    if (!changed || thread === null || run === fromAddress) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(thread),
      // The thread route declares only `workflowRun`; the parent layout's keys travel along untouched.
      search: (previous): { workflowRun?: string } => {
        const { workflowRun: _replaced, ...rest } = previous;
        return (run === null ? rest : { ...rest, workflowRun: run }) as {
          workflowRun?: string;
        };
      },
      replace: true,
    });
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- the address is an external store: a link or the back button changes it outside React
  useEffect(() => {
    if (key !== null) followAddress(key, fromAddress);
  }, [key, fromAddress]);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- the address is an external store the pane's own open and close must write
  useEffect(() => {
    writeAddress(shown, ref);
  }, [shown, ref]);
}
