import { SettingsPageContainer } from "../../settingsLayout";
import { WindowSection } from "./WindowSection";
import { LookSection } from "./LookSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { TerminalSection } from "./TerminalSection";
import { WritingSection } from "./WritingSection";
import { DiffsSection } from "./DiffsSection";
import { BrowserSection } from "./BrowserSection";
import { LabsSection } from "./LabsSection";

export function AppTab() {
  return (
    <SettingsPageContainer
      searchTargetFallbacks={{
        appearance: "settings-section-look",
        "legacy-features": "settings-section-labs",
        "browser-links": "settings-section-browser",
        "browser-recordings": "settings-section-browser",
        "quick-composer": "quick-composer-shortcut",
      }}
    >
      <WindowSection />
      <LookSection />
      <ShortcutsSection />
      <TerminalSection />
      <WritingSection />
      <DiffsSection />
      <BrowserSection />
      <LabsSection />
    </SettingsPageContainer>
  );
}
