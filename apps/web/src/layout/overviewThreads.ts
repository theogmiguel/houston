/** What the overview says about each pane: which tab waits for the person, and why. */
import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@houston-app/client-runtime/state/models";

import { threadTimeTimestamp } from "../components/sidebar/SidebarRowTime";
import { nowMinuteMs, useNowMinute } from "../hooks/useNowMinute";
import type { Translate } from "../i18n/useT";
import { useQuietThreadShells } from "../state/entities";
import { resolveThreadRowState } from "../threads/sidebarModel";
import { threadStatusKind, type ThreadStatusKind } from "../threads/statusWord";
import { formatElapsedDurationLabel } from "../timestampFormat";
import { chatTargetThreadRef } from "./layoutThreadRef";
import type { LayoutState, LayoutTab } from "./layoutModel";
import { overviewWorkspaces } from "./overviewStage";

/** `failed` for an error, `waiting` for a thread that cannot go on without an answer. */
export type OverviewTone = "failed" | "waiting";

export interface OverviewThread {
  readonly shell: EnvironmentThreadShell;
  readonly kind: ThreadStatusKind;
  readonly tone: OverviewTone | null;
}

const WAITING_KINDS: ReadonlySet<ThreadStatusKind> = new Set([
  "approval",
  "input",
  "request",
  "needs",
  "limited",
]);

export function overviewTone(kind: ThreadStatusKind): OverviewTone | null {
  if (kind === "failed") return "failed";
  return WAITING_KINDS.has(kind) ? "waiting" : null;
}

/** The thread a tab shows, or null for a draft, a surface or a page. */
export function overviewThreadsOf(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  nowIso: string,
): (tab: LayoutTab) => OverviewThread | null {
  const byKey = new Map(
    shells.map(
      (shell) => [scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)), shell] as const,
    ),
  );
  return (tab) => {
    if (tab.content.kind !== "chat") return null;
    const ref = chatTargetThreadRef(tab.content.target);
    const shell = ref === null ? undefined : byKey.get(scopedThreadKey(ref));
    if (shell === undefined) return null;
    const kind = threadStatusKind(shell, resolveThreadRowState(shell, nowIso));
    return { shell, kind, tone: overviewTone(kind) };
  };
}

export function useOverviewThreads(): (tab: LayoutTab) => OverviewThread | null {
  const shells = useQuietThreadShells();
  const nowIso = new Date(nowMinuteMs(useNowMinute())).toISOString();
  return overviewThreadsOf(shells, nowIso);
}

/** The next tab waiting for the person after the focused one, in the map's order; it wraps. */
export function nextNeedingTab(
  layout: LayoutState,
  needs: (tab: LayoutTab) => boolean,
): string | null {
  const tabs: LayoutTab[] = [];
  let focused = -1;
  for (const workspace of overviewWorkspaces(layout)) {
    for (const column of workspace.columns) {
      for (const pane of column.panes) {
        const isFocused =
          workspace.id === layout.focusedWorkspaceId && pane.id === workspace.focusedPaneId;
        for (const tab of pane.tabs) {
          if (isFocused && tab.id === pane.activeTabId) focused = tabs.length;
          tabs.push(tab);
        }
      }
    }
  }
  for (let step = 1; step <= tabs.length; step += 1) {
    const tab = tabs[(focused + step) % tabs.length]!;
    if (needs(tab)) return tab.id;
  }
  return null;
}

/** The short note at the end of a pane's label. */
export function overviewNote(thread: OverviewThread, nowMs: number, t: Translate): string {
  const { shell, kind } = thread;
  const age = (timestamp: string | null | undefined) => {
    const label = formatElapsedDurationLabel(timestamp ?? threadTimeTimestamp(shell), nowMs);
    return label === "just now" ? t("just now") : t("{age} ago", { age: label });
  };
  switch (kind) {
    case "input":
      return t("Asks you a question");
    case "approval":
      return t("Needs your approval");
    case "request":
      return t("A subagent needs you");
    case "needs":
      return t("Needs you");
    case "limited":
      return t("Usage limit reached");
    case "waiting":
      return t("Waiting");
    case "failed":
      return t("Failed, {age}", { age: age(shell.latestRun?.completedAt) });
    case "ready":
      return t("Ready, {age}", { age: age(shell.latestRun?.completedAt) });
    case "running":
    case "goal": {
      const started = Date.parse(resolveThreadWorkingStartedAt(shell) ?? "");
      return Number.isNaN(started) ? t("Running") : formatWorkingDurationLabel(nowMs - started);
    }
    default:
      return age(null);
  }
}
