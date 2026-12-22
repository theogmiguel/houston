import { useT } from "../../../../i18n/useT";
import { searchableSetting } from "../../settingsSearch";
import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { ScopedSwitch } from "../../ScopedSwitch";
import { isAutoUpdateAllLocked } from "../../ProviderAutoUpdateRow.logic";
import { SettingResetButton } from "../../settingsLayout";
import { OptionRow } from "../../shell/OptionRow";

export function ProviderUpdateChecksRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      settingKeys={["enableProviderUpdateChecks"]}
      {...searchableSetting("provider-update-checks")}
      resetAction={
        settings.enableProviderUpdateChecks !==
        DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks ? (
          <SettingResetButton
            label="provider update checks"
            onClick={() =>
              updateSettings({
                enableProviderUpdateChecks: DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["enableProviderUpdateChecks"]}
          checked={settings.enableProviderUpdateChecks}
          onCheckedChange={(checked) =>
            updateSettings({ enableProviderUpdateChecks: Boolean(checked) })
          }
          aria-label={t("Check provider versions")}
        />
      }
    />
  );
}

export function ProviderAutoUpdateRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      settingKeys={["autoUpdateProviders"]}
      {...searchableSetting("provider-auto-update")}
      resetAction={
        settings.autoUpdateProviders !== DEFAULT_UNIFIED_SETTINGS.autoUpdateProviders ? (
          <SettingResetButton
            label="automatic provider updates"
            onClick={() =>
              updateSettings({
                autoUpdateProviders: DEFAULT_UNIFIED_SETTINGS.autoUpdateProviders,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["autoUpdateProviders"]}
          checked={settings.autoUpdateProviders}
          disabled={isAutoUpdateAllLocked(settings)}
          onCheckedChange={(checked) => updateSettings({ autoUpdateProviders: Boolean(checked) })}
          aria-label={t("Update provider CLIs automatically")}
        />
      }
    />
  );
}
