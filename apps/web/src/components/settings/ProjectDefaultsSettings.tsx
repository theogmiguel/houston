import {
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type ProviderInstanceId,
  managedRuntimeModeDenial,
} from "@houston-app/contracts";
import { useT } from "../../i18n/useT";
import { createModelSelection } from "@houston-app/shared/model";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";

import { useClientSettings } from "../../hooks/useSettings";
import {
  defaultModelSelectionsAreMixed,
  getCustomModelOptionsByInstance,
  resolveEffectiveDefaultModelSelection,
} from "../../modelSelection";
import {
  providerInstanceEntriesFor,
  resolveDefaultProviderModelSelection,
  resolveProjectDefaultProviderModelSelection,
} from "../../providerInstances";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { firstManagedDenial } from "../../state/managedPolicy";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { resolveEnvModeLabel, WORKTREE_SUBMODULES_LABELS } from "../BranchToolbar.logic";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import { toastManager } from "../ui/toast";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import {
  QUIET_PICKER_TRIGGER_CLASSNAME,
  ToggleValue,
  ValueSelect,
} from "./tabs/threads/ValueSelect";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const WORKTREE_SUBMODULES_OPTIONS = ["recursive", "top-level", "none"] as const;
/** What every new-thread and pull-request default row reads. */
function useProjectDefaults() {
  const t = useT();
  const { scope, target, targets, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const clientSettings = useClientSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const representative = target
    ? environments.find((environment) => environment.environmentId === target.environmentId)
    : undefined;
  const providers =
    (representative?.serverConfig
      ? providersByEnvironment.get(representative.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const storedSelection =
    settings.defaultModelSelection === null
      ? resolveProjectDefaultProviderModelSelection(providers, settings, target?.projectId ?? null)
      : resolveDefaultProviderModelSelection(providers, settings.defaultModelSelection);
  const selection = storedSelection
    ? resolveEffectiveDefaultModelSelection(settings, providers, storedSelection)
    : null;
  const entries = providerInstanceEntriesFor(providers, settings, target?.projectId ?? null);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const activeEntry = entries.find((entry) => entry.instanceId === selection?.instanceId);
  const mixedModel = defaultModelSelectionsAreMixed(
    clientSettings,
    targets.map((candidate) => ({
      projectId: candidate.projectId,
      settings: candidate.settings,
      providers: providersByEnvironment.get(candidate.environmentId) ?? EMPTY_SERVER_PROVIDERS,
    })),
  );
  const automaticModel =
    targets.length > 0 &&
    targets.every((candidate) => candidate.settings.defaultModelSelection === null);
  const mixedFallback = useScopedSettingsMixed(["fallbackModelSelection"]);
  const fallbackSelection = settings.fallbackModelSelection ?? selection;
  const fallbackEntry = entries.find((entry) => entry.instanceId === fallbackSelection?.instanceId);
  const fallbackModelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    fallbackSelection?.instanceId,
    fallbackSelection?.model,
  );
  const mixedPermissions = useScopedSettingsMixed(["defaultRuntimeMode"]);
  const mixedWorkspace = useScopedSettingsMixed(["defaultThreadEnvMode"]);
  const mixedAutoPull = useScopedSettingsMixed(["defaultAutoPull"]);
  const mixedAgentCredits = useScopedSettingsMixed(["removeAgentCreditsOnMerge"]);
  const mixedMergeMethod = useScopedSettingsMixed(["pullRequestMergeMethod"]);
  const modelSource = useScopedSettingSource(["defaultModelSelection"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const unavailable = connectedEnvironments.length === 0;
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings
    : null;

  const modelDisabledReason = useScopedModelDisabledReason(settings, entries);
  const effortDisabledReason = selection
    ? modelDisabledReason(selection.instanceId, selection.model)
    : null;

  const setModel = (value: ModelSelection | null) => {
    const reason = value ? modelDisabledReason(value.instanceId, value.model) : null;
    if (reason) {
      toastManager.add({ type: "error", title: t("Default model not saved"), description: reason });
      return;
    }
    updateSettings({ defaultModelSelection: value });
  };

  return {
    connectedEnvironments,
    targets,
    target,
    scope,
    settings,
    clientSettings,
    updateSettings,
    navigate,
    providersByEnvironment,
    representative,
    providers,
    storedSelection,
    selection,
    entries,
    modelOptions,
    activeEntry,
    mixedModel,
    automaticModel,
    mixedFallback,
    fallbackSelection,
    fallbackEntry,
    fallbackModelOptions,
    mixedPermissions,
    mixedWorkspace,
    mixedAutoPull,
    mixedAgentCredits,
    mixedMergeMethod,
    modelSource,
    isProjectScope,
    unavailable,
    effective,
    modelDisabledReason,
    effortDisabledReason,
    setModel,
    environments,
  };
}

export function DefaultModelRow() {
  const t = useT();
  const {
    settings,
    navigate,
    representative,
    selection,
    entries,
    modelOptions,
    activeEntry,
    mixedModel,
    automaticModel,
    modelSource,
    isProjectScope,
    unavailable,
    modelDisabledReason,
    effortDisabledReason,
    setModel,
  } = useProjectDefaults();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["defaultModelSelection"]}
      mixed={mixedModel}
      {...searchableSetting("default-model")}
      description={
        isProjectScope
          ? "Model for new threads in this project."
          : !unavailable && modelSource !== "project" && automaticModel
            ? "Default model for new threads, selected automatically. Projects can override it."
            : "Default model for new threads. Projects can override it."
      }
      status={
        mixedModel
          ? automaticModel
            ? t(
                "Automatic defaults differ. Select one environment or choose a shared model to edit effort.",
              )
            : t("Defaults differ. Select one environment or choose a shared model to edit effort.")
          : effortDisabledReason
      }
      resetAction={
        settings.defaultModelSelection !== null ? (
          <SettingResetButton label="default model" onClick={() => setModel(null)} />
        ) : null
      }
      control={
        selection && activeEntry ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={representative?.environmentId ?? null}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={QUIET_PICKER_TRIGGER_CLASSNAME}
              {...(mixedModel
                ? { triggerLabel: automaticModel ? t("Automatic (mixed)") : t("Mixed") }
                : {})}
              getModelDisabledReason={modelDisabledReason}
              onOpenProviderSetup={(instanceId) => {
                if (representative)
                  void navigate({
                    to: "/settings/providers",
                    search: { environmentId: representative.environmentId, instanceId },
                  });
              }}
              onInstanceModelChange={(instanceId, model) =>
                setModel(createModelSelection(instanceId, model))
              }
            />
            {!mixedModel && !effortDisabledReason ? (
              <TraitsPicker
                provider={activeEntry.driverKind}
                models={activeEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                allowPromptInjectedEffort={false}
                planModeEnabled={settings.planModeEnabled}
                triggerClassName={QUIET_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  setModel(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            {mixedModel ? t("Mixed") : t("No providers available")}
          </span>
        )
      }
    />
  );
}

export function FallbackModelRow() {
  const t = useT();
  const {
    settings,
    updateSettings,
    representative,
    entries,
    mixedFallback,
    fallbackSelection,
    fallbackEntry,
    fallbackModelOptions,
    isProjectScope,
    modelDisabledReason,
  } = useProjectDefaults();
  const fallbackModelName =
    fallbackModelOptions
      .get(fallbackSelection?.instanceId as ProviderInstanceId)
      ?.find((option) => option.slug === fallbackSelection?.model)?.name ??
    fallbackSelection?.model;
  return isProjectScope ? null : (
    <SettingsRow
      serverScoped
      settingKeys={["fallbackModelSelection"]}
      mixed={mixedFallback}
      {...searchableSetting("fallback-model")}
      description="Used for new threads when the default model's provider is out of usage."
      resetAction={
        mixedFallback || settings.fallbackModelSelection !== null ? (
          <SettingResetButton
            label="fallback model"
            onClick={() => updateSettings({ fallbackModelSelection: null })}
          />
        ) : null
      }
      control={
        fallbackSelection ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={representative?.environmentId ?? null}
              activeInstanceId={fallbackSelection.instanceId}
              model={fallbackSelection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={fallbackModelOptions}
              triggerClassName={QUIET_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={t("Fallback model")}
              {...(!mixedFallback && settings.fallbackModelSelection === null
                ? { hideProviderIcon: true }
                : {})}
              {...(mixedFallback
                ? { triggerLabel: t("Mixed") }
                : settings.fallbackModelSelection === null
                  ? { triggerLabel: t("Stop") }
                  : { triggerLabel: t("Use {name}", { name: fallbackModelName ?? "" }) })}
              getModelDisabledReason={modelDisabledReason}
              onInstanceModelChange={(instanceId, model) => {
                const reason = modelDisabledReason(instanceId, model);
                if (reason) {
                  toastManager.add({
                    type: "error",
                    title: t("Fallback model not saved"),
                    description: reason,
                  });
                  return;
                }
                updateSettings({ fallbackModelSelection: createModelSelection(instanceId, model) });
              }}
            />
            {settings.fallbackModelSelection !== null && fallbackEntry && !mixedFallback ? (
              <TraitsPicker
                provider={fallbackEntry.driverKind}
                models={fallbackEntry.models}
                model={fallbackSelection.model}
                modelOptions={fallbackSelection.options ?? []}
                allowPromptInjectedEffort={false}
                planModeEnabled={settings.planModeEnabled}
                triggerClassName={QUIET_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  updateSettings({
                    fallbackModelSelection: createModelSelection(
                      fallbackSelection.instanceId,
                      fallbackSelection.model,
                      options,
                    ),
                  })
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">{t("No providers available")}</span>
        )
      }
    />
  );
}

export function DefaultPermissionsRow() {
  const { settings, updateSettings, mixedPermissions, isProjectScope, connectedEnvironments } =
    useProjectDefaults();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["defaultRuntimeMode"]}
      mixed={mixedPermissions}
      {...searchableSetting("default-permissions")}
      description={
        isProjectScope
          ? "Permissions for new threads in this project."
          : "Default permissions for new threads. Projects can override them."
      }
      resetAction={
        settings.defaultRuntimeMode !== DEFAULT_SERVER_SETTINGS.defaultRuntimeMode ? (
          <SettingResetButton
            label="default permissions"
            onClick={() =>
              updateSettings({
                defaultRuntimeMode: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
              })
            }
          />
        ) : null
      }
      control={
        <ValueSelect
          label="Access"
          value={mixedPermissions ? null : settings.defaultRuntimeMode}
          options={runtimeModeOptions.map((mode) => {
            const option = runtimeModeConfig[mode];
            const Icon = option.icon;
            const managedReason = firstManagedDenial(
              connectedEnvironments.map((environment) => environment.serverConfig?.managedPolicy),
              (policy) => managedRuntimeModeDenial(policy, mode),
            );
            return {
              value: mode,
              label: option.label,
              detail: managedReason ?? option.description,
              icon: <Icon className="size-3.5 shrink-0 text-muted-foreground" />,
              disabled: managedReason !== undefined,
            };
          })}
          onChange={(value) => updateSettings({ defaultRuntimeMode: value })}
        />
      }
    />
  );
}

export function DefaultWorkspaceRow() {
  const { settings, updateSettings, mixedWorkspace, isProjectScope, unavailable, effective } =
    useProjectDefaults();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["defaultThreadEnvMode"]}
      mixed={mixedWorkspace}
      {...searchableSetting("new-threads")}
      description={
        isProjectScope
          ? "Where new threads in this project start."
          : "Where new threads start. Projects can override it; if unset, a project's houston.json applies."
      }
      resetAction={
        !isProjectScope && settings.defaultThreadEnvMode !== null ? (
          <SettingResetButton
            label="default workspace"
            onClick={() => updateSettings({ defaultThreadEnvMode: null })}
          />
        ) : null
      }
      control={
        <ValueSelect
          label="Work in"
          value={mixedWorkspace ? null : (effective?.defaultThreadEnvMode ?? null)}
          empty={unavailable ? "Unavailable" : "Mixed"}
          options={[
            { value: "worktree", label: resolveEnvModeLabel("worktree") },
            { value: "local", label: resolveEnvModeLabel("local") },
          ]}
          onChange={(value) => updateSettings({ defaultThreadEnvMode: value })}
        />
      }
    />
  );
}

export function MergeMethodRow() {
  const { settings, updateSettings, mixedMergeMethod, isProjectScope } = useProjectDefaults();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["pullRequestMergeMethod"]}
      mixed={mixedMergeMethod}
      {...searchableSetting("pull-request-merge-method")}
      description={
        isProjectScope
          ? "Pull requests in this project start with this method."
          : "Pull requests start with this method. Last method used reuses whatever you chose most recently on this device."
      }
      resetAction={
        settings.pullRequestMergeMethod !== null ? (
          <SettingResetButton
            label="default merge method"
            tooltip="Reset to last selected"
            onClick={() => updateSettings({ pullRequestMergeMethod: null })}
          />
        ) : null
      }
      control={
        <ValueSelect
          label="Merge method"
          value={mixedMergeMethod ? null : (settings.pullRequestMergeMethod ?? "last")}
          options={[
            { value: "last", label: "Last method used" },
            { value: "merge", label: "Merge commit" },
            { value: "squash", label: "Squash" },
            { value: "rebase", label: "Rebase" },
          ]}
          onChange={(value) =>
            updateSettings({ pullRequestMergeMethod: value === "last" ? null : value })
          }
        />
      }
    />
  );
}

export function AutoPullRow() {
  const { settings, updateSettings, mixedAutoPull, isProjectScope } = useProjectDefaults();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["defaultAutoPull"]}
      mixed={mixedAutoPull}
      id="automatic-pull"
      title="Automatically pull"
      description={
        isProjectScope
          ? "Keeps this project's default branch current when the checkout has no local changes or commits."
          : "Keeps the default branch current when the checkout has no local changes or commits. Projects can override it."
      }
      resetAction={
        settings.defaultAutoPull ? (
          <SettingResetButton
            label="default automatic pull"
            tooltip="Reset automatic pull to off"
            onClick={() => updateSettings({ defaultAutoPull: false })}
          />
        ) : null
      }
      control={
        <ToggleValue
          label="Default automatic pull"
          mixed={mixedAutoPull}
          checked={settings.defaultAutoPull}
          onChange={(enabled) => updateSettings({ defaultAutoPull: enabled })}
        />
      }
    />
  );
}

export function AgentCreditsRow() {
  const { settings, updateSettings, mixedAgentCredits } = useProjectDefaults();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["removeAgentCreditsOnMerge"]}
      mixed={mixedAgentCredits}
      {...searchableSetting("remove-agent-credits-on-merge")}
      description="On GitHub, remove recognized agent credit lines from merge and squash messages (including auto-merge), keeping human co-authors. Rebase merges, merge queues and stack merges are unchanged."
      resetAction={
        settings.removeAgentCreditsOnMerge ? (
          <SettingResetButton
            label="agent credit removal"
            tooltip="Keep agent credits"
            onClick={() => updateSettings({ removeAgentCreditsOnMerge: false })}
          />
        ) : null
      }
      control={
        <ToggleValue
          label="Agent credits in commits"
          labels={["Removed", "Kept"]}
          mixed={mixedAgentCredits}
          checked={settings.removeAgentCreditsOnMerge}
          onChange={(enabled) => updateSettings({ removeAgentCreditsOnMerge: enabled })}
        />
      }
    />
  );
}

