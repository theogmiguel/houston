import { useEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { translateCurrent } from "~/i18n/locale";
import { scopeProjectRef, scopeThreadRef } from "@houston-app/client-runtime/environment";
import { requestCustomSnooze } from "../components/CustomSnoozeDialog";
import { requestThreadTags } from "../components/ThreadTagsDialog";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { canSnooze, effectiveSnoozed } from "@houston-app/client-runtime/state/thread-settled";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadTag,
} from "@houston-app/contracts";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";

import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
} from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { readEnvironmentScope } from "../state/session";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readThreadShell,
  readThreadShells,
  waitForThreadShell,
} from "../state/entities";
import { readLocalApi } from "../localApi";
import { newThreadId } from "~/lib/utils";
import { buildThreadRouteParams } from "../threadRoutes";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { threadRuntimeCanArchive } from "@houston-app/client-runtime/state/models";
import { useClientSettings } from "./useSettings";
import { canTurnThreadIntoProject, useThreadActions } from "./useThreadActions";
import type { NewThreadHandler } from "./useHandleNewThread";

function failureToast(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

export interface ThreadActionMenuWorkspaceInput {
  /** The workspaces the thread's chat can move to, never the one it is in. */
  readonly targets: ReadonlyArray<{ readonly workspaceId: string; readonly name: string }>;
  readonly onMove: (workspaceId: string) => void;
  readonly onMoveToNew: () => void;
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  /** The caller's own thread snapshot, for a surface the entity store does not carry. */
  readonly thread?: EnvironmentThreadShell | null;
  readonly onStartRename: () => void;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
  /** The caller owns thread creation, so this hook stays out of its draft store. */
  readonly handleNewThread?: NewThreadHandler | undefined;
  /** The layout workspaces a sidebar row can move its thread to; absent hides Move to workspace. */
  readonly workspace?: ThreadActionMenuWorkspaceInput | undefined;
  /** A surface whose close/hold/auto-close add local effects to the shared action. */
  readonly onCloseThread?: (() => void) | undefined;
  readonly onHoldThread?: ((snoozedUntil: string) => void) | undefined;
  readonly onSetAutoSettle?: ((enabled: boolean) => void) | undefined;
  /** A surface that navigates after a reopen or wake supplies it, so the menu matches its button. */
  readonly onReopenThread?: (() => void) | undefined;
  readonly onWakeThread?: (() => void) | undefined;
  /** False where the menu stays short and another control carries Auto-close behavior. */
  readonly showAutoSettle?: boolean;
  /** The rail's project filter for this thread's project; absent hides Filter by project. */
  readonly projectFilter?:
    | (() => {
        readonly label: string;
        readonly isActive: boolean;
        readonly onToggle: () => void;
      } | null)
    | undefined;
}) {
  const t = translateCurrent;
  const { threadRef, onStartRename, onFind, handleNewThread, workspace } = input;
  const {
    unsettleThread,
    unsnoozeThread,
    setThreadAutoSettle,
    archiveThread,
    deleteThread,
    markThreadUnread,
    setThreadTag,
    turnThreadIntoProject,
    regenerateThreadTitle,
    copyThreadPath,
    copyThreadBranch,
    copyThreadRef,
    copyThreadId,
    findThread,
    openThreadProjectSettings,
    holdThread,
    closeThread,
  } = useThreadActions();
  const navigate = useNavigate();
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);

  const menuOpen = useRef(false);
  const openMenu = async (position: { x: number; y: number }) => {
    if (threadRef === null) return;
    menuOpen.current = true;
    const api = readLocalApi();
    if (!api) return;
    const thread = input.thread === undefined ? readThreadShell(threadRef) : input.thread;
    if (thread === null && workspace === undefined) {
      return;
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const environmentId = threadRef.environmentId;
    const configLoaded = thread !== null && readEnvironmentServerConfigLoaded(environmentId);
    const supports = {
      settlement: configLoaded,
      autoSettleOptOut: thread !== null && readEnvironmentSupportsAutoSettleOptOut(environmentId),
      snooze: configLoaded,
      titleRegeneration: configLoaded,
    };
    const threadTags = thread?.tags ?? [];
    const workspaceTags = [
      ...new Set([...threadTags, ...readThreadShells().flatMap((shell) => shell.tags ?? [])]),
    ].toSorted((left, right) => left.localeCompare(right));
    // Read at open time: the rail's filter changes without every row repainting.
    const projectFilter = input.projectFilter?.() ?? null;
    const items = buildThreadActionMenuItems({
      translate: t,
      canOperate:
        thread !== null && readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      hasThread: thread !== null,
      canFind: thread !== null && onFind !== undefined,
      canStartBranchThread: handleNewThread !== undefined,
      canFork: thread?.latestRun != null,
      showAutoSettle: input.showAutoSettle ?? true,
      branch: thread?.branch ?? null,
      projectFilter:
        projectFilter == null
          ? null
          : { label: projectFilter.label, isActive: projectFilter.isActive },
      isSettled: thread !== null && supports.settlement && thread.settledOverride === "settled",
      autoSettleEnabled: thread?.autoSettleDisabledAt == null,
      tags: threadTags,
      tagSuggestions: workspaceTags,
      isSnoozed: thread !== null && supports.snooze && effectiveSnoozed(thread, { now: nowIso }),
      canSnoozeNow: thread !== null && canSnooze(thread, { now: nowIso }),
      isRegeneratingTitle: thread !== null && thread.titleRegeneration != null,
      isRunning: thread !== null && !threadRuntimeCanArchive(thread.runtime),
      supports,
      snoozePresets:
        thread !== null ? resolveSnoozePresets(now, timestampFormat, environmentId) : [],
      canTurnIntoProject: thread !== null && canTurnThreadIntoProject(threadRef),
      workspace: workspace === undefined ? undefined : { targets: workspace.targets },
    });
    const clicked = await settlePromise(() => api.contextMenu.show(items, position));
    menuOpen.current = false;
    if (clicked._tag === "Failure" || clicked.value === null) return;
    const action: ThreadActionMenuId = clicked.value;
    if (
      threadActionRequiresOperate(action) &&
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      failureToast(
        "Thread action unavailable",
        new Error("This connection cannot change threads."),
      );
      return;
    }
    if (action === "move-to-new-workspace") {
      workspace?.onMoveToNew();
      return;
    }
    if (action.startsWith("move-to-workspace:")) {
      workspace?.onMove(action.slice("move-to-workspace:".length));
      return;
    }
    if (thread === null) return;
    if (action.startsWith("snooze:")) {
      const preset =
        action === "snooze:custom"
          ? await requestCustomSnooze()
          : pickSnoozePreset(
              resolveSnoozePresets(now, timestampFormat, environmentId),
              action.slice("snooze:".length),
              timestampFormat,
              environmentId,
            );
      if (!preset) return;
      if (input.onHoldThread) input.onHoldThread(preset.snoozedUntil);
      else await holdThread(threadRef, preset.snoozedUntil);
      return;
    }
    const reportFailure = async (
      title: string,
      run: () => Promise<AtomCommandResult<unknown, unknown>>,
    ) => {
      const result = await run();
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        failureToast(title, squashAtomCommandFailure(result));
      }
    };
    if (action.startsWith("tag-toggle:")) {
      const tag = action.slice("tag-toggle:".length);
      const tagged = !(thread.tags ?? []).includes(tag);
      await reportFailure(tagged ? "Failed to add tag" : "Failed to remove tag", () =>
        setThreadTag(threadRef, tag as ThreadTag, tagged),
      );
      return;
    }
    if (action === "tag-edit") {
      const current = thread.tags ?? [];
      const next = await requestThreadTags(current);
      if (next === null) return;
      for (const tag of next.filter((candidate) => !current.includes(candidate))) {
        await reportFailure("Failed to add tag", () =>
          setThreadTag(threadRef, tag as ThreadTag, true),
        );
      }
      for (const tag of current.filter((candidate) => !next.includes(candidate))) {
        await reportFailure("Failed to remove tag", () =>
          setThreadTag(threadRef, tag as ThreadTag, false),
        );
      }
      return;
    }
    switch (action) {
      case "find":
        if (onFind === undefined) findThread(threadRef);
        else onFind(threadRef);
        return;
      case "filter-by-project":
        projectFilter?.onToggle();
        return;
      case "project-settings":
        await openThreadProjectSettings(threadRef);
        return;
      case "new-thread-on-branch": {
        if (handleNewThread === undefined) return;
        const result = await settlePromise(() =>
          handleNewThread(scopeProjectRef(environmentId, thread.projectId), {
            branch: thread.branch,
            worktreePath: thread.worktreePath,
            envMode: thread.worktreePath ? "worktree" : "local",
            startFromOrigin: false,
          }),
        );
        if (result._tag === "Failure") {
          failureToast("Could not create thread", squashAtomCommandFailure(result));
        }
        return;
      }
      case "fork-thread": {
        const runId = thread.latestRun?.runId;
        if (runId === undefined) return;
        const targetThreadRef = scopeThreadRef(environmentId, newThreadId());
        const forked = await forkThreadFromRun({
          environmentId,
          input: {
            sourceThreadId: threadRef.threadId,
            targetThreadId: targetThreadRef.threadId,
            runId,
            title: `${thread.title} fork`,
          },
        });
        if (forked._tag === "Failure") {
          if (!isAtomCommandInterrupted(forked)) {
            failureToast("Could not fork thread", squashAtomCommandFailure(forked));
          }
          return;
        }
        if (!(await waitForThreadShell(targetThreadRef))) {
          failureToast(
            "Could not open the fork",
            new Error("The fork was created, but its thread data did not reach this client."),
          );
          return;
        }
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(targetThreadRef),
        });
        return;
      }
      case "settle":
        if (input.onCloseThread) input.onCloseThread();
        else await closeThread(threadRef);
        return;
      case "unsettle":
        if (input.onReopenThread) {
          input.onReopenThread();
          return;
        }
        await reportFailure("Failed to reopen thread", () => unsettleThread(threadRef));
        return;
      case "unsnooze":
        if (input.onWakeThread) {
          input.onWakeThread();
          return;
        }
        await reportFailure("Failed to wake thread", () => unsnoozeThread(threadRef));
        return;
      case "auto-settle:enabled":
      case "auto-settle:disabled":
        if (input.onSetAutoSettle) {
          input.onSetAutoSettle(action === "auto-settle:enabled");
          return;
        }
        await reportFailure("Failed to update auto-close", () =>
          setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
        );
        return;
      case "rename":
        onStartRename();
        return;
      case "regenerate-title":
        if (thread.titleRegeneration != null) return;
        await reportFailure("Failed to regenerate thread title", () =>
          regenerateThreadTitle(threadRef),
        );
        return;
      case "mark-unread":
        markThreadUnread(threadRef);
        return;
      case "turn-into-project": {
        const result = await turnThreadIntoProject(threadRef);
        if (result._tag === "Success") {
          toastManager.add({
            type: "success",
            title: "Project created",
            description: thread.title,
          });
        } else if (!isAtomCommandInterrupted(result)) {
          failureToast("Could not turn thread into a project", squashAtomCommandFailure(result));
        }
        return;
      }
      case "copy-path":
        await copyThreadPath(threadRef);
        return;
      case "copy-branch":
        await copyThreadBranch(threadRef);
        return;
      case "copy-thread":
        await copyThreadRef(threadRef);
        return;
      case "copy-thread-id":
        await copyThreadId(threadRef);
        return;
      case "archive": {
        if (confirmThreadArchive) {
          const confirmed = await settlePromise(() =>
            api.dialogs.confirm(`Archive thread "${thread.title}"?`),
          );
          if (confirmed._tag === "Failure" || !confirmed.value) return;
        }
        let didArchive = false;
        const result = await archiveThread(threadRef, {
          onArchived: () => {
            didArchive = true;
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(
            didArchive ? "Thread archived, but navigation failed" : "Failed to archive thread",
            squashAtomCommandFailure(result),
          );
        }
        return;
      }
      case "delete": {
        if (confirmThreadDelete) {
          const confirmed = await settlePromise(() =>
            api.dialogs.confirm(
              [
                `Delete thread "${thread.title}"?`,
                "This permanently clears conversation history for this thread.",
              ].join("\n"),
              { variant: "destructive" },
            ),
          );
          if (confirmed._tag === "Failure" || !confirmed.value) return;
        }
        const deleted = await deleteThread(threadRef);
        if (
          deleted._tag === "Failure" &&
          !isAtomCommandInterrupted(deleted) &&
          // A missing thread means cleanup failed after deletion; deleteThread already toasted that failure.
          readThreadShell(threadRef) !== null
        ) {
          failureToast("Failed to delete thread", squashAtomCommandFailure(deleted));
        }
        return;
      }
      default:
        return;
    }
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  // A surface that goes away takes its menu with it; the DOM fallback outlives the view.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- closes the DOM context-menu fallback this surface opened when it unmounts
  useEffect(
    () => () => {
      if (menuOpen.current) closeMenu();
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- closeMenu resolves the live local API, not a render value
    [],
  );

  return { openMenu, closeMenu };
}
