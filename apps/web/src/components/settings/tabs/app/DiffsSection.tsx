import { useT } from "../../../../i18n/useT";
import { searchableSetting } from "../../settingsSearch";
import { DEFAULT_UNIFIED_SETTINGS, type DiffLayout } from "@houston-app/contracts/settings";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Switch } from "../../../ui/switch";
import { Toggle, ToggleGroup } from "../../../ui/toggle-group";
import { SettingResetButton } from "../../settingsLayout";
import { PullRequestLinksOpenInAppSetting } from "../../IntegrationsSettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { MoreRows } from "../../shell/MoreRows";

const DIFF_LAYOUT_LABELS: Record<DiffLayout, string> = {
  stacked: "Stacked",
  split: "Side by side",
};

function DiffLayoutRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("diff-layout")}
      resetAction={
        settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout ? (
          <SettingResetButton
            label="diff layout"
            onClick={() => updateSettings({ diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout })}
          />
        ) : null
      }
      control={
        <Select
          value={settings.diffLayout}
          onValueChange={(value) => {
            if (value === "stacked" || value === "split") updateSettings({ diffLayout: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={t("Diff layout")}>
            <SelectValue>{t(DIFF_LAYOUT_LABELS[settings.diffLayout])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="stacked">
              {t(DIFF_LAYOUT_LABELS.stacked)}
            </SelectItem>
            <SelectItem hideIndicator value="split">
              {t(DIFF_LAYOUT_LABELS.split)}
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}

function HideWhitespaceRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("hide-whitespace-changes")}
      resetAction={
        settings.diffIgnoreWhitespace !== DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace ? (
          <SettingResetButton
            label="diff whitespace changes"
            onClick={() =>
              updateSettings({
                diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.diffIgnoreWhitespace}
          onCheckedChange={(checked) => updateSettings({ diffIgnoreWhitespace: Boolean(checked) })}
          aria-label={t("Hide whitespace changes by default")}
        />
      }
    />
  );
}

function DiffFileStateRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("default-diff-file-state")}
      resetAction={
        settings.diffFilesCollapsed !== DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed ? (
          <SettingResetButton
            label="default diff file state"
            onClick={() =>
              updateSettings({
                diffFilesCollapsed: DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
              })
            }
          />
        ) : null
      }
      control={
        <ToggleGroup
          aria-label={t("Default diff file state")}
          variant="segmented"
          value={[settings.diffFilesCollapsed ? "collapsed" : "expanded"]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "expanded" || value === "collapsed") {
              updateSettings({ diffFilesCollapsed: value === "collapsed" });
            }
          }}
        >
          <Toggle value="expanded">{t("Expanded")}</Toggle>
          <Toggle value="collapsed">{t("Collapsed")}</Toggle>
        </ToggleGroup>
      }
    />
  );
}

function ProactivePanelsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("proactive-panels")}
      resetAction={
        settings.proactivePanelsEnabled !== DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled ? (
          <SettingResetButton
            label="proactive panels"
            onClick={() =>
              updateSettings({
                proactivePanelsEnabled: DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.proactivePanelsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ proactivePanelsEnabled: Boolean(checked) })
          }
          aria-label={t("Open pull requests and changes panels proactively")}
        />
      }
    />
  );
}

function DiffColorsSettingsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("diff-color-scheme")}
      resetAction={
        settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme ? (
          <SettingResetButton
            label="diff colors"
            onClick={() =>
              updateSettings({ diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme })
            }
          />
        ) : null
      }
      control={
        <div className="w-full sm:w-40">
          <Select
            value={settings.diffColorScheme}
            onValueChange={(value) => {
              if (value === "red-green" || value === "blue-orange")
                updateSettings({ diffColorScheme: value });
            }}
          >
            <SelectTrigger
              size="xs"
              variant="ghost"
              className="w-auto min-w-0 max-phone:min-w-11 max-phone:justify-center"
              aria-label={t("Diff colors")}
              icon={<span aria-hidden="true" />}
            >
              <span
                aria-hidden="true"
                className={
                  settings.diffColorScheme === "blue-orange"
                    ? "flex shrink-0 flex-row-reverse gap-1"
                    : "flex shrink-0 gap-1"
                }
              >
                <span className="size-2 rounded-full bg-diff-deletion" />
                <span className="size-2 rounded-full bg-diff-addition" />
              </span>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="red-green">{t("Red & green (default)")}</SelectItem>
              <SelectItem value="blue-orange">{t("Blue & orange")}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}

export function DiffsSection() {
  return (
    <TabSection id="diffs">
      <DiffLayoutRow />
      <HideWhitespaceRow />
      <MoreRows
        targetIds={[
          "diff-color-scheme",
          "default-diff-file-state",
          "proactive-panels",
          "pull-request-links-open-in-app",
        ]}
      >
        <DiffColorsSettingsRow />
        <DiffFileStateRow />
        <ProactivePanelsRow />
        <PullRequestLinksOpenInAppSetting />
      </MoreRows>
    </TabSection>
  );
}
