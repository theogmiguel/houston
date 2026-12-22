import { ProviderDriverKind, type EnvironmentId } from "@houston-app/contracts";
import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings } from "../../../hooks/useSettings";
import { useT } from "../../../i18n/useT";
import { useOpenProviderInstanceId } from "../openProviderInstance";
import { providerClients } from "../providerDriverMeta";
import { useOptionalSettingsScope } from "../SettingsScopeContext";
import {
  normalizeSettingsPathname,
  SETTINGS_INNER_SCREENS,
  SETTINGS_TABS,
  settingsSectionDomId,
} from "./sections";

function ProviderInstanceLabel({
  environmentId,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string;
}) {
  const instance = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances?.[instanceId as never],
  );
  return <>{instance?.displayName?.trim() || driverLabel(instance?.driver, instanceId)}</>;
}

// A default instance has no saved entry; its id is its driver kind.
const driverLabel = (driver: ProviderDriverKind | undefined, instanceId: string) =>
  providerClients.get(driver ?? ProviderDriverKind.make(instanceId))?.label ?? instanceId;

/** The back row of a page one level below a tab: the tab's name and the screen's title. */
export function InnerScreenBar({ action }: { readonly action?: ReactNode }) {
  const t = useT();
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const instanceId = useOpenProviderInstanceId();
  const environmentId = useOptionalSettingsScope()?.environment?.environmentId;
  const screen = SETTINGS_INNER_SCREENS[pathname];
  const tab = SETTINGS_TABS.find((candidate) => candidate.value === screen?.tab);
  if (!screen || !tab) return null;

  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      <Link
        to={tab.to}
        hash={settingsSectionDomId(screen.section)}
        state={{ settingsTargetHighlight: false }}
        className="flex shrink-0 items-center gap-1.5 rounded-sm text-body text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-phone:min-h-11"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        {t(tab.label)}
      </Link>
      <div className="flex min-h-7 w-full min-w-0 items-center gap-4">
        <h2 className="min-w-0 truncate text-lg font-semibold">
          {instanceId === undefined ? (
            t(screen.title)
          ) : environmentId === undefined ? (
            driverLabel(undefined, instanceId)
          ) : (
            <ProviderInstanceLabel environmentId={environmentId} instanceId={instanceId} />
          )}
        </h2>
        {action ? <div className="ms-auto shrink-0">{action}</div> : null}
      </div>
    </div>
  );
}
