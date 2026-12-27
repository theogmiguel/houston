import type { ComponentType } from "react";

import { SettingsPageContainer } from "../../settingsLayout";
import type { SettingsSectionId } from "../../shell/sections";
import { useSettingsSection } from "../../shell/useSettingsSection";
import { WindowSection } from "./WindowSection";
import { EditOnScreenButton, LookSection } from "./LookSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { TerminalSection } from "./TerminalSection";
import { WritingSection } from "./WritingSection";
import { DiffsSection } from "./DiffsSection";
import { BrowserSection } from "./BrowserSection";
import { LabsSection } from "./LabsSection";

const SECTIONS: Partial<Record<SettingsSectionId, ComponentType>> = {
  window: WindowSection,
  look: LookSection,
  shortcuts: ShortcutsSection,
  terminal: TerminalSection,
  writing: WritingSection,
  diffs: DiffsSection,
  browser: BrowserSection,
  labs: LabsSection,
};

/** The page of one App section. */
export function AppTab() {
  const id = useSettingsSection()?.id ?? "window";
  const Section = SECTIONS[id] ?? WindowSection;
  return (
    <SettingsPageContainer
      headerAction={id === "look" ? <EditOnScreenButton /> : undefined}
      searchTargetFallbacks={{
        appearance: "settings-section-look",
        "legacy-features": "settings-section-labs",
        "browser-links": "settings-section-browser",
        "browser-recordings": "settings-section-browser",
        "quick-composer": "quick-composer-shortcut",
      }}
    >
      <Section />
    </SettingsPageContainer>
  );
}
