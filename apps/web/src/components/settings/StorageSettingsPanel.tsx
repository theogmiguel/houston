import { Houston1CleanupRow, Houston1ImportSection } from "./Houston1Section";
import { SettingsPageContainer } from "./settingsLayout";
import { StorageCleanupSections } from "./StorageSettings";

/** Disk use: what to delete now, how long artifacts and logs stay, and what v1 left behind. */
export function StorageSettingsPanel() {
  return (
    <SettingsPageContainer>
      <StorageCleanupSections />
      <Houston1ImportSection />
      <Houston1CleanupRow />
    </SettingsPageContainer>
  );
}
