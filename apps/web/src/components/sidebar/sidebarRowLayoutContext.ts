import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import type { EnvironmentMachineKind } from "@houston-app/contracts";
import { createContext, useContext } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentMachines, usePrimaryEnvironmentId } from "../../state/environments";
import {
  resolveSidebarRowLayout,
  type SidebarRowItemId,
  type SidebarRowLayout,
} from "../../threads/sidebarRowLayout";

/** What the environment item needs to know about a thread's machine. */
export interface ThreadEnvironmentInfo {
  /** The thread runs on another machine than this one. */
  readonly remote: boolean;
  /** More than one environment is connected. */
  readonly multiple: boolean;
  /** The environment's name when known up front; the live card reads it when it is shown. */
  readonly label?: string;
  readonly machine: EnvironmentMachineKind;
}

/** Replaces the stored layout and the live environments, so the editor can preview a draft. */
export interface SidebarRowPreview {
  readonly layout: SidebarRowLayout;
  readonly environmentInfo: (thread: EnvironmentThreadShell) => ThreadEnvironmentInfo;
}

export const SidebarRowPreviewContext = createContext<SidebarRowPreview | null>(null);

/**
 * The layout every thread card follows: the stored one, or the default with the items hidden that
 * the retired row settings turned off. A saved layout supersedes those settings.
 */
export function useStoredSidebarRowLayout(): SidebarRowLayout {
  const stored = useClientSettings((settings) => settings.sidebarRowLayout);
  const showBranch = useClientSettings((settings) => settings.sidebarRowShowBranch);
  const showPullRequest = useClientSettings((settings) => settings.sidebarRowShowPullRequest);
  const showSubagents = useClientSettings((settings) => settings.sidebarRowShowSubagents);
  const hidden: SidebarRowItemId[] = [];
  if (!showBranch) hidden.push("branch");
  if (!showPullRequest) hidden.push("pullRequest");
  if (!showSubagents) hidden.push("subagents");
  return resolveSidebarRowLayout(stored, undefined, hidden);
}

export function useSidebarRowLayout(): SidebarRowLayout {
  const preview = useContext(SidebarRowPreviewContext);
  const stored = useStoredSidebarRowLayout();
  return preview?.layout ?? stored;
}

export function useThreadEnvironmentInfo(thread: EnvironmentThreadShell): ThreadEnvironmentInfo {
  const preview = useContext(SidebarRowPreviewContext);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const machines = useEnvironmentMachines();
  if (preview !== null) return preview.environmentInfo(thread);
  return {
    remote: primaryEnvironmentId !== null && thread.environmentId !== primaryEnvironmentId,
    multiple: machines.size > 1,
    machine: machines.get(thread.environmentId) ?? "server",
  };
}
