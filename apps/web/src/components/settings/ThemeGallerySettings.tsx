import { useState } from "react";

import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useTheme } from "../../hooks/useTheme";
import { SettingsPageContainer } from "./settingsLayout";
import { ThemeLibrary } from "./ThemeSettings";

/** Every built-in and custom theme, with create and import. */
export function ThemeGallerySettings() {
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
  const [isImportThemeOpen, setIsImportThemeOpen] = useState(false);
  return (
    <SettingsPageContainer>
      <ThemeLibrary
        appearanceMode={appearanceMode}
        customThemes={customThemes}
        initialAppearance={resolvedTheme}
        refreshTheme={refreshTheme}
        isImportOpen={isImportThemeOpen}
        setAppearanceMode={setAppearanceMode}
        setTheme={setTheme}
        setThemeHalf={setThemeHalf}
        theme={theme}
        themeHalves={themeHalves}
        onImportOpenChange={setIsImportThemeOpen}
        view="library"
      />
    </SettingsPageContainer>
  );
}
