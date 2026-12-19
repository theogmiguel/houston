import type { ServerProvider } from "@houston-app/contracts";

import { RelativeTime } from "../RelativeTime";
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
      description={
        <>
          {presentation.description}
          {presentation.checked && state ? (
            <span className="block">
              Checked <RelativeTime timestamp={state.checkedAt} />
              {presentation.result ? ` · ${presentation.result}` : null}
            </span>
          ) : null}
          {presentation.failure ? (
            <span className="mt-1 block font-mono text-xs text-destructive">
              {presentation.failure.command ? `$ ${presentation.failure.command}` : null}
              {presentation.failure.exitCode !== null
                ? ` (exit ${presentation.failure.exitCode})`
                : null}
              {presentation.failure.stderrTail ? (
                <span className="block whitespace-pre-wrap break-words">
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
          aria-label="Update automatically"
        />
      }
    />
  );
}
