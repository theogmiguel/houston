import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import {
  createEmptyWorkspaceOnServer,
  moveThreadToWorkspaceOnServer,
  reorderWorkspaceThreadsOnServer,
  type ThreadRef,
} from "../../layout/threadWorkspaceCommands";
import type { HoustonLayoutThreadMoveResult } from "@houston-app/contracts/houston/layoutWorkspaces";
import { findLayoutTabByContent } from "../../layout/layoutModel";
import { useLayoutStore } from "../../layout/layoutStore";
import { moveLayoutChatToWorkspaceAction } from "../../layout/layoutWorkspaceActions";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** Where an arriving thread sits among its new workspace's rows, shown before the server agrees. */
export interface RailPlacement {
  /** The order to store first so every thread of the target holds a position; null when they do. */
  readonly prepare: ReadonlyArray<ThreadRef> | null;
  /** Null when the workspace's sort places the thread. */
  readonly railIndex: number | null;
  /** Puts the rail back as it was; called when the server refuses any step. */
  readonly rollback: () => void;
}

export interface ThreadWorkspaceMove {
  readonly thread: ThreadRef;
  readonly threadTitle: string | null;
  /** An existing workspace, or `newWorkspace` to make one for the thread first. */
  readonly target: { readonly workspaceId: string; readonly name: string } | "new-workspace";
  /** The name of a workspace the window shows, for the toast and a refused undo. */
  readonly nameOf: (workspaceId: string) => string;
  readonly onOpenTarget: (workspaceId: string) => void;
  /**
   * Set when the window already placed the thread's tab in the target (a drop on a pane), so
   * only the toast and the way back to `previous` remain.
   */
  readonly placed?: { readonly previous: HoustonLayoutThreadMoveResult["previous"] };
  /** The slot among the target's rows; absent, the workspace places the thread itself. */
  readonly rail?: RailPlacement;
}

function explain(title: string, description: string): void {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Moves the thread's open chat tab into its new workspace now, before the layout stream catches up. */
function placeOpenChatInWorkspace(thread: ThreadRef, workspaceId: string): void {
  const content = {
    kind: "chat",
    target: {
      kind: "server",
      threadRef: scopeThreadRef(
        EnvironmentId.make(thread.environmentId),
        ThreadId.make(thread.threadId),
      ),
    },
  } as const;
  if (findLayoutTabByContent(useLayoutStore.getState().layout, content) === null) return;
  moveLayoutChatToWorkspaceAction(content, workspaceId);
}

/**
 * Moves a thread, its children and their open tabs to another workspace without taking the user
 * along, then offers the workspace and the way back. A refused move explains itself, leaves the
 * thread where it was and reports false.
 */
export async function moveThreadToWorkspaceWithFeedback(
  move: ThreadWorkspaceMove,
): Promise<boolean> {
  let target: { workspaceId: string; name: string };
  let previous: HoustonLayoutThreadMoveResult["previous"];
  try {
    if (move.target === "new-workspace") {
      const created = await createEmptyWorkspaceOnServer();
      target = { workspaceId: created.id, name: created.name };
    } else {
      target = move.target;
    }
    if (move.placed === undefined && move.rail?.prepare != null) {
      await reorderWorkspaceThreadsOnServer({
        workspaceId: target.workspaceId,
        threads: move.rail.prepare,
      });
    }
    previous =
      move.placed?.previous ??
      (
        await moveThreadToWorkspaceOnServer({
          thread: move.thread,
          workspaceId: target.workspaceId,
          ...(move.rail?.railIndex == null ? {} : { railIndex: move.rail.railIndex }),
        })
      ).previous;
  } catch (error) {
    move.rail?.rollback();
    explain("Cannot move this thread", messageOf(error));
    return false;
  }
  placeOpenChatInWorkspace(move.thread, target.workspaceId);
  const named = move.threadTitle === null ? "The thread" : `“${move.threadTitle}”`;
  const undo =
    previous.workspaceId === null
      ? []
      : [
          {
            id: "undo",
            props: {
              children: "Undo",
              onClick: () => {
                void moveThreadToWorkspaceOnServer({
                  thread: move.thread,
                  workspaceId: previous.workspaceId!,
                  paneId: previous.paneId,
                  index: previous.index,
                }).then(
                  () => placeOpenChatInWorkspace(move.thread, previous.workspaceId!),
                  (error: unknown) =>
                    explain(
                      `Cannot move back to “${move.nameOf(previous.workspaceId!)}”`,
                      messageOf(error),
                    ),
                );
              },
            },
          },
        ];
  toastManager.add(
    stackedThreadToast({
      type: "success",
      title: `Moved to “${target.name}”`,
      description: `${named} is now in “${target.name}”.`,
      data: {
        secondaryActionVariant: "outline",
        additionalActions: [
          {
            id: "open",
            props: {
              children: "Open",
              "aria-label": `Open ${target.name}`,
              onClick: () => move.onOpenTarget(target.workspaceId),
            },
          },
          ...undo,
        ],
      },
    }),
  );
  return true;
}

/**
 * Stores a new order for a workspace's rows. A refused order puts the rail back as it was and
 * explains itself.
 */
export async function reorderThreadsWithFeedback(input: {
  readonly workspaceId: string;
  /** Every top-level thread of the workspace, in the new order. */
  readonly order: ReadonlyArray<ThreadRef>;
  readonly rollback: () => void;
}): Promise<boolean> {
  try {
    await reorderWorkspaceThreadsOnServer({ workspaceId: input.workspaceId, threads: input.order });
    return true;
  } catch (error) {
    input.rollback();
    explain("Cannot reorder this thread", messageOf(error));
    return false;
  }
}
