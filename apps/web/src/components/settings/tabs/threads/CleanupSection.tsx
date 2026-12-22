import { searchableSetting } from "../../settingsSearch";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
} from "@houston-app/contracts/settings";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../../useScopedSettings";
import { useSettingsScope } from "../../SettingsScopeContext";
import { SettingResetButton } from "../../settingsLayout";
import { WorktreeCleanupRows } from "../../StorageSettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { MoreRows } from "../../shell/MoreRows";
import { DaysSelect } from "./DaysSelect";
import { ToggleValue } from "./ValueSelect";

function AutoSettleMergedRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["sidebarAutoSettleOnMerge"]);
  return (
    <OptionRow
      serverScoped
      settingKeys={["sidebarAutoSettleOnMerge"]}
      {...searchableSetting("auto-settle-merged-threads")}
      resetAction={
        settings.sidebarAutoSettleOnMerge !== DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge ? (
          <SettingResetButton
            label="auto-close on merge"
            onClick={() =>
              updateSettings({
                sidebarAutoSettleOnMerge: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge,
              })
            }
          />
        ) : null
      }
      control={
        <ToggleValue
          label="When the pull request merges"
          labels={["Close the thread", "Leave the thread open"]}
          mixed={mixed}
          checked={settings.sidebarAutoSettleOnMerge}
          onChange={(checked) => updateSettings({ sidebarAutoSettleOnMerge: checked })}
        />
      }
    />
  );
}

function AutoSettleInactiveRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["sidebarAutoSettleAfterDays"]);
  return (
    <OptionRow
      serverScoped
      settingKeys={["sidebarAutoSettleAfterDays"]}
      {...searchableSetting("auto-settle-inactive-threads")}
      resetAction={
        settings.sidebarAutoSettleAfterDays !==
        DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ? (
          <SettingResetButton
            label="auto-close"
            onClick={() =>
              updateSettings({
                sidebarAutoSettleAfterDays: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
              })
            }
          />
        ) : null
      }
      control={
        <DaysSelect
          label="Close inactive threads after"
          mixed={mixed}
          value={settings.sidebarAutoSettleAfterDays}
          min={MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
          max={MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
          onChange={(days) => updateSettings({ sidebarAutoSettleAfterDays: days })}
        />
      }
    />
  );
}

function KeepPullRequestThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["sidebarAutoSettleKeepPullRequests"]);
  return (
    <OptionRow
      serverScoped
      settingKeys={["sidebarAutoSettleKeepPullRequests"]}
      title="Inactive threads with a pull request"
      resetAction={
        settings.sidebarAutoSettleKeepPullRequests !==
        DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleKeepPullRequests ? (
          <SettingResetButton
            label="inactive threads with a pull request"
            onClick={() =>
              updateSettings({
                sidebarAutoSettleKeepPullRequests:
                  DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleKeepPullRequests,
              })
            }
          />
        ) : null
      }
      control={
        <ToggleValue
          label="Inactive threads with a pull request"
          labels={["Stay open", "Close too"]}
          mixed={mixed}
          checked={settings.sidebarAutoSettleKeepPullRequests}
          onChange={(checked) => updateSettings({ sidebarAutoSettleKeepPullRequests: checked })}
        />
      }
    />
  );
}

export function CleanupSection() {
  const { connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const supportsAutoSettlementScope = connectedEnvironments.every(
    (target) => target.serverConfig?.environment.capabilities.threadAutoSettlementScope === true,
  );
  return (
    <TabSection id="cleanup">
      {connectedEnvironments.length > 0 ? (
        <>
          <AutoSettleMergedRow />
          <AutoSettleInactiveRow />
          {settings.sidebarAutoSettleAfterDays !== null && supportsAutoSettlementScope ? (
            <KeepPullRequestThreadsRow />
          ) : null}
        </>
      ) : null}
      <WorktreeCleanupRows part="keep-when" />
      <MoreRows targetIds={["storage-worktrees"]}>
        <WorktreeCleanupRows part="rules" />
      </MoreRows>
      <LinkRow label="Archived threads" to="/settings/archived" projectVisible />
      <LinkRow label="Storage" to="/settings/storage" />
    </TabSection>
  );
}
