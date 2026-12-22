import { searchableSetting } from "../../settingsSearch";
import { useState } from "react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
} from "@houston-app/contracts/settings";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { useSettingsScope } from "../../SettingsScopeContext";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../../../ui/number-field";
import { ScopedSwitch } from "../../ScopedSwitch";
import { SettingResetButton } from "../../settingsLayout";
import { WorktreeCleanupRows } from "../../StorageSettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { MoreRows } from "../../shell/MoreRows";

const AUTO_SETTLE_DEFAULT_DAYS = DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ?? 3;

function AutoSettleDaysStepper({
  value,
  disabled = false,
  onCommit,
}: {
  value: number;
  disabled?: boolean;
  onCommit: (days: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  if (savedValue !== value) {
    setSavedValue(value);
    setDraft(value);
  }

  return (
    <NumberField
      value={draft}
      min={MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
      max={MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
      step={1}
      size="sm"
      className="w-auto"
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) setDraft(next);
      }}
      onValueCommitted={(next) => {
        if (next === null) {
          setDraft(value);
          return;
        }
        const days = Math.min(
          MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
          Math.max(MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS, Math.round(next)),
        );
        setDraft(days);
        onCommit(days);
      }}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label="Fewer days" />
        <NumberFieldInput
          aria-label="Days of inactivity before auto-close"
          size={new Intl.NumberFormat().format(draft).length}
          className="field-sizing-content w-auto min-w-[1ch] grow-0 text-center"
        />
        <span aria-hidden="true" className="self-center pr-2 text-xs">
          days
        </span>
        <NumberFieldIncrement aria-label="More days" />
      </NumberFieldGroup>
    </NumberField>
  );
}

function AutoSettleMergedRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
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
        <ScopedSwitch
          settingKeys={["sidebarAutoSettleOnMerge"]}
          checked={settings.sidebarAutoSettleOnMerge}
          onCheckedChange={(checked) =>
            updateSettings({ sidebarAutoSettleOnMerge: Boolean(checked) })
          }
          aria-label="Auto-close merged threads"
        />
      }
    />
  );
}

function AutoSettleInactiveRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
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
        <div className="flex items-center gap-2">
          <AutoSettleDaysStepper
            value={settings.sidebarAutoSettleAfterDays ?? AUTO_SETTLE_DEFAULT_DAYS}
            disabled={settings.sidebarAutoSettleAfterDays === null}
            onCommit={(days) => updateSettings({ sidebarAutoSettleAfterDays: days })}
          />
          <ScopedSwitch
            settingKeys={["sidebarAutoSettleAfterDays"]}
            checked={settings.sidebarAutoSettleAfterDays !== null}
            onCheckedChange={(checked) =>
              updateSettings({
                sidebarAutoSettleAfterDays: checked ? AUTO_SETTLE_DEFAULT_DAYS : null,
              })
            }
            aria-label="Auto-close inactive threads"
          />
        </div>
      }
    />
  );
}

function KeepPullRequestThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      settingKeys={["sidebarAutoSettleKeepPullRequests"]}
      title="Keep threads with a PR"
      control={
        <ScopedSwitch
          settingKeys={["sidebarAutoSettleKeepPullRequests"]}
          checked={settings.sidebarAutoSettleKeepPullRequests}
          onCheckedChange={(checked) =>
            updateSettings({ sidebarAutoSettleKeepPullRequests: checked })
          }
          aria-label="Keep threads with a PR"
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
