import { waitingNotificationMode } from "../../../../threadNotifications";
import { searchableSetting } from "../../settingsSearch";
import { NotificationSettings } from "../../NotificationSettings";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { ToggleValue } from "./ValueSelect";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";

function InAppNotificationsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("in-app-notifications")}
      control={
        <ToggleValue
          label="While Houston has focus"
          labels={["In-app notice", "Show nothing"]}
          checked={settings.inAppNotificationsEnabled}
          onChange={(checked) =>
            updateSettings({
              inAppNotificationsEnabled: checked,
              // An unset waiting mode reads this key, so keep what it means before changing it.
              waitingNotificationMode: waitingNotificationMode(settings),
            })
          }
        />
      }
    />
  );
}

export function NotificationsSection() {
  return (
    <TabSection id="notifications">
      <NotificationSettings />
      <InAppNotificationsRow />
    </TabSection>
  );
}
