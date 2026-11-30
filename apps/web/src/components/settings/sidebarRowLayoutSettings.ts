import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { storedSidebarRowLayout, type SidebarRowLayout } from "../../threads/sidebarRowLayout";

/**
 * Saves a layout. The retired row settings only apply while no layout is stored, so a save also
 * turns them back on: a layout equal to the default is stored as empty, and one of them still off
 * would hide its item again.
 */
export function saveSidebarRowLayout(layout: SidebarRowLayout): Promise<void> {
  const current = getClientSettings();
  return updateClientSettings({
    sidebarRowLayout: storedSidebarRowLayout(layout),
    ...(current.sidebarRowShowBranch ? {} : { sidebarRowShowBranch: true }),
    ...(current.sidebarRowShowPullRequest ? {} : { sidebarRowShowPullRequest: true }),
    ...(current.sidebarRowShowSubagents ? {} : { sidebarRowShowSubagents: true }),
  });
}
