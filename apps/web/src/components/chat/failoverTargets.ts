import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  failoverTargetKey,
  type EnvironmentId,
  type FailoverSettings,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@houston-app/contracts";

import {
  providerInstanceEntriesFor,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { getTriggerDisplayModelName } from "./providerIconUtils";

export interface FailoverTargetOption {
  readonly target: ModelSelection;
  readonly entry: ProviderInstanceEntry;
  /** "Claude B · Opus": the instance first, since two instances can offer the same model. */
  readonly label: string;
  readonly showBadge: boolean;
}

/** The environment's failover block, or undefined when its server has none (an older server). */
export function useFailoverSettings(environmentId: EnvironmentId): FailoverSettings | undefined {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return (settings ?? DEFAULT_SERVER_SETTINGS).failover;
}

/** Every enabled instance and model a thread could fall back to, in the provider list order. */
export function failoverTargetOptions(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  excludeInstanceId?: ProviderInstanceId,
): ReadonlyArray<FailoverTargetOption> {
  return entries
    .filter((entry) => entry.enabled && entry.instanceId !== excludeInstanceId)
    .flatMap((entry) =>
      entry.models.map((model) => ({
        target: { instanceId: entry.instanceId, model: model.slug },
        entry,
        label: `${entry.displayName} · ${getTriggerDisplayModelName(model, entry.driverKind)}`,
        showBadge: shouldShowInstanceBadge(entry, entries),
      })),
    );
}

/** Resolves the environment's provider list, then the fallback targets a card may offer. */
export function useFailoverTargets(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  providers: ReadonlyArray<ServerProvider>,
  excludeInstanceId?: ProviderInstanceId,
): ReadonlyArray<FailoverTargetOption> {
  const settings =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId)) ?? DEFAULT_SERVER_SETTINGS;
  return failoverTargetOptions(
    providerInstanceEntriesFor(providers, settings, projectId),
    excludeInstanceId,
  );
}

export function findFailoverTarget(
  options: ReadonlyArray<FailoverTargetOption>,
  target: ModelSelection | null | undefined,
): FailoverTargetOption | undefined {
  if (!target) return undefined;
  const key = failoverTargetKey(target);
  return options.find((option) => failoverTargetKey(option.target) === key);
}
