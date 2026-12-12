// Which workspace each chat thread belongs to, as the server last reported it. An entry can name
// a thread this window has not loaded yet, and a thread can have no entry until the server assigns
// one; neither is drawn under a guessed workspace.
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@houston-app/client-runtime/environment";
import type { HoustonLayoutThreadMembership } from "@houston-app/contracts/houston/layoutWorkspaces";
import { create } from "zustand";

export interface ThreadMembershipEntry {
  readonly workspaceId: string;
  /** Set for a subagent child, which follows its parent and has no workspace choice of its own. */
  readonly parentThreadId: string | null;
  /** The thread's place among its workspace's rail rows, from 0; null until the server places it. */
  readonly railPosition: number | null;
}

export interface ThreadMembershipState {
  /** False until the first snapshot: no thread can be placed before it. */
  readonly loaded: boolean;
  readonly byThread: ReadonlyMap<string, ThreadMembershipEntry>;
  /** The workspaces at least one thread belongs to; they stay in the layout with no tab open. */
  readonly occupied: ReadonlySet<string>;
}

export const membershipKeyOf = (environmentId: string, threadId: string): string =>
  scopedThreadKey(scopeThreadRef(environmentId as never, threadId as never));

/** The thread a membership key names. */
export function threadRefOfMembershipKey(key: string): {
  readonly environmentId: string;
  readonly threadId: string;
} {
  const ref = parseScopedThreadKey(key);
  if (ref === null) throw new Error(`Not a thread membership key: ${JSON.stringify(key)}.`);
  return { environmentId: ref.environmentId, threadId: ref.threadId };
}

export const useThreadMembershipStore = create<ThreadMembershipState>(() => ({
  loaded: false,
  byThread: new Map(),
  occupied: new Set(),
}));

const sameEntries = (
  left: ReadonlyMap<string, ThreadMembershipEntry>,
  right: ReadonlyMap<string, ThreadMembershipEntry>,
): boolean => {
  if (left.size !== right.size) return false;
  for (const [key, entry] of right) {
    const other = left.get(key);
    if (
      other === undefined ||
      other.workspaceId !== entry.workspaceId ||
      other.parentThreadId !== entry.parentThreadId ||
      other.railPosition !== entry.railPosition
    ) {
      return false;
    }
  }
  return true;
};

/** Replaces what the store holds; an unchanged set keeps the same map so selectors stay quiet. */
export function setThreadMemberships(
  memberships: ReadonlyArray<HoustonLayoutThreadMembership>,
  loaded: boolean,
): void {
  const byThread = new Map<string, ThreadMembershipEntry>(
    memberships.map((row) => [
      membershipKeyOf(row.environmentId, row.threadId),
      {
        workspaceId: row.workspaceId,
        parentThreadId: row.parentThreadId,
        railPosition: row.railPosition,
      },
    ]),
  );
  const state = useThreadMembershipStore.getState();
  if (state.loaded === loaded && sameEntries(state.byThread, byThread)) return;
  const unchanged = sameEntries(state.byThread, byThread);
  useThreadMembershipStore.setState({
    loaded,
    byThread: unchanged ? state.byThread : byThread,
    occupied: unchanged
      ? state.occupied
      : new Set([...byThread.values()].map((entry) => entry.workspaceId)),
  });
}

export interface OptimisticMembership {
  readonly key: string;
  readonly entry: ThreadMembershipEntry;
}

const sameEntry = (left: ThreadMembershipEntry, right: ThreadMembershipEntry): boolean =>
  left.workspaceId === right.workspaceId &&
  left.parentThreadId === right.parentThreadId &&
  left.railPosition === right.railPosition;

const occupiedBy = (byThread: ReadonlyMap<string, ThreadMembershipEntry>): Set<string> =>
  new Set([...byThread.values()].map((entry) => entry.workspaceId));

/**
 * Shows a change before the server confirms it. Returns the way back: it restores each entry
 * this call wrote that still holds what it wrote, so a newer change from the server stays.
 */
export function applyOptimisticMemberships(
  patches: ReadonlyArray<OptimisticMembership>,
): () => void {
  const before = useThreadMembershipStore.getState().byThread;
  const byThread = new Map(before);
  for (const { key, entry } of patches) byThread.set(key, entry);
  useThreadMembershipStore.setState({ byThread, occupied: occupiedBy(byThread) });
  return () => {
    const current = useThreadMembershipStore.getState().byThread;
    const restored = new Map(current);
    let changed = false;
    for (const { key, entry } of patches) {
      const now = current.get(key);
      if (now === undefined || !sameEntry(now, entry)) continue;
      const previous = before.get(key);
      if (previous === undefined) restored.delete(key);
      else restored.set(key, previous);
      changed = true;
    }
    if (changed) {
      useThreadMembershipStore.setState({ byThread: restored, occupied: occupiedBy(restored) });
    }
  };
}

/** The workspace a thread belongs to, or null before the server has assigned one. */
export function workspaceOfThreadRef(
  environmentId: string,
  threadId: string,
  state: ThreadMembershipState = useThreadMembershipStore.getState(),
): string | null {
  return state.byThread.get(membershipKeyOf(environmentId, threadId))?.workspaceId ?? null;
}
