import { searchableSetting } from "../../settingsSearch";
import { useNavigate } from "@tanstack/react-router";
import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type TextGenerationFallback,
} from "@houston-app/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import { createModelSelection } from "@houston-app/shared/model";
import * as Equal from "effect/Equal";
import { ProviderModelPicker } from "../../../chat/ProviderModelPicker";
import { TraitsPicker } from "../../../chat/TraitsPicker";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../../useScopedSettings";
import { useScopedModelDisabledReason } from "../../useScopedModelAvailability";
import { useSettingsScope } from "../../SettingsScopeContext";
import { AgentCreditsRow, MergeMethodRow } from "../../ProjectDefaultsSettings";
import { ThreadTitleInstructionsSettings } from "../../ThreadTitleInstructionsSettings";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "../../../../modelSelection";
import { providerInstanceEntriesFor } from "../../../../providerInstances";
import { useEnvironmentProviders } from "../../../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../../../state/server";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { toastManager } from "../../../ui/toast";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingResetButton } from "../../settingsLayout";
import { GitFetchIntervalRow } from "../../BackgroundActivitySettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { MoreRows } from "../../shell/MoreRows";
import { SourceControlWritingRows } from "../../SourceControlWritingSettings";

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");

const TEXT_GENERATION_FALLBACKS = ["any", "local", "none"] as const;
const TEXT_GENERATION_FALLBACK_LABELS: Record<TextGenerationFallback, string> = {
  local: "Local models only",
  any: "Any provider",
  none: "Don't fall back",
};

function TextGenerationModelRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const { environment, connectedEnvironments, target } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const hasServerTargets = connectedEnvironments.length > 0;
  const providersByEnvironment = useEnvironmentProviders();
  const serverProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const textGenerationProviders = serverProviders.filter(
    (provider) => provider.supportsTextGeneration !== false,
  );
  const textGenerationModelSelection = resolveAppModelSelectionState(
    settings,
    textGenerationProviders,
  );
  const textGenInstanceId = textGenerationModelSelection.instanceId;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;
  const textGenerationModelInstanceEntries = providerInstanceEntriesFor(
    textGenerationProviders,
    settings,
    target?.projectId ?? null,
  );
  const hasTextGenerationProvider = textGenerationModelInstanceEntries.some(
    (entry) => entry.enabled && entry.isAvailable,
  );
  const textGenInstanceEntry = textGenerationModelInstanceEntries.find(
    (entry) => entry.instanceId === textGenInstanceId,
  );
  const textGenProvider: ProviderDriverKind =
    textGenInstanceEntry?.driverKind ?? DEFAULT_DRIVER_KIND;
  const textGenerationModelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    textGenerationProviders,
    textGenInstanceId,
    textGenModel,
  );
  const isTextGenerationModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const textGenerationModelDisabledReason = useScopedModelDisabledReason(
    settings,
    textGenerationModelInstanceEntries,
  );
  const mixedTextGenerationModel = useScopedSettingsMixed(["textGenerationModelSelection"]);

  return (
    <OptionRow
      serverScoped
      settingKeys={["textGenerationModelSelection"]}
      {...searchableSetting("text-generation-model")}
      resetAction={
        hasServerTargets && isTextGenerationModelDirty ? (
          <SettingResetButton
            label="text generation model"
            onClick={() =>
              updateSettings({
                textGenerationModelSelection: DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                textGenerationModelSelectionExplicit: false,
              })
            }
          />
        ) : null
      }
      control={
        !hasServerTargets ? (
          <span className="text-sm text-muted-foreground">
            Connect an environment to choose its text generation model.
          </span>
        ) : !hasTextGenerationProvider ? (
          <span className="text-sm text-muted-foreground">
            No text generation providers available.
          </span>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={textGenInstanceId}
              model={textGenModel}
              lockedProvider={null}
              instanceEntries={textGenerationModelInstanceEntries}
              modelOptionsByInstance={textGenerationModelOptionsByInstance}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              {...(mixedTextGenerationModel ? { triggerLabel: "Mixed" } : {})}
              getModelDisabledReason={textGenerationModelDisabledReason}
              {...(environmentId
                ? {
                    onOpenProviderSetup: (instanceId: ProviderInstanceId) => {
                      void navigate({
                        to: "/settings/providers",
                        search: { environmentId, instanceId },
                      });
                    },
                  }
                : {})}
              onInstanceModelChange={(instanceId, model) => {
                const reason = textGenerationModelDisabledReason(instanceId, model);
                if (reason) {
                  toastManager.add({
                    type: "error",
                    title: "Text generation model not saved",
                    description: reason,
                  });
                  return;
                }
                updateSettings({
                  textGenerationModelSelection: resolveAppModelSelectionState(
                    {
                      ...settings,
                      textGenerationModelSelection: createModelSelection(instanceId, model),
                    },
                    textGenerationProviders,
                  ),
                });
              }}
            />
            {textGenInstanceEntry ? (
              <TraitsPicker
                provider={textGenProvider}
                models={textGenInstanceEntry?.models ?? []}
                model={textGenModel}
                modelOptions={textGenModelOptions}
                allowPromptInjectedEffort={false}
                planModeEnabled={settings.planModeEnabled || selectsPlanAgent(textGenModelOptions)}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(nextOptions) => {
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: createModelSelection(
                          textGenInstanceId,
                          textGenModel,
                          nextOptions,
                        ),
                      },
                      textGenerationProviders,
                    ),
                  });
                }}
              />
            ) : null}
          </div>
        )
      }
    />
  );
}

function TextGenerationFallbackRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      settingKeys={["textGenerationFallback"]}
      {...searchableSetting("text-generation-fallback")}
      resetAction={
        settings.textGenerationFallback !== DEFAULT_UNIFIED_SETTINGS.textGenerationFallback ? (
          <SettingResetButton
            label="text generation fallback"
            onClick={() =>
              updateSettings({
                textGenerationFallback: DEFAULT_UNIFIED_SETTINGS.textGenerationFallback,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.textGenerationFallback}
          onValueChange={(value) => {
            if (value === "local" || value === "any" || value === "none") {
              updateSettings({ textGenerationFallback: value });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Fallback">
            <SelectValue>
              {(value: TextGenerationFallback) => TEXT_GENERATION_FALLBACK_LABELS[value]}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {TEXT_GENERATION_FALLBACKS.map((value) => (
              <SelectItem key={value} hideIndicator value={value}>
                {TEXT_GENERATION_FALLBACK_LABELS[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function CommitsSection() {
  return (
    <TabSection id="commits-and-merging">
      <MergeMethodRow />
      <AgentCreditsRow />
      <SourceControlWritingRows part="primary" />
      <MoreRows
        targetIds={[
          "follow-change-request-templates",
          "text-generation-model",
          "text-generation-fallback",
          "thread-title-instructions",
          "git-fetch-interval",
          "review-guides",
          "review-guide-model",
          "review-guide-instructions",
        ]}
      >
        <TextGenerationModelRow />
        <TextGenerationFallbackRow />
        <ThreadTitleInstructionsSettings />
        <GitFetchIntervalRow />
        <SourceControlWritingRows part="more" />
      </MoreRows>
    </TabSection>
  );
}
