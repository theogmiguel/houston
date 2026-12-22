import { searchableSetting } from "../../settingsSearch";
import { QuitShortcutSetting } from "../../QuitShortcutSetting";
import { KeepInTraySetting } from "../../TraySettings";
import { useRef, useState } from "react";
import type { SidebarProjectGroupingMode } from "@houston-app/contracts";
import {
  DEFAULT_UNIFIED_SETTINGS,
  SidebarProjectSortOrder,
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
} from "@houston-app/contracts/settings";
import * as Schema from "effect/Schema";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { Button } from "../../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Switch } from "../../../ui/switch";
import {
  isProjectGroupingEnabled,
  projectGroupingModeFromToggle,
  readLastEnabledProjectGroupingMode,
  rememberEnabledProjectGroupingMode,
} from "../../SettingsPanels.logic";
import { SettingResetButton } from "../../settingsLayout";
import {
  isSupportedLocale,
  NATIVE_LANGUAGE_NAMES,
  resolveLocale,
  SUPPORTED_LOCALES,
} from "../../../../i18n/translate";
import { useT } from "../../../../i18n/useT";
import { canChooseCustomFrontend } from "../../settingsSearch";
import { useSettingsRestore } from "../../SettingsPanels";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { MoreRows } from "../../shell/MoreRows";

const SIDEBAR_PROJECT_SORT_ORDER_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: "Last user message",
  created_at: "Created at",
  manual: "Manual",
};
const isSidebarProjectSortOrder = Schema.is(SidebarProjectSortOrder);

const TIMESTAMP_FORMAT_LABELS = {
  locale: "System default",
  "12-hour": "12-hour",
  "24-hour": "24-hour",
} as const;

function LanguageRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const t = useT();
  return (
    <OptionRow
      {...searchableSetting("language")}
      resetAction={
        settings.language !== DEFAULT_UNIFIED_SETTINGS.language ? (
          <SettingResetButton
            label="language"
            onClick={() => updateSettings({ language: DEFAULT_UNIFIED_SETTINGS.language })}
          />
        ) : null
      }
      control={
        <Select
          value={resolveLocale(settings.language)}
          onValueChange={(value) => {
            if (typeof value === "string" && isSupportedLocale(value)) {
              updateSettings({ language: value });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={t("Language")}>
            <SelectValue>{NATIVE_LANGUAGE_NAMES[resolveLocale(settings.language)]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {SUPPORTED_LOCALES.map((locale) => (
              <SelectItem hideIndicator key={locale} value={locale}>
                {NATIVE_LANGUAGE_NAMES[locale]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function TimeFormatRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("time-format")}
      resetAction={
        settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
          <SettingResetButton
            label="time format"
            onClick={() =>
              updateSettings({
                timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.timestampFormat}
          onValueChange={(value) => {
            if (value === "locale" || value === "12-hour" || value === "24-hour") {
              updateSettings({ timestampFormat: value });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label="Timestamp format">
            <SelectValue>{TIMESTAMP_FORMAT_LABELS[settings.timestampFormat]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="locale">
              {TIMESTAMP_FORMAT_LABELS.locale}
            </SelectItem>
            <SelectItem hideIndicator value="12-hour">
              {TIMESTAMP_FORMAT_LABELS["12-hour"]}
            </SelectItem>
            <SelectItem hideIndicator value="24-hour">
              {TIMESTAMP_FORMAT_LABELS["24-hour"]}
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}

function ProjectOrderRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("project-order")}
      resetAction={
        settings.sidebarProjectSortOrder !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder ? (
          <SettingResetButton
            label="project order"
            onClick={() =>
              updateSettings({
                sidebarProjectSortOrder: DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.sidebarProjectSortOrder}
          onValueChange={(value) => {
            if (isSidebarProjectSortOrder(value)) {
              updateSettings({ sidebarProjectSortOrder: value });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-44" aria-label="Project order">
            <SelectValue>
              {SIDEBAR_PROJECT_SORT_ORDER_LABELS[settings.sidebarProjectSortOrder]}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {SidebarProjectSortOrder.literals.map((sortOrder) => (
              <SelectItem hideIndicator key={sortOrder} value={sortOrder}>
                {SIDEBAR_PROJECT_SORT_ORDER_LABELS[sortOrder]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function UnpinConfirmationRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("unpin-confirmation")}
      resetAction={
        settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin ? (
          <SettingResetButton
            label="unpin confirmation"
            onClick={() =>
              updateSettings({
                confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.confirmThreadUnpin}
          onCheckedChange={(checked) => updateSettings({ confirmThreadUnpin: Boolean(checked) })}
          aria-label="Confirm thread unpinning"
        />
      }
    />
  );
}

function ArchiveConfirmationRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("archive-confirmation")}
      resetAction={
        settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
          <SettingResetButton
            label="archive confirmation"
            onClick={() =>
              updateSettings({
                confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.confirmThreadArchive}
          onCheckedChange={(checked) => updateSettings({ confirmThreadArchive: Boolean(checked) })}
          aria-label="Confirm thread archiving"
        />
      }
    />
  );
}

function DeleteConfirmationRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("delete-confirmation")}
      resetAction={
        settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
          <SettingResetButton
            label="delete confirmation"
            onClick={() =>
              updateSettings({
                confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.confirmThreadDelete}
          onCheckedChange={(checked) => updateSettings({ confirmThreadDelete: Boolean(checked) })}
          aria-label="Confirm thread deletion"
        />
      }
    />
  );
}

function ProjectGroupingRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const lastEnabledProjectGroupingMode = useRef<SidebarProjectGroupingMode>(
    readLastEnabledProjectGroupingMode(),
  );
  return (
    <OptionRow
      {...searchableSetting("project-grouping")}
      resetAction={
        settings.sidebarProjectGroupingMode !==
        DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode ? (
          <SettingResetButton
            label="project grouping"
            onClick={() =>
              updateSettings({
                sidebarProjectGroupingMode: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={isProjectGroupingEnabled(settings.sidebarProjectGroupingMode)}
          onCheckedChange={(checked) => {
            if (!checked && settings.sidebarProjectGroupingMode !== "separate") {
              lastEnabledProjectGroupingMode.current = settings.sidebarProjectGroupingMode;
              rememberEnabledProjectGroupingMode(settings.sidebarProjectGroupingMode);
            }
            updateSettings({
              sidebarProjectGroupingMode: projectGroupingModeFromToggle(
                checked,
                lastEnabledProjectGroupingMode.current,
              ),
            });
          }}
          aria-label="Project grouping"
        />
      }
    />
  );
}

function PrivacyModeRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("privacy-mode")}
      resetAction={
        settings.privacyModeEnabled !== DEFAULT_UNIFIED_SETTINGS.privacyModeEnabled ? (
          <SettingResetButton
            label="privacy mode"
            onClick={() =>
              updateSettings({
                privacyModeEnabled: DEFAULT_UNIFIED_SETTINGS.privacyModeEnabled,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.privacyModeEnabled}
          onCheckedChange={(checked) => updateSettings({ privacyModeEnabled: checked })}
          aria-label="Privacy mode"
        />
      }
    />
  );
}

function EnvironmentIdentificationRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("environment-identification")}
      resetAction={
        settings.environmentIdentificationMode === "none" ? (
          <SettingResetButton
            label="environment identification"
            onClick={() =>
              updateSettings({
                environmentIdentificationMode: DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.environmentIdentificationMode !== "none"}
          onCheckedChange={(checked) =>
            updateSettings({ environmentIdentificationMode: checked ? "pill" : "none" })
          }
          aria-label="Environment identification"
        />
      }
    />
  );
}

function CustomFrontendRow() {
  // Switching frontends reloads the window, so one read per mount cannot go stale.
  const [isCustom] = useState(() => window.hostBridge?.isCustomFrontend?.() === true);
  const bridge = window.hostBridge;
  if (!canChooseCustomFrontend() || !bridge?.chooseCustomFrontend) return null;
  const { chooseCustomFrontend, restoreBundledFrontend } = bridge;
  return (
    <OptionRow
      {...searchableSetting("custom-frontend")}
      control={
        <div className="flex w-full gap-2 sm:w-auto">
          {isCustom && restoreBundledFrontend ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void restoreBundledFrontend()}
            >
              Use bundled
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void chooseCustomFrontend()}
          >
            Choose…
          </Button>
        </div>
      }
    />
  );
}

/** Restores every device preference at once; the confirmation names what will change. */
function RestoreDefaultsRow() {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore();
  return (
    <OptionRow
      title="Restore device defaults"
      control={
        <Button
          size="xs"
          variant="outline"
          aria-label="Restore defaults"
          disabled={changedSettingLabels.length === 0}
          onClick={() => void restoreDefaults()}
        >
          Restore
        </Button>
      }
    />
  );
}

export function WindowSection() {
  return (
    <TabSection id="window">
      <LanguageRow />
      <TimeFormatRow />
      <QuitShortcutSetting />
      <KeepInTraySetting />
      <ProjectGroupingRow />
      <ProjectOrderRow />
      <PrivacyModeRow />
      <EnvironmentIdentificationRow />
      <MoreRows
        targetIds={[
          "unpin-confirmation",
          "archive-confirmation",
          "delete-confirmation",
          "custom-frontend",
        ]}
      >
        <UnpinConfirmationRow />
        <ArchiveConfirmationRow />
        <DeleteConfirmationRow />
        <CustomFrontendRow />
        <RestoreDefaultsRow />
      </MoreRows>
      <LinkRow label="About" to="/settings/about" />
      <LinkRow id="diagnostics" label="Diagnostics" to="/settings/diagnostics" />
    </TabSection>
  );
}
