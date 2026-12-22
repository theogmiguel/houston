import { SettingsPageContainer } from "../../settingsLayout";
import { AutomationsSection } from "./AutomationsSection";
import { CleanupSection } from "./CleanupSection";
import { CommitsSection } from "./CommitsSection";
import { NewThreadsSection } from "./NewThreadsSection";
import { NotificationsSection } from "./NotificationsSection";
import { WhileRunningSection } from "./WhileRunningSection";

export function ThreadsTab() {
  return (
    <SettingsPageContainer
      searchTargetFallbacks={{
        "text-generation": "settings-section-commits-and-merging",
        "stopped-threads": "settings-section-while-running",
        load: "settings-section-while-running",
        "usage-limits": "settings-section-while-running",
        "auto-settle": "settings-section-cleanup",
        "source-control-defaults": "settings-section-commits-and-merging",
        "browser-agent-access": "agent-browser-access",
      }}
    >
      <NewThreadsSection />
      <WhileRunningSection />
      <NotificationsSection />
      <CommitsSection />
      <CleanupSection />
      <AutomationsSection />
    </SettingsPageContainer>
  );
}
