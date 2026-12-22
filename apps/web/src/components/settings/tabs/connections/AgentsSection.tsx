import { ProviderSettingsPanel } from "../../ProviderSettingsPanel";
import { useSettingsScope } from "../../SettingsScopeContext";
import { SettingsGroup } from "../../SettingsGroup";
import { SettingsRow, SettingsRowLayoutContext } from "../../settingsLayout";
import { TabSection } from "../../shell/TabSection";
import { ProviderAutoUpdateRow, ProviderUpdateChecksRow } from "./AgentUpdateRows";

export function AgentsSection() {
  const { environment, scope } = useSettingsScope();
  return (
    <TabSection id="agents" plain>
      {/* The provider list draws its own cards, with full rows. */}
      <SettingsRowLayoutContext value="stacked">
        {environment ? (
          <ProviderSettingsPanel environmentId={environment.environmentId} scoped embedded />
        ) : (
          <SettingsGroup>
            <SettingsRow
              title={
                scope.kind === "environment"
                  ? `Reconnect ${scope.label} to set up its providers.`
                  : "Connect an environment to set up its providers."
              }
            />
          </SettingsGroup>
        )}
      </SettingsRowLayoutContext>
      <SettingsGroup className="rounded-(--r-group) border-(--card-edge)">
        <ProviderUpdateChecksRow />
        <ProviderAutoUpdateRow />
      </SettingsGroup>
    </TabSection>
  );
}
