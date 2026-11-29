import { useBots } from "../../../state/bots";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { useScopedSettings, useUpdateScopedSettings } from "../useScopedSettings";
import { SettingsRow } from "../settingsLayout";
import { searchableSetting } from "../settingsSearch";
import { ScopedSwitch } from "../ScopedSwitch";

export function BotsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentId = usePrimaryEnvironmentId();
  const bots = useBots(environmentId);
  const stopping = bots.data?.stopping ?? 0;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("labs-bots")}
      settingKeys={["botsEnabled"]}
      description={
        <>
          Give Houston named agents with standing instructions, ask them from the quick composer,
          and see how their runs ended. Off, no bot surface or request is available. A bot needs a
          Claude account.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["botsEnabled"]}
          checked={settings.botsEnabled}
          onCheckedChange={(checked) => updateSettings({ botsEnabled: Boolean(checked) })}
          aria-label="Bots"
        />
      }
    >
      {stopping > 0 ? (
        <p className="text-xs text-muted-foreground" role="status">
          Stopping {stopping} bot run{stopping === 1 ? "" : "s"}
        </p>
      ) : null}
    </SettingsRow>
  );
}
