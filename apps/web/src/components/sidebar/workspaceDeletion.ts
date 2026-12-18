// Deleting a workspace deletes only the active (non-closed, non-archived) threads that belong to
// it, through the same path that deletes one thread. Closed and archived threads are preserved and
// keep their membership so reopening one restores the workspace. Idle subagent children of active
// threads are read from the server's membership map even when omitted from the shell snapshot.
import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@houston-app/contracts";

import {
  threadRefOfMembershipKey,
  type ThreadMembershipState,
} from "../../layout/threadMembership";
import { resolveThreadRowState } from "../../threads/sidebarModel";

export interface WorkspaceDeletionTarget {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
}

export interface WorkspaceDeletionPlan {
  /** Children before the parents they follow, so a parent's deletion never meets a missing child. */
  readonly threads: ReadonlyArray<WorkspaceDeletionTarget>;
  readonly running: number;
}

const isActiveForWorkspaceDeletion = (thread: EnvironmentThreadShell): boolean =>
  thread.deletedAt === null && thread.archivedAt === null && thread.settledOverride !== "settled";

export function planWorkspaceDeletion(input: {
  readonly workspaceId: string;
  readonly memberships: ThreadMembershipState;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly nowIso: string;
}): WorkspaceDeletionPlan {
  const byKey = new Map<string, EnvironmentThreadShell>();
  for (const thread of input.threads) {
    byKey.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread);
  }

  const activeParents: EnvironmentThreadShell[] = [];
  const activeParentIds = new Set<string>();
  const membershipByThreadId = new Map<string, { readonly parentThreadId: string | null }>();
  for (const [key, entry] of input.memberships.byThread) {
    if (entry.workspaceId !== input.workspaceId) continue;
    const { threadId } = threadRefOfMembershipKey(key);
    membershipByThreadId.set(threadId, entry);
  }

  for (const thread of input.threads) {
    if (!isActiveForWorkspaceDeletion(thread)) continue;
    const entry = input.memberships.byThread.get(
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    if (entry?.workspaceId !== input.workspaceId) continue;
    if (entry.parentThreadId == null) {
      activeParents.push(thread);
      activeParentIds.add(thread.id);
    }
  }

  const belongsToActiveParent = (threadId: string, parentThreadId: string): boolean => {
    let current: string | null = parentThreadId;
    const seen = new Set<string>([threadId]);
    while (current !== null && !seen.has(current)) {
      if (activeParentIds.has(current)) return true;
      seen.add(current);
      current = membershipByThreadId.get(current)?.parentThreadId ?? null;
    }
    return false;
  };

  const activeChildren: WorkspaceDeletionTarget[] = [];
  const loadedActive: EnvironmentThreadShell[] = [...activeParents];
  for (const [key, entry] of input.memberships.byThread) {
    if (entry.workspaceId !== input.workspaceId || entry.parentThreadId == null) continue;
    const { environmentId, threadId } = threadRefOfMembershipKey(key);
    if (!belongsToActiveParent(threadId, entry.parentThreadId)) continue;
    const shell = byKey.get(key);
    if (shell !== undefined) {
      if (!isActiveForWorkspaceDeletion(shell)) continue;
      activeChildren.push(shell);
      loadedActive.push(shell);
    } else {
      activeChildren.push({
        environmentId: environmentId as EnvironmentId,
        id: threadId as ThreadId,
        title: threadId,
      });
    }
  }

  return {
    threads: [...activeChildren, ...activeParents],
    running: loadedActive.filter(
      (thread) => resolveThreadRowState(thread, input.nowIso) === "running",
    ).length,
  };
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The confirmation text: the workspace, how many threads go and how many are running. */
export function workspaceDeletionMessage(name: string, plan: WorkspaceDeletionPlan): string {
  const running =
    plan.running === 0
      ? ""
      : ` ${plural(plan.running, "thread")} ${plan.running === 1 ? "is" : "are"} running and will be stopped.`;
  return `Delete the workspace “${name}” and its ${plural(plan.threads.length, "thread")}?${running} This permanently clears their conversation history.`;
}

export interface WorkspaceDeletionFailure {
  readonly threadTitle: string;
  readonly message: string;
}

/**
 * Deletes the planned threads in order. Stops at the first failure, which names the thread and the
 * workspace, so the workspace stays with the threads that remain.
 */
export async function deleteWorkspaceThreads(input: {
  readonly workspaceName: string;
  readonly plan: WorkspaceDeletionPlan;
  /** Resolves to an error message, or null when the thread is gone. */
  readonly deleteThread: (
    thread: WorkspaceDeletionTarget,
    deletedThreadKeys: ReadonlySet<string>,
  ) => Promise<string | null>;
}): Promise<string | null> {
  const deleted = new Set<string>();
  for (const thread of input.plan.threads) {
    const failure = await input.deleteThread(thread, deleted);
    if (failure !== null) {
      return `Could not delete thread “${thread.title}” (${thread.id}) of workspace “${input.workspaceName}”: ${failure}. The workspace was kept with ${input.plan.threads.length - deleted.size} thread(s) left.`;
    }
    deleted.add(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
  }
  return null;
}
