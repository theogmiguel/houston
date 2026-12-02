import { ProviderDriverKind, type EnvironmentId } from "@houston-app/contracts";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useT } from "../../i18n/useT";
import { useIsPhone } from "../../mobile/usePhone";
import { Button } from "../ui/button";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { providerClients } from "./providerDriverMeta";
import { useOpenProviderInstanceId } from "./openProviderInstance";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SETTINGS_SECTION_LABELS } from "./settingsSearch";

const SETTINGS_BREADCRUMB_LABELS: Readonly<Record<string, string>> = {
  ...SETTINGS_SECTION_LABELS,
  "/settings/diagnostics": "Diagnostics",
  "/settings/open-source-licenses": "Open source licenses",
};

const TRAILING_SLASHES = /\/+$/;

function settingsBreadcrumbLabel(pathname: string): string | null {
  const normalizedPathname = pathname.replace(TRAILING_SLASHES, "") || "/";
  return SETTINGS_BREADCRUMB_LABELS[normalizedPathname] ?? null;
}

const withoutInstanceId = (search: Record<string, unknown>) => {
  const { instanceId: _instanceId, ...rest } = search;
  return rest;
};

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

export function SettingsBreadcrumb({ pathname }: { pathname: string }) {
  const t = useT();
  const isPhone = useIsPhone();
  const sectionLabel = settingsBreadcrumbLabel(pathname);
  const providerInstanceId = useOpenProviderInstanceId();
  const environmentId = useOptionalSettingsScope()?.environment?.environmentId;

  const crumbs: ReadonlyArray<{ readonly key: string; readonly node: ReactNode }> =
    providerInstanceId !== undefined
      ? [
          { key: "settings", node: t("Settings") },
          {
            key: "providers",
            node: (
              <Link
                to="/settings/providers"
                search={withoutInstanceId as never}
                className="hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t("Providers")}
              </Link>
            ),
          },
          {
            key: "provider",
            node: (
              <span className="truncate">
                {environmentId === undefined ? (
                  driverLabel(undefined, providerInstanceId)
                ) : (
                  <ProviderInstanceLabel
                    environmentId={environmentId}
                    instanceId={providerInstanceId}
                  />
                )}
              </span>
            ),
          },
        ]
      : sectionLabel
        ? [
            { key: "settings", node: t("Settings") },
            { key: "section", node: t(sectionLabel) },
          ]
        : [{ key: "settings", node: t("Settings") }];

  const breadcrumb = (
    <WorkspaceBreadcrumb ariaLabel={t("Settings breadcrumb")}>
      {crumbs.map((crumb, index) => {
        const current = index === crumbs.length - 1;
        return (
          <Fragment key={crumb.key}>
            {index > 0 ? <WorkspaceBreadcrumbSeparator /> : null}
            <WorkspaceBreadcrumbItem
              current={current}
              className={current ? "truncate font-semibold" : "font-normal"}
            >
              {crumb.node}
            </WorkspaceBreadcrumbItem>
          </Fragment>
        );
      })}
    </WorkspaceBreadcrumb>
  );

  // The phone header already has its own Back control.
  if (providerInstanceId === undefined || isPhone) return breadcrumb;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Button
        size="icon-sm"
        variant="ghost-muted"
        className="-ms-1.5"
        aria-label={t("Back to providers")}
        render={<Link to="/settings/providers" search={withoutInstanceId as never} />}
      >
        <ChevronLeftIcon />
      </Button>
      {breadcrumb}
    </div>
  );
}
