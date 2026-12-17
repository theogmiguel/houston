import type { EnvironmentId, ProviderInstanceId } from "@houston-app/contracts";
import { FAILOVER_HANDOVER_PERCENTS, failoverTargetKey } from "@houston-app/contracts";

import { useEnvironmentProviders } from "../../state/environments";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useFailoverTargets, type FailoverTargetOption } from "../chat/failoverTargets";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const NO_FALLBACK = "none";

/** The Labs switch; shown whenever the environment's settings carry the block, even while off. */
export function FailoverLabsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  // A server without the block cannot act on the switch, so it is not offered.
  if (settings.failover === undefined) return null;
  return (
    <SettingsRow
      serverScoped
      id="failover-beta"
      title="Failover"
      settingKeys={["failover"]}
      description="Keep a thread working when its provider account hits a usage limit or its sign-in expires: it continues on the fallback you choose under Providers, and returns after the reset. Off, nothing switches."
      control={
        <ScopedSwitch
          settingKeys={["failover"]}
          checked={settings.failover.enabled}
          onCheckedChange={(checked) => updateSettings({ failover: { enabled: Boolean(checked) } })}
          aria-label="Failover"
        />
      }
    />
  );
}

function TargetLabel({ option }: { readonly option: FailoverTargetOption }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ProviderInstanceIcon
        driverKind={option.entry.driverKind}
        displayName={option.entry.displayName}
        accentColor={option.entry.accentColor}
        showBadge={option.showBadge}
        size="compact"
      />
      <span className="min-w-0 truncate">{option.label}</span>
    </span>
  );
}

/**
 * Where this instance's threads continue at a usage limit. Shown only once Failover is on in
 * Settings ▸ Labs; a server without the settings block renders nothing.
 */
export function ProviderFailoverSection(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly readOnly: boolean;
}) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { target, scope } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const providers = providersByEnvironment.get(props.environmentId) ?? [];
  const targets = useFailoverTargets(
    props.environmentId,
    target?.projectId ?? null,
    providers,
    props.instanceId,
  );
  const block = settings.failover;
  if (block === undefined || !block.enabled) return null;
  // The policy is environment-wide; a project-scoped page cannot save it.
  const readOnly = props.readOnly || scope.kind === "project" || scope.kind === "checkout";
  const saved = block.providers[props.instanceId];
  const fallback = saved?.fallback ?? null;
  const selected = targets.find(
    (option) =>
      fallback !== null && failoverTargetKey(option.target) === failoverTargetKey(fallback),
  );
  const update = (patch: {
    readonly fallback?: typeof fallback;
    readonly handoverAtPercent?: number;
    readonly returnAfterReset?: boolean;
  }) =>
    updateSettings({
      failover: { providers: { [props.instanceId]: patch } },
    });
  const off = fallback === null;
  return (
    <FoldedSettingsSection
      id={`provider-instance-${props.instanceId}-failover`}
      title="Advanced"
      headerPlacement="inside"
      summary={selected ? `Fallback ${selected.label}` : "No fallback"}
    >
      <SettingsRow
        title="Fallback when a limit is reached"
        description={`Optional. When ${props.displayName} reaches a usage limit, its threads continue on this provider and model.`}
        control={
          <Select
            value={selected ? failoverTargetKey(selected.target) : NO_FALLBACK}
            disabled={readOnly}
            onValueChange={(value) => {
              const option = targets.find(
                (candidate) => failoverTargetKey(candidate.target) === value,
              );
              update({ fallback: option ? option.target : null });
            }}
          >
            <SelectTrigger aria-label="Fallback when a limit is reached" className="min-w-52">
              <SelectValue>{selected ? <TargetLabel option={selected} /> : "None"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {targets.map((option) => (
                <SelectItem
                  key={failoverTargetKey(option.target)}
                  value={failoverTargetKey(option.target)}
                >
                  <TargetLabel option={option} />
                </SelectItem>
              ))}
              <SelectItem value={NO_FALLBACK}>None</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Hand over early at"
        description="At this share of the usage window, the agent writes a handoff note and the thread switches before the limit stops a turn."
        control={
          <Select
            value={String(saved?.handoverAtPercent ?? 90)}
            disabled={readOnly || off}
            onValueChange={(value) => update({ handoverAtPercent: Number(value) })}
          >
            <SelectTrigger aria-label="Hand over early at" className="min-w-24">
              <SelectValue>{`${saved?.handoverAtPercent ?? 90}%`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {FAILOVER_HANDOVER_PERCENTS.map((percent) => (
                <SelectItem key={percent} value={String(percent)}>
                  {`${percent}%`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Return after the reset"
        description="The thread moves back at your next message or its next new sub-agent, never in the middle of a turn."
        control={
          <Switch
            checked={saved?.returnAfterReset ?? true}
            disabled={readOnly || off}
            onCheckedChange={(checked) => update({ returnAfterReset: Boolean(checked) })}
            aria-label="Return after the reset"
          />
        }
      />
    </FoldedSettingsSection>
  );
}
