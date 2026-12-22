import { useAtomValue } from "@effect/atom-react";
import { AuthAccessReadScope, type EnvironmentId } from "@houston-app/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";

import { useEnvironmentSettings } from "../../../../hooks/useSettings";
import { useT } from "../../../../i18n/useT";
import { authEnvironment } from "../../../../state/auth";
import { desktopNetworkAccessStateAtom } from "../../../../state/desktopNetworkAccess";
import { useEnvironmentQuery } from "../../../../state/query";
import { useEnvironmentScope } from "../../../../state/session";
import { slackEnvironment } from "../../../../state/slack";
import { SettingsGroup } from "../../SettingsGroup";
import { useSettingsSearchTarget } from "../../settingsLayout";
import { LinkRow } from "../../shell/LinkRow";
import {
  findSettingsSection,
  settingsSectionDomId,
  type SettingsSectionId,
} from "../../shell/sections";
import type { Machine } from "./useMachines";

/** A section that is only a way into another screen: one row, listed like any other section. */
function ScreenRow({
  id,
  to,
  value,
}: {
  readonly id: SettingsSectionId;
  readonly to:
    | "/settings/machines"
    | "/settings/devices"
    | "/settings/task-sources"
    | "/settings/access"
    | "/settings/secrets";
  readonly value?: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(settingsSectionDomId(id));
  const { section } = findSettingsSection(id)!;
  return (
    <div
      ref={targetRef}
      id={settingsSectionDomId(id)}
      data-settings-section={id}
      tabIndex={-1}
      className="outline-none"
    >
      <LinkRow label={section.title} icon={section.icon} to={to} value={value} />
    </div>
  );
}

const listed = (names: ReadonlyArray<string>, none: string) =>
  names.length === 0
    ? none
    : names.length > 2
      ? `${names.slice(0, 2).join(", ")} +${names.length - 2}`
      : names.join(", ");

function PrimaryValues({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const t = useT();
  const settings = useEnvironmentSettings(environmentId);
  const slack = useAtomValue(slackEnvironment.info({ environmentId, input: {} }));
  const slackInfo = AsyncResult.getOrElse(slack, () => null);
  const sources = [
    ...settings.deviceHosts,
    ...settings.easDeviceHosts,
    ...settings.simlockDeviceHosts,
  ].map((host) => host.label);
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const access = useEnvironmentQuery(
    canReadAccess ? authEnvironment.accessChanges({ environmentId, input: null }) : null,
  );
  const exposure = useEnvironmentQuery(
    window.hostBridge ? desktopNetworkAccessStateAtom : null,
  ).data;
  const paired =
    access.data?.type === "snapshot"
      ? access.data.payload.clientSessions.filter((session) => !session.current).length
      : null;
  const accessValue = [
    paired === null
      ? null
      : paired === 1
        ? t("1 paired device")
        : t("{count} paired devices", { count: paired }),
    exposure?.serverExposureState?.tailscaleServeEnabled ? t("Tailscale HTTPS on") : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <>
      <ScreenRow id="devices" to="/settings/devices" value={listed(sources, t("None"))} />
      <ScreenRow
        id="task-sources"
        to="/settings/task-sources"
        value={
          slackInfo === null
            ? undefined
            : slackInfo.team === null
              ? t("None")
              : `Slack, ${slackInfo.team}`
        }
      />
      <ScreenRow id="access" to="/settings/access" value={accessValue || undefined} />
      <ScreenRow
        id="secrets"
        to="/settings/secrets"
        value={listed(
          Object.entries(settings.secretProviders).map(
            ([id, provider]) => ("label" in provider && provider.label) || id,
          ),
          t("None"),
        )}
      />
    </>
  );
}

export function ScreenRows({ machines }: { readonly machines: ReadonlyArray<Machine> }) {
  const primary = machines.find((machine) => machine.primary && machine.state === "ready");
  return (
    <SettingsGroup className="rounded-(--r-group) border-(--card-edge)">
      <ScreenRow
        id="machines"
        to="/settings/machines"
        value={listed(
          machines.map((machine) => machine.label),
          "",
        )}
      />
      {primary ? (
        <PrimaryValues environmentId={primary.environmentId} />
      ) : (
        <>
          <ScreenRow id="devices" to="/settings/devices" />
          <ScreenRow id="task-sources" to="/settings/task-sources" />
          <ScreenRow id="access" to="/settings/access" />
          <ScreenRow id="secrets" to="/settings/secrets" />
        </>
      )}
    </SettingsGroup>
  );
}
