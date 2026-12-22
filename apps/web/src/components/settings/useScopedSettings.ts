import { AuthSettingsWriteScope } from "@houston-app/contracts";
import { useEnvironmentsWithScope } from "../../state/session";
import {
  requiredScopesForServerSettingsPatch,
  EnvironmentAuthorizationError,
} from "@houston-app/contracts";
import { readEnvironmentScope } from "../../state/session";
import * as Cause from "effect/Cause";
import { useContext } from "react";
import { AsyncResult } from "effect/reactivity";
import {
  DEFAULT_SERVER_SETTINGS,
  type ProjectScopedServerSettingKey,
  type ServerSettings,
  type UnifiedSettings,
} from "@houston-app/contracts";

import { persistClientSettingsPatch, useMergedSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { SaveFailuresContext, settingPatchPaths } from "./saveFailures";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import {
  persistScopedSettingsPatch,
  planProjectOverridesClear,
  planProjectToolOverridePatch,
  planScopedSettingsClear,
  planScopedSettingsPatch,
  scopedSettingsAreMixed,
  scopedSettingsSource,
  type ProjectOverrideEntry,
  type ProjectToolOverrideKey,
  type ScopedSettingsPatch,
} from "./scopedSettings";

export function useScopedSettings<T = UnifiedSettings>(
  selector?: (settings: UnifiedSettings) => T,
): T {
  const { target } = useSettingsScope();
  return useMergedSettings(target?.settings ?? DEFAULT_SERVER_SETTINGS, selector);
}

export function useScopedSettingsMixed(keys: readonly (keyof ServerSettings)[]): boolean {
  const { targets } = useSettingsScope();
  return scopedSettingsAreMixed(targets, keys);
}

export function useScopedSettingSource(keys: readonly (keyof ServerSettings)[]) {
  const { targets } = useSettingsScope();
  return scopedSettingsSource(targets, keys);
}

function useRunScopedPlan() {
  const persistServer = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  return (plan: ReturnType<typeof planScopedSettingsPatch>, options?: ScopedWriteOptions) => {
    const onFailed = options?.onFailed;
    if (plan.unavailableReason) {
      if (options?.onError) options.onError(plan.unavailableReason);
      else
        toastManager.add({
          type: "warning",
          title: "Setting not saved",
          description: plan.unavailableReason,
        });
      onFailed?.();
      options?.onSettled?.();
      return;
    }
    void persistScopedSettingsPatch(
      plan,
      async (request) => {
        const missing = requiredScopesForServerSettingsPatch(request.input.patch).find(
          (scope) => !readEnvironmentScope(request.environmentId, scope),
        );
        if (missing)
          return AsyncResult.failure(
            Cause.fail(
              new EnvironmentAuthorizationError({
                requiredScope: missing,
                message: "This connection lacks permission to change these settings.",
              }),
            ),
          );
        return persistServer(request);
      },
      persistClientSettingsPatch,
    ).then(({ failedEnvironments, savedEnvironments, savedEnvironmentCount }) => {
      options?.onSettled?.();
      if (failedEnvironments.length === 0) return;
      onFailed?.();
      const description = [
        ...failedEnvironments.map(({ label, message }) => `Could not save on ${label}: ${message}`),
        ...(savedEnvironmentCount > 0
          ? [`Saved on ${savedEnvironments.map(({ label }) => label).join(", ")}.`]
          : []),
      ].join("\n");
      if (options?.onError) {
        options.onError(description);
        return;
      }
      toastManager.add({
        type: "error",
        title:
          savedEnvironmentCount > 0 ? "Setting saved on some environments" : "Setting not saved",
        description,
      });
    });
  };
}

interface ScopedWriteOptions {
  /** Runs when any target rejects or drops the patch, so a draft can fall back. */
  readonly onFailed?: () => void;
  /** Takes over reporting the failure from the toast. */
  readonly onError?: (message: string) => void;
  /** Runs once every target answered, so a view that reads the saved value can read it again. */
  readonly onSettled?: () => void;
}

export function useUpdateScopedSettings() {
  const { scope, environments } = useSettingsScope();
  const run = useRunScopedPlan();
  const failures = useContext(SaveFailuresContext);
  const update = (patch: ScopedSettingsPatch, options?: ScopedWriteOptions) => {
    const paths = settingPatchPaths(patch);
    failures?.clear(paths);
    run(planScopedSettingsPatch(scope, environments, patch), {
      ...options,
      ...(failures
        ? {
            onError: (message: string) =>
              failures.report({ paths, message, retry: () => update(patch, options) }),
          }
        : {}),
    });
  };
  return update;
}

export function useClearScopedSettings() {
  const context = useOptionalSettingsScope();
  const run = useRunScopedPlan();
  return (keys: readonly ProjectScopedServerSettingKey[]) => {
    if (context === null) return;
    run(planScopedSettingsClear(context.scope, context.environments, keys));
  };
}

export function useClearProjectOverrides() {
  const context = useOptionalSettingsScope();
  const run = useRunScopedPlan();
  return (
    entries: readonly ProjectOverrideEntry[],
    keys: readonly ProjectScopedServerSettingKey[],
  ) => {
    if (context === null) return;
    run(planProjectOverridesClear(context.environments, entries, keys));
  };
}

/** Rewrites a sparse project entry per server or skill; `update` returning null drops the key. */
export function useProjectToolOverrideWrite() {
  const context = useOptionalSettingsScope();
  const run = useRunScopedPlan();
  return (
    key: ProjectToolOverrideKey,
    update: (current: Record<string, unknown>) => Record<string, unknown> | null,
    options?: ScopedWriteOptions,
  ) => {
    if (context === null) return;
    run(planProjectToolOverridePatch(context.scope, context.environments, key, update), options);
  };
}

export function useScopedSettingsWriteAllowed() {
  const { connectedEnvironments } = useSettingsScope();
  const writable = useEnvironmentsWithScope(connectedEnvironments, AuthSettingsWriteScope);
  return (
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every((target) => writable.has(target.environmentId))
  );
}
