import { REASONING_EFFORT_OPTION_IDS } from "@houston-app/client-runtime/state/thread-execution";
import type { ModelSelection, RuntimeMode } from "@houston-app/contracts";
import type { UnifiedSettings } from "@houston-app/contracts/settings";

import { getCustomModelOptionsByInstance } from "../../../modelSelection";
import type { ProviderInstanceEntry } from "../../../providerInstances";
import { EMPTY_SERVER_PROVIDERS } from "../../../state/server";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import {
  botAccountLabel,
  botEffortLabel,
  botModeLabel,
  botModelLabel,
  RUNTIME_MODE_LABELS,
  type BotDraft,
} from "../botsSettings.logic";
import { Field } from "./shared";

type ProviderEntries = ReadonlyArray<ProviderInstanceEntry>;

export function BotAccountFields({
  draft,
  onChange,
  entries,
  settings,
  providers,
}: {
  readonly draft: BotDraft;
  readonly onChange: (draft: BotDraft) => void;
  readonly entries: ProviderEntries;
  readonly settings: UnifiedSettings;
  readonly providers: typeof EMPTY_SERVER_PROVIDERS;
}) {
  const selection = draft.modelSelection;
  const modelOptions =
    getCustomModelOptionsByInstance(settings, providers, selection.instanceId, selection.model).get(
      selection.instanceId,
    ) ?? [];
  const effort = effortDescriptor(providers, selection);
  const effortValue =
    effort === null
      ? ""
      : (optionValue(draft.modelSelection.options, effort.id) ??
        effort.currentValue ??
        effort.options.find((option) => option.isDefault)?.id ??
        effort.options[0]?.id ??
        "");

  const chooseAccount = (instanceId: string) => {
    const entry = entries.find((candidate) => candidate.instanceId === instanceId);
    onChange({
      ...draft,
      modelSelection: {
        instanceId: instanceId as ModelSelection["instanceId"],
        model: entry?.models[0]?.slug ?? "",
      },
    });
  };

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Account">
          <Select
            value={selection.instanceId}
            onValueChange={(value) => {
              if (typeof value === "string") chooseAccount(value);
            }}
          >
            <SelectTrigger size="sm" aria-label="Account">
              <SelectValue placeholder="Choose an account">
                {botAccountLabel(entries, selection.instanceId)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {entries.map((entry) => (
                <SelectItem key={entry.instanceId} value={entry.instanceId}>
                  {entry.displayName ?? entry.instanceId}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        <Field label="Model">
          <Select
            value={selection.model}
            onValueChange={(value) => {
              if (typeof value !== "string") return;
              onChange({
                ...draft,
                modelSelection: {
                  instanceId: draft.modelSelection.instanceId,
                  model: value,
                },
              });
            }}
          >
            <SelectTrigger size="sm" aria-label="Model">
              <SelectValue placeholder="Choose a model">
                {botModelLabel(modelOptions, selection.model)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {modelOptions.map((model) => (
                <SelectItem key={model.slug} value={model.slug}>
                  {model.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        {effort === null ? null : (
          <Field label="Effort">
            <Select
              value={effortValue}
              onValueChange={(value) => {
                if (typeof value !== "string") return;
                onChange({
                  ...draft,
                  modelSelection: withOption(draft.modelSelection, effort.id, value),
                });
              }}
            >
              <SelectTrigger size="sm" aria-label="Effort">
                <SelectValue placeholder="Choose effort">
                  {botEffortLabel(effort.options, effortValue)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {effort.options.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        A bot's account must be a Claude account. Other providers are refused by name.
      </p>
      <Field label="Mode of runs you start">
        <Select
          value={draft.askedMode}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            onChange({ ...draft, askedMode: value as RuntimeMode });
          }}
        >
          <SelectTrigger size="sm" aria-label="Mode of runs you start">
            <SelectValue placeholder="Choose a mode">{botModeLabel(draft.askedMode)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(Object.keys(RUNTIME_MODE_LABELS) as ReadonlyArray<RuntimeMode>).map((mode) => (
              <SelectItem key={mode} value={mode}>
                {RUNTIME_MODE_LABELS[mode]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </Field>
    </>
  );
}

type EffortDescriptor = {
  readonly id: string;
  readonly currentValue?: string | undefined;
  readonly options: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly description?: string | undefined;
    readonly isDefault?: boolean | undefined;
  }>;
};

function effortDescriptor(
  providers: typeof EMPTY_SERVER_PROVIDERS,
  selection: ModelSelection,
): EffortDescriptor | null {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const descriptor = model?.capabilities?.optionDescriptors?.find(
    (candidate) =>
      candidate.type === "select" && REASONING_EFFORT_OPTION_IDS.includes(candidate.id),
  );
  if (descriptor === undefined || descriptor.type !== "select") return null;
  return descriptor;
}

function optionValue(options: ModelSelection["options"], id: string): string | null {
  if (!Array.isArray(options)) return null;
  const found = options.find((option) => option.id === id);
  return typeof found?.value === "string" ? found.value : null;
}

function withOption(selection: ModelSelection, id: string, value: string): ModelSelection {
  const kept = Array.isArray(selection.options)
    ? selection.options.filter((option) => option.id !== id)
    : [];
  return { ...selection, options: [...kept, { id, value }] };
}
