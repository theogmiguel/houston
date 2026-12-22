import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@houston-app/client-runtime/state/models";
import { isShownUnderParent } from "@houston-app/client-runtime/state/threads";
import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import type { AnyRouter } from "@tanstack/react-router";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
} from "@houston-app/contracts";
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/reactivity";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { resolveLocale, translate } from "../i18n/translate";
import { isWindowsPlatform } from "../lib/utils";
import { environmentSummaries } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationKey,
  threadNotificationTag,
  unlockNotificationAudio,
  waitingNotificationMode,
} from "../threadNotifications";
import { resolveSidebarThreadStatus, type SidebarThreadStatus } from "./Sidebar.logic";
import { useLayoutStore } from "../layout/layoutStore";
import { openThreadInLayout } from "../threads/openThreadInLayout";
import {
  boundedWaitNoticeText,
  createThreadNotificationGate,
  createWaitingNoticeTracker,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
  type WaitingNotice,
  type WaitingNoticeExistingOutcome,
  waitingRequestKind,
} from "./ThreadNotificationCoordinator.logic";
import { toastManager } from "./ui/toast";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: SidebarThreadStatus;
}

interface WaitedThread {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  reconnecting: boolean;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
  readonly waiting: ReturnType<typeof createWaitingNoticeTracker<string>>;
  readonly waitedThreads: Map<string, WaitedThread>;
  readonly inputNoticeOutcomes: Map<string, WaitingNoticeExistingOutcome>;
}

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<
    string,
    { environmentId: EnvironmentId; notification: Notification | null }
  >();
  const nativeTargets = new Map<
    string,
    { environmentId: EnvironmentId; projectId: ProjectId; threadId: ThreadId }
  >();
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  let nativeSupported: boolean | null = null;
  void window.hostBridge
    ?.notificationsSupported?.()
    .then((support) => {
      nativeSupported = support.supported;
    })
    .catch(() => {
      nativeSupported = false;
    });

  const trackNotification = (environmentId: EnvironmentId, notification: Notification) => {
    pending.get(notification.tag)?.notification?.close();
    pending.set(notification.tag, { environmentId, notification });
    nativeTargets.delete(notification.tag);
    setNotificationBadge(pending.size);
  };
  const trackNative = (
    key: string,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    threadId: ThreadId,
  ) => {
    pending.get(key)?.notification?.close();
    pending.set(key, { environmentId, notification: null });
    nativeTargets.set(key, { environmentId, projectId, threadId });
    setNotificationBadge(pending.size);
  };
  const clearPending = () => {
    for (const { notification } of pending.values()) notification?.close();
    pending.clear();
    nativeTargets.clear();
    setNotificationBadge(0);
  };

  // Focuses the thread's tab in the layout, opening one when no tab shows it.
  const openThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void openThreadInLayout(
      {
        navigate: (options) => router.navigate(options),
        pathname: () => router.state.location.pathname,
      },
      scopeThreadRef(environmentId, threadId),
    );
  };

  const showWebNotification = (
    environmentId: EnvironmentId,
    title: string,
    body: string,
    projectId: ProjectId,
    threadId: ThreadId,
    requireInteraction: boolean,
  ) => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const notification = new Notification(title, {
        body,
        tag: threadNotificationTag(environmentId, threadId),
        silent: true,
        // Windows drops clicks after a toast moves into Notification Center.
        requireInteraction,
      });
      trackNotification(environmentId, notification);
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.hostBridge?.revealWindow().catch(() => undefined);
        openThread(environmentId, threadId);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  // Completions fire from a timer, so read settings, focus and route when presenting.
  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
  ): WaitingNoticeExistingOutcome => {
    const { thread, status } = state;
    // A chosen waiting mode takes questions and approvals; unset, one mode covers every alert.
    const currentMode = () => {
      const { notificationMode, waitingNotificationMode: waiting } = getClientSettings();
      return kind === "input" && (status === "input" || status === "approval")
        ? (waiting ?? notificationMode)
        : notificationMode;
    };
    const mode = currentMode();
    const { inAppNotificationsEnabled } = getClientSettings();
    const active = (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: string;
      threadId?: string;
    };
    // A layout can show several chats at once; the thread on screen is any of them.
    const onScreen =
      (active.environmentId === environmentId && active.threadId === thread.id) ||
      useLayoutStore
        .getState()
        .onScreenThreadKeys.has(scopedThreadKey(scopeThreadRef(environmentId, thread.id)));
    const t = (source: string) => translate(resolveLocale(getClientSettings().language), source);
    const title =
      kind === "completion"
        ? t("Thread completed")
        : status === "approval"
          ? t("Approval needed")
          : status === "limited"
            ? t("Usage limit reached")
            : status === "failed"
              ? t("Thread failed")
              : t("Input needed");
    let playedSound = false;
    if (hasNotificationSound(mode)) {
      playedSound = true;
      void playNotificationSound(kind, () => hasNotificationSound(currentMode()));
    }
    if (
      inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      !onScreen
    ) {
      const toastId = toastManager.add({
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        description: thread.title,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : status === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "limited" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: t("Open thread"),
          onClick: () => {
            toastManager.close(toastId);
            openThread(environmentId, thread.id);
          },
        },
      });
      return "announced";
    }
    if (
      !hasDesktopNotifications(mode) ||
      (document.visibilityState === "visible" && document.hasFocus())
    )
      return playedSound ? "sound" : "none";
    const requireInteraction = kind === "completion" && isWindowsPlatform(navigator.platform);
    const bridge = window.hostBridge;
    // Some webviews do not wire the web Notification API; the host's native notifier
    // takes the thread key and reports a click through onThreadNotificationFocus.
    if (bridge?.notifyThread && nativeSupported !== false) {
      const key = threadNotificationKey(environmentId, thread.id);
      trackNative(key, environmentId, thread.projectId, thread.id);
      void bridge.notifyThread({ id: key, title, body: thread.title }).catch(() => {
        const tracked = pending.get(key);
        if (tracked?.notification == null) {
          pending.delete(key);
          nativeTargets.delete(key);
          setNotificationBadge(pending.size);
        }
        showWebNotification(
          environmentId,
          title,
          thread.title,
          thread.projectId,
          thread.id,
          requireInteraction,
        );
      });
      return "announced";
    }
    showWebNotification(
      environmentId,
      title,
      thread.title,
      thread.projectId,
      thread.id,
      requireInteraction,
    );
    return "announced";
  };

  const waitingRequestKey = (environmentId: EnvironmentId, threadId: ThreadId, requestId: string) =>
    `${environmentId}:${threadId}:${requestId}`;

  // Reads the waiting mode, not the gate. An unset mode notices whenever environments are watched.
  const presentWaiting = (
    environmentId: EnvironmentId,
    target: WaitedThread,
    notice: WaitingNotice,
  ) => {
    const settings = getClientSettings();
    const mode = waitingNotificationMode(settings);
    const showsNotification =
      settings.waitingNotificationMode === undefined || hasDesktopNotifications(mode);
    // The reminder belongs to the notification; a mode without one has nothing to repeat.
    if (notice.reminder && !showsNotification) return;
    const t = (source: string) => translate(resolveLocale(getClientSettings().language), source);
    const title = notice.kind === "approval" ? t("Approval needed") : t("Input needed");
    if (notice.playSound && hasNotificationSound(mode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(waitingNotificationMode(getClientSettings())),
      );
    }
    if (!showsNotification) return;
    const key = notice.key;
    const bridge = window.hostBridge;
    if (bridge?.notifyThread && nativeSupported !== false) {
      trackNative(key, environmentId, target.projectId, target.threadId);
      void bridge.notifyThread({ id: key, title, body: notice.title }).catch(() => {
        const tracked = pending.get(key);
        if (tracked?.notification == null) {
          pending.delete(key);
          nativeTargets.delete(key);
          setNotificationBadge(pending.size);
        }
        showWebNotification(
          environmentId,
          title,
          notice.title,
          target.projectId,
          target.threadId,
          false,
        );
      });
      return;
    }
    showWebNotification(
      environmentId,
      title,
      notice.title,
      target.projectId,
      target.threadId,
      false,
    );
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    entry.inputNoticeOutcomes.clear();
    const next = new Map<ThreadId, NotificationState>();
    const byId = new Map(threads.map((thread) => [thread.id, thread] as const));
    // A subagent's coordinator answers its questions while that run is live.
    const coordinatorRunning = (rawThread: OrchestrationV2ThreadShell): boolean => {
      const parentId =
        rawThread.lineage.parentThreadId ?? rawThread.delegatedFrom?.threadId ?? null;
      const parent = parentId === null ? undefined : byId.get(parentId);
      if (parent === undefined) return false;
      return parent.activityRunStatus !== undefined
        ? parent.activityRunStatus !== null
        : parent.status === "preparing" ||
            parent.status === "starting" ||
            parent.status === "running" ||
            parent.status === "waiting";
    };
    const waitingCandidates: Array<{
      key: string;
      kind: ReturnType<typeof waitingRequestKind> & ("question" | "approval");
      title: string;
      thread: WaitedThread;
    }> = [];
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const changed: Array<[NotificationState | undefined, NotificationState]> = [];
    for (const rawThread of threads) {
      const request = rawThread.pendingRuntimeRequest;
      const kind = waitingRequestKind(request);
      if (kind !== null && request !== null && rawThread.archivedAt === null) {
        const lineage = rawThread.lineage;
        const eligible =
          lineage.relationshipToParent === "subagent" || rawThread.delegatedFrom !== undefined
            ? kind === "question" && !coordinatorRunning(rawThread)
            : lineage.sideChat !== true;
        if (eligible) {
          waitingCandidates.push({
            key: waitingRequestKey(environmentId, rawThread.id, request.id),
            kind,
            title: boundedWaitNoticeText(rawThread.title),
            thread: { threadId: rawThread.id, projectId: rawThread.projectId },
          });
        }
      }
      if (
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        )
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.subagentRequest === subagentRequest
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      let status = resolveSidebarThreadStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      const attention =
        status === "input" || status === "approval" || status === "failed" || status === "limited"
          ? `${thread.latestRun?.runId ?? ""}:${status}`
          : null;
      const completedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const settled = status === "ready" && thread.latestRun?.status === "completed";
      const state = {
        raw: rawThread,
        subagentRequest,
        thread,
        status,
        attention,
        settled,
        completedAt: settled && Number.isFinite(completedAt) ? completedAt : null,
      };
      next.set(thread.id, state);
      changed.push([prior, state]);
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet: state.raw.latestRunStopRequested === true,
      });
    }
    const waitedKeys = new Set(waitingCandidates.map((candidate) => candidate.key));
    for (const key of entry.waitedThreads.keys()) {
      if (!waitedKeys.has(key)) entry.waitedThreads.delete(key);
    }
    for (const candidate of waitingCandidates) {
      entry.waitedThreads.set(candidate.key, candidate.thread);
    }
    entry.waiting.sync(
      waitingCandidates.map((candidate) => ({
        key: candidate.key,
        kind: candidate.kind,
        title: candidate.title,
        existingOutcome: entry.inputNoticeOutcomes.get(candidate.key) ?? "none",
      })),
    );
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      waitedThreads: new Map(),
      inputNoticeOutcomes: new Map(),
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        const outcome = present(environmentId, state, kind);
        const request = state.raw.pendingRuntimeRequest;
        if (
          kind === "input" &&
          request !== null &&
          (state.status === "input" || state.status === "approval")
        ) {
          entry.inputNoticeOutcomes.set(
            waitingRequestKey(environmentId, state.thread.id, request.id),
            outcome,
          );
        }
      }),
      waiting: createWaitingNoticeTracker<string>((notice) => {
        const target = entry.waitedThreads.get(notice.key);
        if (target) presentWaiting(environmentId, target, notice);
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        threads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (threads !== null) {
          observeThreads(environmentId, entry, threads);
          return;
        }
        entry.gate.cancelPending();
        entry.reconnecting = true;
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    entry.unsubscribe = () => {
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
      entry.waiting.clear();
      entry.waitedThreads.clear();
    };
    return entry;
  };

  const syncEnvironments = () => {
    const settings = getClientSettings();
    const enabled =
      settings.notificationMode !== "off" ||
      settings.inAppNotificationsEnabled ||
      waitingNotificationMode(settings) !== "off";
    const environmentIds = enabled ? registry.get(environmentSummaries.environmentIdsAtom) : [];
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (activeIds.has(entry.environmentId)) continue;
      entry.notification?.close();
      pending.delete(tag);
      nativeTargets.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedModes: string | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const settings = getClientSettings();
    const modes = [
      settings.notificationMode,
      settings.waitingNotificationMode ?? settings.notificationMode,
    ] as const;
    if (modes.join() === appliedModes) return;
    appliedModes = modes.join();
    stopModeListeners();
    clearPending();
    const stops: Array<() => void> = [];
    if (modes.some(hasDesktopNotifications)) {
      const unsubscribeBadgeClear = window.hostBridge?.onNotificationBadgeClear(clearPending);
      window.addEventListener("focus", clearPending);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", clearPending);
        clearPending();
      });
    }
    if (modes.some(hasNotificationSound)) {
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  const onSettings = () => {
    applyMode();
    syncEnvironments();
  };
  const unsubscribeNativeFocus = window.hostBridge?.onThreadNotificationFocus((key) => {
    const target = nativeTargets.get(key);
    if (!target) return;
    pending.delete(key);
    nativeTargets.delete(key);
    setNotificationBadge(pending.size);
    void window.hostBridge?.revealWindow().catch(() => undefined);
    openThread(target.environmentId, target.threadId);
  });

  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  onSettings();

  return () => {
    unsubscribeSettings();
    unsubscribeEnvironmentIds();
    unsubscribeNativeFocus?.();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    stopModeListeners();
  };
}
