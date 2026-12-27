import type { ComponentType } from "react";

import { SaveFailuresContext, useSaveFailureStore } from "../../saveFailures";
import { SettingsPageContainer } from "../../settingsLayout";
import { useSettingsScope } from "../../SettingsScopeContext";
import type { SettingsSectionId } from "../../shell/sections";
import { useSettingsSection } from "../../shell/useSettingsSection";
import { useScopedSettings } from "../../useScopedSettings";
import { AutomationsSection } from "./AutomationsSection";
import { CleanupSection } from "./CleanupSection";
import { CommitsSection } from "./CommitsSection";
import { NewThreadsSection } from "./NewThreadsSection";
import { NotificationsSection } from "./NotificationsSection";
import { WhileRunningSection } from "./WhileRunningSection";

const SECTIONS: Partial<Record<SettingsSectionId, ComponentType>> = {
  "new-threads": NewThreadsSection,
  "while-running": WhileRunningSection,
  notifications: NotificationsSection,
  "commits-and-merging": CommitsSection,
  cleanup: CleanupSection,
  automations: AutomationsSection,
};

/** The page of one Threads section. */
export function ThreadsTab() {
  const Section = SECTIONS[useSettingsSection()?.id ?? "new-threads"] ?? NewThreadsSection;
  const { search, target } = useSettingsScope();
  const failures = useSaveFailureStore(JSON.stringify(search));
  const envMode = useScopedSettings((settings) => settings.defaultThreadEnvMode);
  // The branch a worktree starts from is listed only while new threads get one.
  const hasWorktreeStart = target === null || envMode === "worktree" || envMode === null;
  return (
    <SettingsPageContainer
      searchTargetFallbacks={{
        ...(hasWorktreeStart ? {} : { "start-from-origin": "new-threads" }),
        "text-generation": "settings-section-commits-and-merging",
        "stopped-threads": "settings-section-while-running",
        load: "settings-section-while-running",
        "usage-limits": "settings-section-while-running",
        "auto-settle": "settings-section-cleanup",
        "source-control-defaults": "settings-section-commits-and-merging",
        "browser-agent-access": "agent-browser-access",
      }}
    >
      <SaveFailuresContext value={failures}>
        <Section />
      </SaveFailuresContext>
    </SettingsPageContainer>
  );
}