export function WorktreeSubmodulesRow() {
  const { scope, target, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedSubmodules = useScopedSettingsMixed(["worktreeSubmodules"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const unavailable = connectedEnvironments.length === 0;
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings
    : null;

  return (
    <SettingsRow
      serverScoped
      settingKeys={["worktreeSubmodules"]}
      mixed={mixedSubmodules}
      {...searchableSetting("worktree-submodules")}
      description={
        isProjectScope
          ? "How new worktrees in this project populate git submodules."
          : "How new worktrees populate git submodules. Projects can override it; if unset, a project's houston.json applies."
      }
      resetAction={
        !isProjectScope && settings.worktreeSubmodules !== null ? (
          <SettingResetButton
            label="worktree submodules"
            onClick={() => updateSettings({ worktreeSubmodules: null })}
          />
        ) : null
      }
      control={
        <ValueSelect
          label="Worktree submodules"
          value={mixedSubmodules ? null : (effective?.worktreeSubmodules ?? null)}
          empty={unavailable ? "Unavailable" : "Mixed"}
          options={WORKTREE_SUBMODULES_OPTIONS.map((option) => ({
            value: option,
            label: WORKTREE_SUBMODULES_LABELS[option],
          }))}
          onChange={(value) => updateSettings({ worktreeSubmodules: value })}
        />
      }
    />
  );
}
