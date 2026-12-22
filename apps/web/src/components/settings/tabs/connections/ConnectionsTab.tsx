import { SettingsPageContainer } from "../../settingsLayout";
import { AgentsSection } from "./AgentsSection";
import { LocalModelsSection, ScreenSections, ToolsSection } from "./LinkSections";

export function ConnectionsTab() {
  return (
    <SettingsPageContainer>
      <AgentsSection />
      <ToolsSection />
      <LocalModelsSection />
      <ScreenSections />
    </SettingsPageContainer>
  );
}
