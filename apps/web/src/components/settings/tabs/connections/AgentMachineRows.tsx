import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
} from "@houston-app/contracts";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@houston-app/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";

import { useT } from "../../../../i18n/useT";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
} from "../../../../hooks/useSettings";
import { cn } from "../../../../lib/utils";
import { useEnvironmentScope } from "../../../../state/session";
import { Button } from "../../../ui/button";
import { IntervalSecondsField } from "../../IntervalSecondsField";
import { providerClients } from "../../providerDriverMeta";
import { searchableSetting } from "../../settingsSearch";
import {
  backgroundActivityOverrideSettings,
  durationToSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
} from "../../SettingsPanels.logic";
import { PolicyTooltip, SettingResetButton, SettingsRow } from "../../settingsLayout";
import { UsageProviderSettings } from "../../UsageProviderSettings";
import type { Machine } from "./useMachines";

/** The provider settings each machine holds for itself. */
export function AgentMachineRows({
  machine,
  named,
  anchor,
}: {
  readonly machine: Machine;
  readonly named: boolean;
  readonly anchor: boolean;
}) {
  const t = useT();
  const { environmentId, label } = machine;
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const resolved = resolveServerBackgroundActivitySettings(settings);
  const seconds = durationToSeconds(resolved.providerHealthRefreshInterval);
  const defaultSeconds = durationToSeconds(
    getBackgroundActivityPresetSettings(resolved.profile).providerHealthRefreshInterval,
  );
  const title = t(searchableSetting("provider-health-check-interval").title);
  const namedTitle = named ? t("{title} on {machine}", { title, machine: label }) : title;
  const fieldLabel = named
    ? t("provider health check interval on {machine}", { machine: label })
    : t("provider health check interval");

  return (
    <>
      <SettingsRow
        {...(anchor ? { id: searchableSetting("provider-health-check-interval").id } : {})}
        title={
          <span className="inline-flex items-center gap-1.5">
            {namedTitle}
            <PolicyTooltip label={t("Background policy details")}>
              {t(
                "How often provider status, versions and models are refreshed in the background. Set to 0 to disable. The shared Background activity policy still decides whether a probe may run.",
              )}
            </PolicyTooltip>
          </span>
        }
        resetAction={
          seconds !== defaultSeconds && canWrite ? (
            <SettingResetButton
              label={fieldLabel}
              onClick={() =>
                updateSettings(
                  backgroundActivityOverrideSettings(settings.backgroundActivity, resolved, {
                    providerHealthRefreshInterval: undefined,
                  }),
                )
              }
            />
          ) : null
        }
        control={
          <div
            inert={!canWrite}
            aria-disabled={!canWrite || undefined}
            className={cn("flex shrink-0 items-center gap-2", !canWrite && "opacity-50")}
          >
            <IntervalSecondsField
              label={fieldLabel}
              value={seconds}
              min={0}
              step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
              onCommit={(next, options) =>
                updateSettings(
                  backgroundActivityOverrideSettings(settings.backgroundActivity, resolved, {
                    providerHealthRefreshInterval: Duration.seconds(next),
                  }),
                  options,
                )
              }
            />
            <span className="text-xs text-muted-foreground">{t("seconds")}</span>
          </div>
        }
      />
      <UsageProviderSettings
        environmentId={environmentId}
        environmentLabel={label}
        sources={settings.usageLimitSources}
        cursorKeychainUsageEnabled={settings.cursorKeychainUsageEnabled}
        readOnly={!canManageProviders}
        anchor={anchor}
        {...(named ? { machineName: label } : {})}
      />
    </>
  );
}

/** A provider found installed on a machine that Houston has left off. */
export function AgentSuggestions({ machine }: { readonly machine: Machine }) {
  const t = useT();
  const { environmentId, label: machineName } = machine;
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const suggestions = Object.values(settings.localAgentSuggestions ?? {}).filter(
    (suggestion) =>
      suggestion.status === "suggested" &&
      !(defaultInstanceIdForDriver(suggestion.driver) in settings.providerInstances) &&
      providerClients.get(suggestion.driver) !== undefined,
  );

  return suggestions.map((suggestion) => {
    const label =
      providerClients.get(suggestion.driver)?.label ??
      PROVIDER_DISPLAY_NAMES[suggestion.driver] ??
      String(suggestion.driver);
    return (
      <SettingsRow
        key={`${environmentId}:${suggestion.driver}`}
        title={t("{agent} was found on {machine}. Turn it on?", {
          agent: label,
          machine: machineName,
        })}
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage}
              onClick={() =>
                void persist(
                  {
                    operation: "upsert",
                    instanceId: defaultInstanceIdForDriver(suggestion.driver),
                    instance: { driver: suggestion.driver, enabled: true },
                  },
                  {
                    localAgentSuggestions: {
                      [suggestion.driver]: { ...suggestion, status: "enabled" },
                    },
                  },
                )
              }
            >
              {t("Turn on")}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!canManage}
              onClick={() =>
                updateSettings({
                  localAgentSuggestions: {
                    [suggestion.driver]: { ...suggestion, status: "dismissed" },
                  },
                })
              }
            >
              {t("Dismiss")}
            </Button>
          </div>
        }
      />
    );
  });
}
