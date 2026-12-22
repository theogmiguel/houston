import { searchableSetting } from "../../settingsSearch";
import { NotificationSettings } from "../../NotificationSettings";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { Switch } from "../../../ui/switch";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";

function InAppNotificationsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("in-app-notifications")}
      control={
        <Switch
          checked={settings.inAppNotificationsEnabled}
          onCheckedChange={(checked) => updateSettings({ inAppNotificationsEnabled: checked })}
          aria-label="In-app notifications"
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
