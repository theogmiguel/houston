import {
  ServerSettingsError,
  type ProviderInstanceId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";

/** The provider entries a settings save touches, with their fallback (null clears it). */
export function failoverPatchEntries(
  patch: ServerSettingsPatch,
): ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly hasFallback: boolean }> {
  return Object.entries(patch.failover?.providers ?? {}).map(([instanceId, entry]) => ({
    instanceId: instanceId as ProviderInstanceId,
    hasFallback: entry.fallback !== undefined,
  }));
}

/**
 * Refuses a save whose fallback is the primary's own instance. The account-duplicate clause
 * belongs to A1's guard; this check needs no provider state.
 */
export const validateFailoverSettingsPatch = Effect.fn(
  "FailoverSettings.validateFailoverSettingsPatch",
)(function* (
  settingsPath: string,
  patch: ServerSettingsPatch,
): Effect.fn.Return<void, ServerSettingsError> {
  for (const [instanceId, entry] of Object.entries(patch.failover?.providers ?? {})) {
    const fallback = entry.fallback;
    if (fallback !== undefined && fallback !== null && fallback.instanceId === instanceId) {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "validate-failover",
        providerInstanceId: instanceId,
        detail: `Fallback instance ${fallback.instanceId} is the same as the primary instance ${instanceId}. Choose another instance.`,
      });
    }
  }
});

/**
 * Stamps the entries a save touched with its time. `setAt` bounds a record-less failover
 * candidate to a run that failed after the fallback was set.
 */
export function stampFailoverSetAt(
  settings: ServerSettings,
  patch: ServerSettingsPatch,
  at: string,
): ServerSettings {
  const touched = Object.keys(patch.failover?.providers ?? {});
  if (touched.length === 0 || settings.failover === undefined) return settings;
  const providers = { ...settings.failover.providers };
  for (const instanceId of touched) {
    const entry = providers[instanceId as ProviderInstanceId];
    if (entry !== undefined) providers[instanceId as ProviderInstanceId] = { ...entry, setAt: at };
  }
  return { ...settings, failover: { ...settings.failover, providers } };
}
