import { useCloseAppModal } from "../../../sidebar/mainAppLocation";
import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import { useT } from "../../../../i18n/useT";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { Button } from "../../../ui/button";
import { Switch } from "../../../ui/switch";
import { SettingResetButton } from "../../settingsLayout";
import { searchableSetting } from "../../settingsSearch";
import { ThemeAppearanceTiles } from "../../ThemeAppearanceTiles";
import { themeChoiceName, useSelectedThemes } from "../../themeChoices";
import { useThemeDockStore } from "../../themeDockStore";
import { CodeFontRow, InterfaceFontRow } from "../../TypographySettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";

/** Names the theme in use, both of them when light and dark differ. */
export function ThemeLinkRow() {
  const t = useT();
  const selected = useSelectedThemes();
  const light = themeChoiceName(selected.light);
  const dark = themeChoiceName(selected.dark);
  return (
    <LinkRow
      id={searchableSetting("theme").id}
      label="Theme"
      value={light === dark ? light : t("{light} light, {dark} dark", { light, dark })}
      to="/settings/theme"
    />
  );
}

export function AnimationsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("animations")}
      control={
        <Switch
          checked={settings.animationsEnabled}
          onCheckedChange={(animationsEnabled) => updateSettings({ animationsEnabled })}
          aria-label={t("Animations")}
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

/** Leaves Settings and docks the theme panel beside the threads. */
export function EditOnScreenButton() {
  const t = useT();
  const closeAppModal = useCloseAppModal();
  const openDock = useThemeDockStore((store) => store.openDock);
  return (
    <Button size="compact" variant="outline" onClick={() => void closeAppModal().then(openDock)}>
      {t("Edit on screen")}
    </Button>
  );
}

export function LookSection() {
  const t = useT();
  return (
    <TabSection id="look" headerAction={<EditOnScreenButton />}>
      <ThemeAppearanceTiles />
      <ThemeLinkRow />
      <InterfaceFontRow />
      <CodeFontRow />
      <AnimationsRow />
      <LinkRow label="More" value={t("Fonts, chat, sidebar")} to="/settings/appearance" />
    </TabSection>
  );
}
