import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import { useTheme } from "../../../../hooks/useTheme";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { Switch } from "../../../ui/switch";
import { SettingResetButton, useSettingsSearchTarget } from "../../settingsLayout";
import { searchableSetting } from "../../settingsSearch";
import { useCustomThemes } from "../../../../hooks/useCustomThemes";
import { themeLibraryCount, ThemeLibrary } from "../../ThemeSettings";
import { useEnvironmentThemeDefinitions } from "../../../../hooks/useEnvironmentTheme";
import { CodeFontRow, InterfaceFontRow } from "../../TypographySettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";

/** Light, dark or the system's, as the tiles the theme library draws. */
function ColorSchemeRow() {
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const customThemes = useCustomThemes();
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(searchableSetting("color-scheme").id);
  return (
    <div
      ref={targetRef}
      id={searchableSetting("color-scheme").id}
      tabIndex={-1}
      className="px-4 py-3 outline-none"
    >
      <ThemeLibrary
        appearanceMode={appearanceMode}
        customThemes={customThemes}
        initialAppearance={resolvedTheme}
        refreshTheme={refreshTheme}
        isImportOpen={false}
        setAppearanceMode={setAppearanceMode}
        setTheme={setTheme}
        setThemeHalf={setThemeHalf}
        theme={theme}
        themeHalves={themeHalves}
        onImportOpenChange={() => undefined}
        view="tiles"
      />
    </div>
  );
}

function ThemeLinkRow() {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  return (
    <LinkRow
      id={searchableSetting("theme").id}
      label="Theme"
      value={`${themeLibraryCount(customThemes, environmentThemes)} themes`}
      to="/settings/theme"
    />
  );
}

function AnimationsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("animations")}
      control={
        <Switch
          checked={settings.animationsEnabled}
          onCheckedChange={(animationsEnabled) => updateSettings({ animationsEnabled })}
          aria-label="Animations"
        />
      }
      resetAction={
        settings.animationsEnabled !== DEFAULT_UNIFIED_SETTINGS.animationsEnabled ? (
          <SettingResetButton
            label="animations"
            onClick={() =>
              updateSettings({
                animationsEnabled: DEFAULT_UNIFIED_SETTINGS.animationsEnabled,
              })
            }
          />
        ) : null
      }
    />
  );
}

export function LookSection() {
  return (
    <TabSection id="look">
      <ColorSchemeRow />
      <ThemeLinkRow />
      <InterfaceFontRow />
      <CodeFontRow />
      <AnimationsRow />
      <LinkRow label="More: chat, sidebar, fonts" to="/settings/appearance" />
    </TabSection>
  );
}
