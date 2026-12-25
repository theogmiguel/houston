import type { ServerProvider } from "@houston-app/contracts";

import { useT } from "../../i18n/useT";
import { RelativeTime } from "../RelativeTime";
import {
  PROVIDER_UPDATE_FAILURE_CLS,
  PROVIDER_UPDATE_FAILURE_TAIL_CLS,
} from "../ui/provider-update-recipes";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { describeAutoUpdate } from "./ProviderAutoUpdateRow.logic";

export function ProviderAutoUpdateRow({
  liveProvider,
  instanceEnabled,
  allProviders,
  updateChecks,
  readOnly,
  onChange,
}: {
  readonly liveProvider: ServerProvider | undefined;
  readonly instanceEnabled: boolean;
  readonly allProviders: boolean;
  readonly updateChecks: boolean;
  readonly readOnly: boolean;
  readonly onChange: (enabled: boolean) => void;
}) {
  const t = useT();
  const presentation = describeAutoUpdate({
    refusal: liveProvider?.versionAdvisory?.autoUpdateRefusal,
    allProviders,
    instanceEnabled,
    updateChecks,
    state: liveProvider?.autoUpdate,
  });
  const state = liveProvider?.autoUpdate;
  return (
    <SettingsRow
      title="Update automatically"
      status={
        <>
          {presentation.lock ? t(presentation.description) : null}
          {presentation.checked && state ? (
            <span className="block">
              {t("Checked {when}").split("{when}")[0]}
              <RelativeTime timestamp={state.checkedAt} />
              {t("Checked {when}").split("{when}")[1]}
              {presentation.result ? ` · ${presentation.result}` : null}
            </span>
          ) : null}
          {presentation.failure ? (
            <span className={PROVIDER_UPDATE_FAILURE_CLS}>
              {presentation.failure.command ? `$ ${presentation.failure.command}` : null}
              {presentation.failure.exitCode !== null
                ? ` (exit ${presentation.failure.exitCode})`
                : null}
              {presentation.failure.stderrTail ? (
                <span className={PROVIDER_UPDATE_FAILURE_TAIL_CLS}>
                  {presentation.failure.stderrTail}
                </span>
              ) : null}
            </span>
          ) : null}
        </>
      }
      control={
        <Switch
          checked={presentation.checked}
          disabled={readOnly || presentation.lock !== null}
          onCheckedChange={(checked) => onChange(Boolean(checked))}
          aria-label={t("Update automatically")}
        />
      }
    />
  );
}
