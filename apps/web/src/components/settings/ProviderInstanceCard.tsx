import { Spinner } from "~/components/ui/spinner";

import {
  AlertTriangleIcon,
  CheckIcon,
  BracesIcon,
  CircleUserRoundIcon,
  FoldVerticalIcon,
  PackageIcon,
  PuzzleIcon,
  SparklesIcon,
  TagIcon,
  ArrowUpCircleIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LayersIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Lock as LockGlyph, LockOpen } from "lucide";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import { Fragment, useState, type ReactElement, type ReactNode } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { INFERENCE_SERVERS_EMPTY_INPUT, inferenceServers } from "../../state/inference";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { InferenceServerId } from "@houston-app/contracts/houston/inference";
import {
  isProviderDriverKind,
  resolveProviderInstanceEnabled,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type AcpRegistryUrlAuthAction,
  type EnvironmentId,
  type ProjectId,
  type ProviderDriverKind,
  type SecretReference,
  type ServerProvider,
  type ServerProviderModel,
} from "@houston-app/contracts";

import {
  type CustomModelDefinition,
  readCustomModelEntries,
  toCustomModelSetting,
} from "@houston-app/shared/model";
import { useT } from "../../i18n/useT";
import { cn } from "../../lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CopyButton } from "../ui/copy-button";
import { MorphIcon } from "~/components/MorphIcon";
import { DraftInput } from "../ui/draft-input";
import { SecretSourceInput, type SecretSource } from "./SecretSourceInput";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { ManagedControl, ManagedNotice } from "../ManagedPolicy";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { disallowedProviderMessage, isManagedDriverAllowed } from "@houston-app/contracts";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type {
  ProviderClientDefinition,
  ProviderEnvironmentField,
} from "@houston-app/provider-core/client";
import {
  deriveProviderSettingsFields,
  ProviderSettingsForm,
  reconcileRowsDraft,
  seedRowsDraft,
} from "./ProviderSettingsForm";
import { ProviderModelsSection } from "./ProviderModelsSection";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { ProviderAutoUpdateRow } from "./ProviderAutoUpdateRow";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { Text } from "../ui/text";
import {
  SettingResetButton,
  SettingsRow,
  SettingsRowLayoutContext,
  SettingsSection,
} from "./settingsLayout";
import { AcpSessionManagementSection } from "./AcpSessionManagementSection";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SETTINGS_ROW_DIVIDERS_CLASS } from "./settingsRowDividers";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import {
  getProviderVersionAdvisoryPresentation,
  PROVIDER_STATUS_STYLES,
  getProviderStatusKey,
  getProviderSummary,
  getProviderVersionLabel,
} from "./providerStatus";

// The driver settings that decide how a thread's context is compacted.
const CONTEXT_FIELD_KEYS: ReadonlySet<string> = new Set([
  "autoCompactWindow",
  "idleCompaction",
  "compactStaleThreadsOnWake",
]);
const SECTION_ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

const accountSectionId = (instanceId: ProviderInstanceId) =>
  `provider-instance-${instanceId}-account`;

/** The sign-in controls live in the Account card; the warning above sends the person there. */
function focusAccount(instanceId: ProviderInstanceId) {
  const section = document.getElementById(accountSectionId(instanceId));
  section?.scrollIntoView({ block: "start" });
  (section?.querySelector<HTMLElement>('[data-slot="settings-row"] button') ?? section)?.focus();
}

const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function ProviderStatusDiagnostic({
  detail,
  children,
}: {
  detail: string | null;
  children: ReactElement;
}) {
  if (!detail) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="top">{detail}</TooltipPopup>
    </Tooltip>
  );
}

let environmentVariableDraftId = 0;
const nextEnvironmentVariableDraftId = () => `provider-env-${environmentVariableDraftId++}`;

type EnvironmentDraftRow = {
  readonly id: string;
  readonly name: string;
  readonly value: ProviderInstanceEnvironmentVariable["value"];
  readonly sensitive: boolean;
  readonly valueRedacted?: boolean;
};

function makeEnvironmentDraftRow(
  variable: ProviderInstanceEnvironmentVariable,
  index: number,
): EnvironmentDraftRow {
  return {
    id: `${index}:${variable.name}`,
    name: variable.name,
    value: variable.value,
    sensitive: variable.sensitive,
    ...(variable.valueRedacted !== undefined ? { valueRedacted: variable.valueRedacted } : {}),
  };
}

const toEnvironmentDraftRows = (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) =>
  environment.map(makeEnvironmentDraftRow);

function environmentValuesEqual(
  left: ProviderInstanceEnvironmentVariable["value"],
  right: ProviderInstanceEnvironmentVariable["value"],
): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  return left.provider === right.provider && left.reference === right.reference;
}

function providerEnvironmentsEqual(
  left: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  right: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
): boolean {
  return (
    left.length === right.length &&
    left.every((variable, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        variable.name === other.name &&
        environmentValuesEqual(variable.value, other.value) &&
        variable.sensitive === other.sensitive &&
        variable.valueRedacted === other.valueRedacted
      );
    })
  );
}

/** Preserve explicit empty arrays/objects; clearing a custom list differs from selecting driver defaults. */
function nextConfigBlobWithValue(
  config: unknown,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};
  base[key] = value;
  return base;
}

export function deriveProviderModelsForDisplay(input: {
  readonly liveModels: ReadonlyArray<ServerProviderModel> | undefined;
  readonly customModels: ReadonlyArray<CustomModelDefinition>;
}): ReadonlyArray<ServerProviderModel> {
  const liveCustomModelsBySlug = new Map(
    Arr.filterMap(input.liveModels ?? [], (model) =>
      model.isCustom ? Result.succeed([model.slug, model] as const) : Result.failVoid,
    ),
  );
  const serverModels = input.liveModels?.filter((model) => !model.isCustom) ?? [];
  const serverSlugs = new Set(serverModels.map((model) => model.slug));
  const customModels = input.customModels.flatMap((entry) =>
    serverSlugs.has(entry.slug)
      ? []
      : [
          {
            slug: entry.slug,
            name: entry.name,
            isCustom: true,
            capabilities:
              entry.capabilities ?? liveCustomModelsBySlug.get(entry.slug)?.capabilities ?? null,
          },
        ],
  );
  return [...serverModels, ...customModels];
}

function ProviderAuthEmail(props: { readonly email: string | undefined }) {
  const t = useT();
  const email = props.email?.trim();
  if (!email) return null;

  return (
    <RedactedSensitiveText
      value={email}
      ariaLabel={t("Toggle account email visibility")}
      revealTooltip={t("Click to reveal email")}
      hideTooltip={t("Click to hide email")}
      className="max-w-full truncate"
    />
  );
}

function readProviderEnvironmentVariable(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  name: string,
): ProviderInstanceEnvironmentVariable | undefined {
  return environment?.find((variable) => variable.name === name);
}

function providerEnvironmentWithoutNames(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  names: ReadonlySet<string>,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  return (environment ?? []).filter((variable) => !names.has(variable.name));
}

export function nextProviderEnvironmentWithFieldValue(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  field: ProviderEnvironmentField,
  value: string,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const trimmed = value.trim();
  const next: ProviderInstanceEnvironmentVariable[] = [];
  let found = false;

  for (const variable of environment ?? []) {
    if (variable.name !== field.name) {
      next.push(variable);
      continue;
    }
    found = true;
    if (trimmed.length > 0) {
      next.push({
        name: variable.name,
        value: trimmed,
        sensitive: field.sensitive ?? true,
      });
    }
  }

  if (!found && trimmed.length > 0) {
    next.push({
      name: field.name,
      value: trimmed,
      sensitive: field.sensitive ?? true,
    });
  }

  return next;
}

export function nextProviderEnvironmentWithFieldSecret(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  field: ProviderEnvironmentField,
  secret: SecretReference | undefined,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  const others = providerEnvironmentWithoutNames(environment, new Set([field.name]));
  return secret === undefined
    ? others
    : [...others, { name: field.name, value: secret, sensitive: true }];
}

function ProviderEnvironmentFieldRow(props: {
  readonly field: ProviderEnvironmentField;
  readonly variable: ProviderInstanceEnvironmentVariable | undefined;
  readonly idPrefix: string;
  readonly onCommit: (field: ProviderEnvironmentField, value: string) => void;
  readonly onSecretChange: (
    field: ProviderEnvironmentField,
    secret: SecretReference | undefined,
  ) => void;
  readonly onRemove: (field: ProviderEnvironmentField) => void;
  readonly managedReason?: string | undefined;
  readonly secretSources: ReadonlyArray<SecretSource>;
}) {
  const t = useT();
  const inputId = `${props.idPrefix}-environment-${props.field.name}`;
  const value = props.variable?.valueRedacted ? "" : (props.variable?.value ?? "");

  return (
    <SettingsRow
      title={<label htmlFor={inputId}>{t(props.field.label)}</label>}
      description={props.field.description && t(props.field.description)}
      managed={props.managedReason}
      control={
        <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-56">
          {props.field.sensitive === false ? (
            <DraftInput
              id={inputId}
              size="compact"
              className="min-w-0 flex-1"
              autoComplete="off"
              value={typeof value === "string" ? value : ""}
              onCommit={(next) => props.onCommit(props.field, next)}
              placeholder={props.field.placeholder}
              spellCheck={false}
            />
          ) : (
            <SecretSourceInput
              id={inputId}
              size="compact"
              className="min-w-0 flex-1"
              value={value}
              onCommit={(next) => props.onCommit(props.field, next)}
              placeholder={props.field.placeholder}
              configured={props.variable?.valueRedacted === true}
              spellCheck={false}
              aria-label={t(props.field.label)}
              sources={props.secretSources}
              onSecretChange={(secret) => props.onSecretChange(props.field, secret)}
            />
          )}
          {props.variable ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              onClick={() => props.onRemove(props.field)}
              aria-label={t("Clear {label}", { label: t(props.field.label) })}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

export function ProviderEnvironmentSection(props: {
  readonly environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>;
  readonly onChange: (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) => void;
  /** Variables an administrator's policy pins: listed by name, never editable or removable. */
  readonly managed?: { readonly names: ReadonlySet<string>; readonly reason: string } | undefined;
  readonly secretSources?: ReadonlyArray<SecretSource>;
}) {
  const t = useT();
  const [storedDraft, setDraft] = useState(() =>
    seedRowsDraft(props.environment, toEnvironmentDraftRows),
  );
  const draft = reconcileRowsDraft(
    storedDraft,
    props.environment,
    providerEnvironmentsEqual,
    toEnvironmentDraftRows,
  );
  if (draft !== storedDraft) setDraft(draft);
  const rows = draft.rows;
  const setRows = (nextRows: ReadonlyArray<EnvironmentDraftRow>) =>
    setDraft({ ...draft, rows: nextRows });

  const publishRows = (nextRows: ReadonlyArray<EnvironmentDraftRow>) => {
    const published: ProviderInstanceEnvironmentVariable[] = [];
    for (const row of nextRows) {
      const name = row.name.trim();
      if (!ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) {
        if (
          name.length > 0 ||
          row.value !== "" ||
          row.sensitive !== true ||
          row.valueRedacted !== undefined
        ) {
          return;
        }
        continue;
      }
      const { id: _id, ...rest } = row;
      published.push({ ...rest, name });
    }
    setDraft({ rows: nextRows, seen: draft.seen, lastPublished: published });
    props.onChange(published);
  };

  const updateVariable = (id: string, patch: Partial<Omit<EnvironmentDraftRow, "id">>) => {
    // A row named like a pinned variable renders as the policy's, with no way to edit or remove it.
    if (patch.name !== undefined && props.managed?.names.has(patch.name)) return;
    const nextRows = rows.map((row) =>
      row.id === id
        ? {
            ...row,
            ...patch,
            ...(patch.value !== undefined ? { valueRedacted: false } : {}),
          }
        : row,
    );
    setRows(nextRows);
    publishRows(nextRows);
  };

  const setVariableSecret = (id: string, secret: SecretReference | undefined) => {
    const nextRows = rows.map((row) => {
      if (row.id !== id) return row;
      const { valueRedacted: _valueRedacted, ...rest } = row;
      return { ...rest, value: secret ?? "" };
    });
    setRows(nextRows);
    publishRows(nextRows);
  };

  const removeVariable = (id: string) => {
    const nextRows = rows.filter((row) => row.id !== id);
    setRows(nextRows);
    publishRows(nextRows);
  };

  const addVariable = () =>
    setRows([
      ...rows,
      {
        id: nextEnvironmentVariableDraftId(),
        name: "",
        value: "",
        sensitive: true,
      },
    ]);

  return (
    <SettingsRow
      title="Variables"
      description="API keys, base URLs, and other per-instance CLI settings."
      control={
        <Button type="button" size="sm" variant="outline" onClick={addVariable}>
          <PlusIcon className="size-3" />
          {t("Add variable")}
        </Button>
      }
    >
      {rows.length > 0 ? (
        <div className="mt-3 min-w-0 space-y-2 pb-2">
          {rows.map((variable, index) => {
            if (props.managed?.names.has(variable.name)) {
              return (
                <div key={variable.id} className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <code className="min-w-0 truncate text-xs sm:w-44 sm:shrink-0">
                    {variable.name}
                  </code>
                  <span className="text-xs text-muted-foreground">{props.managed.reason}</span>
                </div>
              );
            }
            const nameInput = (
              <DraftInput
                size="compact"
                font="mono"
                className="min-w-0 flex-1"
                value={variable.name}
                onCommit={(name) => updateVariable(variable.id, { name: name.trim() })}
                disabled={variable.valueRedacted === true}
                placeholder="VARIABLE_NAME"
                spellCheck={false}
                aria-label={t("Environment variable name {index}", { index: index + 1 })}
              />
            );
            const removeButton = (
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-destructive"
                onClick={() => removeVariable(variable.id)}
                aria-label={t("Remove environment variable {name}", {
                  name: variable.name || index + 1,
                })}
              >
                <XIcon className="size-3" />
              </Button>
            );
            const sensitiveToggle =
              typeof variable.value === "string" ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost-muted"
                        disabled={variable.valueRedacted === true}
                        onClick={() => {
                          const sensitive = !variable.sensitive;
                          updateVariable(variable.id, {
                            sensitive,
                            ...(sensitive && variable.valueRedacted === undefined
                              ? {}
                              : { valueRedacted: sensitive ? variable.valueRedacted : false }),
                          });
                        }}
                        aria-pressed={variable.sensitive}
                        aria-label={t("Mark environment variable {name} as sensitive", {
                          name: variable.name || index + 1,
                        })}
                      >
                        <MorphIcon
                          className="size-3"
                          icon={variable.sensitive ? LockGlyph : LockOpen}
                        />
                      </Button>
                    }
                  />
                  <TooltipPopup side="top">
                    {variable.sensitive ? t("Sensitive, stored separately") : t("Plain text")}
                  </TooltipPopup>
                </Tooltip>
              ) : null;
            const layout = (source: ReactNode, value: ReactNode) => (
              <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border p-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {nameInput}
                  {source}
                  {removeButton}
                </div>
                <div className="flex min-w-0 items-start gap-1.5">
                  {value}
                  {sensitiveToggle}
                </div>
              </div>
            );
            return (
              <Fragment key={variable.id}>
                {variable.sensitive ? (
                  <SecretSourceInput
                    size="compact"
                    font="mono"
                    className="min-w-0 flex-1"
                    value={variable.valueRedacted ? "" : variable.value}
                    onCommit={(value) => updateVariable(variable.id, { value })}
                    placeholder={t("value")}
                    configured={variable.valueRedacted === true}
                    spellCheck={false}
                    aria-label={t("Environment variable value {index}", { index: index + 1 })}
                    sources={props.secretSources ?? []}
                    onSecretChange={(secret) => setVariableSecret(variable.id, secret)}
                  >
                    {(parts) => layout(parts.source, parts.value)}
                  </SecretSourceInput>
                ) : (
                  layout(
                    null,
                    <DraftInput
                      size="compact"
                      font="mono"
                      className="min-w-0 flex-1"
                      value={
                        variable.valueRedacted || typeof variable.value !== "string"
                          ? ""
                          : variable.value
                      }
                      onCommit={(value) => updateVariable(variable.id, { value })}
                      autoComplete="off"
                      placeholder={t("value")}
                      spellCheck={false}
                      aria-label={t("Environment variable value {index}", { index: index + 1 })}
                    />,
                  )
                )}
              </Fragment>
            );
          })}
          <p className="text-xs text-muted-foreground">
            {t("Sensitive values are stored separately and never returned to the app.")}
            {rows.some((row) => row.valueRedacted === true)
              ? ` ${t("Enter a new value to rename a saved one or make it plain text.")}`
              : null}
          </p>
        </div>
      ) : null}
    </SettingsRow>
  );
}

function ProjectOverrideInheritance({
  projectEnabled,
  deviceEnabled,
}: {
  readonly projectEnabled: boolean;
  readonly deviceEnabled: boolean;
}) {
  const t = useT();
  const layers = [
    { key: "project", label: "Project", enabled: projectEnabled, effective: true },
    { key: "device", label: "Device", enabled: deviceEnabled, effective: false },
  ];
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={t("Overridden for this project. Show where this value comes from")}
                />
              }
            />
          }
        >
          <LayersIcon className="size-3 text-(--accent-ink)" />
        </TooltipTrigger>
        <TooltipPopup side="top">{t("Overridden for this project")}</TooltipPopup>
      </Tooltip>
      <PopoverPopup align="end" width="md" padding="none">
        <ol role="list" className="px-3 py-2.5 text-sm">
          {layers.map((layer) => (
            <li
              key={layer.key}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1",
                layer.effective && "bg-foreground/[0.06]",
              )}
            >
              <span
                className={cn(
                  "min-w-0 truncate",
                  layer.effective ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {t(layer.label)}
              </span>
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  layer.effective ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {layer.enabled ? t("On") : t("Off")}
                {layer.effective ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-(--accent-ink)" />
                ) : (
                  <span aria-hidden className="size-3.5 shrink-0" />
                )}
              </span>
            </li>
          ))}
        </ol>
      </PopoverPopup>
    </Popover>
  );
}

/** Links a Pi, OpenCode, Codex or Claude instance to one of the environment's model servers. */
function ModelServerRow({
  instance,
  environmentId,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly environmentId: EnvironmentId | undefined;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
}) {
  const t = useT();
  const query = useEnvironmentQuery(
    environmentId === undefined
      ? null
      : inferenceServers({ environmentId, input: INFERENCE_SERVERS_EMPTY_INPUT }),
  );
  const servers = query.data?.servers ?? [];
  const selectable = servers.filter((server) => server.enabled);
  const selected = instance.inferenceServerId ?? NO_INFERENCE_SERVER;
  const current = servers.find((server) => server.id === instance.inferenceServerId);
  const missing = instance.inferenceServerId !== undefined && current === undefined;
  const setLink = (value: string) => {
    const { inferenceServerId: _omit, ...rest } = instance;
    onUpdate(
      value === NO_INFERENCE_SERVER
        ? rest
        : { ...rest, inferenceServerId: value as InferenceServerId },
    );
  };
  return (
    <SettingsRow
      title="Model server"
      status={
        missing
          ? t(
              "The linked server is no longer registered, so this instance waits until you pick another.",
            )
          : null
      }
      control={
        <Select
          value={selected}
          onValueChange={(value) => setLink(String(value))}
          disabled={readOnly}
        >
          <SelectTrigger aria-label={t("Model server")}>
            <SelectValue>
              {current?.displayName ?? instance.inferenceServerId ?? t("No model server")}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={NO_INFERENCE_SERVER}>{t("No model server")}</SelectItem>
            {selectable.map((server) => (
              <SelectItem key={server.id} value={server.id}>
                {server.displayName}
              </SelectItem>
            ))}
            {missing && instance.inferenceServerId !== undefined ? (
              <SelectItem value={instance.inferenceServerId}>
                {t("{id} (not registered)", { id: instance.inferenceServerId })}
              </SelectItem>
            ) : null}
          </SelectPopup>
        </Select>
      }
    />
  );
}

interface ProjectOverrideControl {
  readonly value: boolean | undefined;
  readonly effectiveEnabled: boolean;
  readonly onChange: (next: boolean) => void;
  readonly onReset: () => void;
}

interface ProviderInstanceCardProps {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly driverOption: ProviderClientDefinition | undefined;
  readonly liveProvider: ServerProvider | undefined;
  /** The screen's heading; the display name when the caller has none. */
  readonly title?: ReactNode;
  readonly onAddAccount?: (() => void) | undefined;
  readonly environmentLabel?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly canWriteSettings?: boolean;
  readonly onUpdate: (nextInstance: ProviderInstanceConfig) => void;
  readonly onDelete?: (() => void) | undefined;
  readonly headerAction?: ReactNode | undefined;
  readonly setup?: ReactNode;
  readonly runtime?: ReactNode;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => void;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
  readonly onRunUpdate?: (() => void) | undefined;
  readonly onInstallRecommended?: (() => void) | undefined;
  readonly isUpdating?: boolean | undefined;
  /** The environment's all-providers automatic update setting. */
  readonly autoUpdateAll?: boolean | undefined;
  readonly providerUpdateChecks?: boolean | undefined;
  readonly onAcceptUrlAuth?: ((action: AcpRegistryUrlAuthAction) => void) | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly secretSources?: ReadonlyArray<SecretSource>;
  readonly projectOverride?: ProjectOverrideControl | undefined;
  readonly acpProjects?:
    | ReadonlyArray<{
        readonly id: ProjectId;
        readonly title: string;
        readonly workspaceRoot: string;
      }>
    | undefined;
}

const EMPTY_ACP_PROJECTS: NonNullable<ProviderInstanceCardProps["acpProjects"]> = [];
const NO_INFERENCE_SERVER = "none";
const INFERENCE_CAPABLE_DRIVERS: ReadonlySet<string> = new Set([
  "pi",
  "opencode",
  "codex",
  "claudeAgent",
]);
const NO_SECRET_SOURCES: ReadonlyArray<SecretSource> = [];
const NO_CUSTOM_MODELS: ReadonlyArray<CustomModelDefinition> = [];

/** Unknown drivers stay read-only to preserve fork config. projectOverride switches affect only the
 * project, not instance.enabled. */
// Read-only sections keep their titles legible and dim only the controls they lock.
const READ_ONLY_CONTROLS_CLASS_NAME = "select-none [&_[data-slot=settings-row-control]]:opacity-50";

export function ProviderInstanceCard({
  instanceId,
  instance,
  driverOption,
  liveProvider,
  title,
  onAddAccount,
  environmentLabel,
  readOnly = false,
  canWriteSettings = true,
  onUpdate,
  onDelete,
  headerAction,
  setup,
  runtime,
  hiddenModels,
  favoriteModels,
  modelOrder,
  onHiddenModelsChange,
  onFavoriteModelsChange,
  onToggleFavorite,
  onModelOrderChange,
  onRunUpdate,
  onInstallRecommended,
  isUpdating = false,
  autoUpdateAll = false,
  providerUpdateChecks = true,
  onAcceptUrlAuth,
  environmentId,
  acpProjects = EMPTY_ACP_PROJECTS,
  secretSources = NO_SECRET_SOURCES,
  projectOverride,
}: ProviderInstanceCardProps) {
  const t = useT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const enabled = projectOverride?.effectiveEnabled ?? resolveProviderInstanceEnabled(instance);
  const effectiveProvider = liveProvider && { ...liveProvider, enabled };
  const compatibility = enabled ? liveProvider?.compatibilityAdvisory : undefined;
  const statusKey = enabled ? getProviderStatusKey(effectiveProvider) : "disabled";
  const statusStyle = PROVIDER_STATUS_STYLES[statusKey];
  const summary = enabled
    ? getProviderSummary(effectiveProvider, timestampFormat, t)
    : { headline: t("Disabled"), detail: null };
  const authEmail = liveProvider?.auth.email?.trim();
  const isAuthenticated = enabled && liveProvider?.auth.status === "authenticated";
  const authLabel =
    enabled && liveProvider?.auth.status === "authenticated"
      ? (liveProvider.auth.label ?? liveProvider.auth.type ?? null)
      : null;
  const versionLabel = getProviderVersionLabel(liveProvider?.version);
  const versionAdvisory = getProviderVersionAdvisoryPresentation(
    liveProvider?.versionAdvisory,
    liveProvider?.compatibilityAdvisory,
    enabled,
    t,
  );
  const updateCommand = versionAdvisory?.updateCommand ?? null;
  const updateState = liveProvider?.updateState;
  const updateProgress = isUpdating
    ? ((updateState?.status === "queued" || updateState?.status === "running"
        ? updateState.message
        : null) ?? t("Starting update"))
    : null;
  const updateProblem =
    !isUpdating && (updateState?.status === "failed" || updateState?.status === "unchanged")
      ? updateState.message
      : null;
  const hasCompatibilityWarning =
    compatibility !== undefined &&
    compatibility.status !== "supported" &&
    compatibility.status !== "unknown";
  const VersionAdvisoryIcon = hasCompatibilityWarning ? AlertTriangleIcon : ArrowUpCircleIcon;
  const onRunVersionAction = readOnly
    ? undefined
    : versionAdvisory?.targetVersion
      ? onInstallRecommended
      : onRunUpdate;
  const urlAuthAction = liveProvider?.auth.action;
  const displayName =
    instance.displayName?.trim() || driverOption?.label || String(instance.driver);
  const accentColor = normalizeProviderAccentColor(instance.accentColor);
  const managedPolicy = useManagedPolicy(environmentId);
  const instanceLocks = managedInstanceLocks(managedPolicy, instance.driver);
  const managedDriverReason = isManagedDriverAllowed(managedPolicy, instance.driver)
    ? undefined
    : disallowedProviderMessage(
        managedPolicy?.organization,
        driverOption?.label ?? String(instance.driver),
      );
  const driverKind: ProviderDriverKind | null = isProviderDriverKind(instance.driver)
    ? instance.driver
    : null;
  const storedCustomModels =
    instance.config !== null && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>).customModels
      : undefined;
  const customModels =
    instance.driver === "antigravity"
      ? NO_CUSTOM_MODELS
      : readCustomModelEntries(storedCustomModels);
  const modelsForDisplay = deriveProviderModelsForDisplay({
    liveModels: liveProvider?.models,
    customModels,
  });
  const updateDisplayName = (value: string) => {
    const trimmed = value.trim();
    const { displayName: _omit, ...rest } = instance;
    onUpdate(
      trimmed.length > 0
        ? ({ ...rest, displayName: trimmed } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };

  const updateEnabled = (value: boolean) => {
    if (projectOverride) {
      projectOverride.onChange(value);
      return;
    }
    onUpdate({ ...instance, enabled: value });
  };

  const updateAccentColor = (value: string) => {
    const normalized = normalizeProviderAccentColor(value);
    const { accentColor: _omit, ...rest } = instance;
    onUpdate(
      normalized
        ? ({ ...rest, accentColor: normalized } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };

  const updateInference = (local: boolean) => {
    const { inference: _omit, ...rest } = instance;
    onUpdate(local ? { ...rest, inference: "local" } : rest);
  };

  const updateAutoUpdate = (on: boolean) => {
    const { autoUpdate: _omit, ...rest } = instance;
    onUpdate(on ? { ...rest, autoUpdate: true } : rest);
  };

  const updateConfig = (nextConfig: Record<string, unknown> | undefined) => {
    const { config: _omit, ...rest } = instance;
    onUpdate(
      nextConfig !== undefined
        ? ({ ...rest, config: nextConfig } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };

  const updateCustomModels = useStableCallback((next: ReadonlyArray<CustomModelDefinition>) => {
    const nextConfig = nextConfigBlobWithValue(
      instance.config,
      "customModels",
      next.map(toCustomModelSetting),
    );
    const { config: _omit, ...rest } = instance;
    onUpdate({ ...rest, config: nextConfig } as ProviderInstanceConfig);
  });

  const updateEnvironment = (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) => {
    const cleaned = environment.filter((variable) => variable.name.trim().length > 0);
    const { environment: _omit, ...rest } = instance;
    onUpdate(
      cleaned.length > 0
        ? ({ ...rest, environment: cleaned } as ProviderInstanceConfig)
        : (rest as ProviderInstanceConfig),
    );
  };
  const environmentFields = driverOption?.environmentFields ?? [];
  const environmentFieldNames = new Set(environmentFields.map((field) => field.name));
  const genericEnvironment = providerEnvironmentWithoutNames(
    instance.environment,
    environmentFieldNames,
  );
  const updateGenericEnvironment = (
    environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  ) => {
    const dedicatedEnvironment = (instance.environment ?? []).filter((variable) =>
      environmentFieldNames.has(variable.name),
    );
    updateEnvironment([...dedicatedEnvironment, ...environment]);
  };
  const updateEnvironmentField = (field: ProviderEnvironmentField, value: string) => {
    updateEnvironment(nextProviderEnvironmentWithFieldValue(instance.environment, field, value));
  };
  const updateEnvironmentFieldSecret = (
    field: ProviderEnvironmentField,
    secret: SecretReference | undefined,
  ) => {
    updateEnvironment(nextProviderEnvironmentWithFieldSecret(instance.environment, field, secret));
  };
  const removeEnvironmentField = (field: ProviderEnvironmentField) => {
    updateEnvironment(providerEnvironmentWithoutNames(instance.environment, new Set([field.name])));
  };

  const statusDotNode =
    statusKey === "warning" || statusKey === "error" ? (
      <span className={cn("size-1.5 shrink-0 rounded-full", statusStyle.dot)} aria-hidden />
    ) : null;
  const needsAttention = statusKey === "warning" || statusKey === "error";
  const statusDiagnostic = hasCompatibilityWarning && needsAttention ? summary.detail : null;
  const inlineStatusDetail = hasCompatibilityWarning
    ? compatibility?.status === "broken"
      ? t("Incompatible")
      : compatibility?.status === "unsupported"
        ? t("Unsupported")
        : t("Limited support")
    : summary.detail;
  const inlineStatusDotNode = statusDotNode ? (
    <span className="me-1.5 inline-flex align-middle">{statusDotNode}</span>
  ) : null;
  const editorStatusNode =
    isAuthenticated && authEmail ? (
      <>
        {inlineStatusDotNode}
        {t("Authenticated as {email}").split("{email}")[0]}
        <ProviderAuthEmail email={authEmail} />
        {t("Authenticated as {email}").split("{email}")[1]}
        {authLabel ? ` · ${authLabel}` : null}
        {inlineStatusDetail ? ` · ${inlineStatusDetail}` : null}
      </>
    ) : (
      <>
        {inlineStatusDotNode}
        {summary.headline}
        {inlineStatusDetail ? ` · ${inlineStatusDetail}` : null}
      </>
    );
  const versionAdvisoryNode = versionAdvisory ? (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={t("{title}, view details", {
                    title: updateProgress ? t("Updating") : versionAdvisory.title,
                  })}
                >
                  {updateProgress ? (
                    <Spinner tone="muted" />
                  ) : (
                    <VersionAdvisoryIcon
                      className={cn(hasCompatibilityWarning && "text-warning")}
                    />
                  )}
                </Button>
              }
            />
          }
        />
        <TooltipPopup side="top">
          {updateProgress ? t("Updating") : versionAdvisory.title}
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup side="bottom" align="end" width="md" aria-label={versionAdvisory.title}>
        <div className="grid min-w-0 gap-3">
          <div className="grid gap-0.5">
            <p className="text-sm font-semibold leading-tight text-foreground">
              {versionAdvisory.title}
            </p>
            <p
              className={cn(
                "text-xs leading-snug [overflow-wrap:anywhere]",
                versionAdvisory.emphasis === "strong" ? "text-warning" : "text-muted-foreground",
              )}
            >
              {versionAdvisory.detail}
            </p>
          </div>
          {onRunVersionAction ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="w-full"
              disabled={isUpdating}
              onClick={onRunVersionAction}
            >
              {isUpdating ? <Spinner /> : <DownloadIcon />}
              {isUpdating
                ? t("Updating")
                : versionAdvisory.targetVersion
                  ? t("Install {version}", {
                      version: getProviderVersionLabel(versionAdvisory.targetVersion) ?? "",
                    })
                  : t("Update now")}
            </Button>
          ) : null}
          {updateProgress || updateProblem ? (
            <p
              aria-live="polite"
              className={cn(
                "text-xs leading-snug [overflow-wrap:anywhere]",
                updateProblem ? "text-warning" : "text-muted-foreground",
              )}
            >
              {updateProgress ?? updateProblem}
            </p>
          ) : null}
          {onRunVersionAction && updateCommand ? (
            <div className="flex items-center gap-2 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
              <span aria-hidden className="h-px flex-1 bg-border" />
              {t("or, update manually using")}
              <span aria-hidden className="h-px flex-1 bg-border" />
            </div>
          ) : null}
          {updateCommand ? (
            <div className="flex min-w-0 items-center gap-1 rounded-md border border-border/70 bg-muted/40 py-0.5 pr-0.5 pl-2">
              <code className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground">
                {updateCommand}
              </code>
              <CopyButton
                ariaLabel={t("Copy update command")}
                className="shrink-0"
                iconClassName="size-3"
                label={t("Copy command")}
                onError={(error) =>
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: t("Could not copy {name} update command", { name: displayName }),
                      description: error.message,
                    }),
                  )
                }
                size="icon-xs"
                target={t("{name} update command", { name: displayName })}
                value={updateCommand}
                variant="ghost-muted"
              />
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  ) : null;

  const enablementControl = (
    <span className="flex h-5 shrink-0 items-center gap-1">
      {projectOverride?.value !== undefined ? (
        <span className="flex items-center">
          <ProjectOverrideInheritance
            projectEnabled={projectOverride.value}
            deviceEnabled={resolveProviderInstanceEnabled(instance)}
          />
          <SettingResetButton
            label={t("{name} enablement", { name: displayName })}
            tooltip={t("Reset to the device setting")}
            disabled={readOnly || !canWriteSettings}
            onClick={projectOverride.onReset}
          />
        </span>
      ) : null}
      {/* The policy refuses switching it on; switching it off stays the user's call. */}
      <ManagedControl reason={enabled ? undefined : managedDriverReason}>
        <Switch
          checked={enabled}
          disabled={readOnly || (projectOverride !== undefined && !canWriteSettings)}
          onCheckedChange={(checked) => updateEnabled(Boolean(checked))}
          aria-label={t("Enable {name}", { name: displayName })}
        />
      </ManagedControl>
    </span>
  );

  const removal =
    headerAction || onDelete ? (
      <span
        inert={readOnly}
        aria-disabled={readOnly || undefined}
        className={cn("inline-flex items-center gap-1", readOnly && "opacity-50")}
      >
        {headerAction}
        {onDelete ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-destructive"
            disabled={readOnly}
            onClick={onDelete}
            aria-label={t("Delete instance {id}", { id: instanceId })}
          >
            <Trash2Icon />
            {t("Delete")}
          </Button>
        ) : null}
      </span>
    ) : null;

  // Provider status gets its own row instead of hanging under the name field.
  const statusContent = (
    <>
      <ProviderStatusDiagnostic detail={statusDiagnostic}>
        <div
          tabIndex={statusDiagnostic ? 0 : undefined}
          className="min-w-0 [overflow-wrap:anywhere]"
        >
          {editorStatusNode}
        </div>
      </ProviderStatusDiagnostic>
      {urlAuthAction && onAcceptUrlAuth ? (
        <div className="grid max-w-xl gap-1.5 pt-1 text-xs">
          <p>{urlAuthAction.message}</p>
          <code className="break-all text-2xs">{urlAuthAction.url}</code>
          <Button
            render={
              <a
                href={urlAuthAction.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onAcceptUrlAuth(urlAuthAction)}
              />
            }
            size="xs"
            variant="outline"
            className="w-fit"
            disabled={readOnly}
          >
            <ExternalLinkIcon />
            {t("Continue authentication")}
          </Button>
        </div>
      ) : null}
    </>
  );

  const fields = driverOption ? deriveProviderSettingsFields(driverOption) : [];
  const contextKeys = fields.filter((field) => CONTEXT_FIELD_KEYS.has(field.key));
  const extraKeys = fields.filter(
    (field) => field.control === "switch" && !CONTEXT_FIELD_KEYS.has(field.key),
  );
  const installationKeys = fields.filter(
    (field) => !contextKeys.includes(field) && !extraKeys.includes(field),
  );
  const settingsForm = (shown: typeof fields) => (
    <ProviderSettingsForm
      definition={driverOption!}
      keys={shown.map((field) => field.key)}
      value={instance.config}
      idPrefix={`provider-instance-${instanceId}`}
      variant="settings"
      onChange={updateConfig}
      managed={instanceLocks && { keys: instanceLocks.configKeys, reason: instanceLocks.reason }}
      environmentId={environmentId}
    />
  );
  const driverSentence = t(
    "This instance uses {driver}, which is not available in this build. Its configuration is preserved.",
  ).split("{driver}");
  const runtimeFields = driverOption ? (
    settingsForm(installationKeys)
  ) : (
    <SettingsRow
      title="Driver"
      status={
        <span>
          {driverSentence[0]}
          <code className="text-foreground">{String(instance.driver)}</code>
          {driverSentence[1]}
        </span>
      }
    />
  );

  const signedOut =
    enabled &&
    liveProvider !== undefined &&
    (liveProvider.readiness?.state === "signedOut" ||
      liveProvider.readiness?.state === "rejected" ||
      liveProvider.auth.status === "unauthenticated");
  const readOnlyClass = readOnly ? READ_ONLY_CONTROLS_CLASS_NAME : undefined;
  const managedCodex =
    instance.driver === "codex" && readCodexSetupMode(instance.config) === "managed";

  return (
    <SettingsRowLayoutContext value="line">
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          {title ?? (
            <Text as="h2" variant="title" weight="semibold" truncate>
              {displayName}
            </Text>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {driverOption?.badgeLabel ? (
            <Badge variant="warning" size="sm">
              {driverOption.badgeLabel}
            </Badge>
          ) : null}
          {enablementControl}
        </div>
      </header>

      {signedOut ? (
        <Alert variant="stateWarning">
          <AlertTriangleIcon />
          <AlertTitle>
            {environmentLabel
              ? t("{name} is signed out on {machine}", {
                  name: displayName,
                  machine: environmentLabel,
                })
              : t("{name} is signed out", { name: displayName })}
          </AlertTitle>
          <AlertDescription>
            {t("Threads that run there cannot start until you sign in.")}
          </AlertDescription>
          <AlertAction>
            <Button size="sm" onClick={() => focusAccount(instanceId)}>
              {t("Sign in")}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      <SettingsSection
        id={accountSectionId(instanceId)}
        title="Account"
        icon={<CircleUserRoundIcon className={SECTION_ICON_CLASS} />}
        headerAction={
          onAddAccount ? (
            <Button size="xs" variant="outline" onClick={onAddAccount}>
              <PlusIcon className="size-3" />
              {t("Add account")}
            </Button>
          ) : null
        }
      >
        <SettingsRow title={<div className="font-normal">{statusContent}</div>} />
        {setup}
      </SettingsSection>

      {driverOption !== undefined ? (
        <SettingsSection
          title="Models"
          icon={<SparklesIcon className={SECTION_ICON_CLASS} />}
          footer={
            <Text as="p" variant="callout" tone="muted" className="mx-1 max-phone:mx-0">
              {t(
                "Model preferences and custom models are saved on the selected environment and shared across connected devices.",
              )}
            </Text>
          }
        >
          <div className="px-4 py-3">
            <ProviderModelsSection
              canManageCustomModels={!readOnly}
              canWritePreferences={canWriteSettings}
              instanceId={instanceId}
              driverKind={driverKind}
              models={modelsForDisplay}
              customModels={customModels}
              hiddenModels={hiddenModels}
              favoriteModels={favoriteModels}
              modelOrder={modelOrder}
              onChange={updateCustomModels}
              onHiddenModelsChange={onHiddenModelsChange}
              onFavoriteModelsChange={onFavoriteModelsChange}
              onToggleFavorite={onToggleFavorite}
              onModelOrderChange={onModelOrderChange}
            />
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Installation" icon={<PackageIcon className={SECTION_ICON_CLASS} />}>
        <SettingsRow
          title="Version"
          control={
            <span className="flex items-center gap-2 text-muted-foreground">
              {versionLabel ? <code className="text-xs">{versionLabel}</code> : t("Unknown")}
              {liveProvider?.versionAdvisory?.status === "current" ? (
                <span>{t("Up to date")}</span>
              ) : null}
              {versionAdvisoryNode}
            </span>
          }
        />
        <ProviderAutoUpdateRow
          liveProvider={liveProvider}
          instanceEnabled={instance.autoUpdate === true}
          allProviders={autoUpdateAll}
          updateChecks={providerUpdateChecks}
          readOnly={readOnly}
          onChange={updateAutoUpdate}
        />
        {environmentFields.length > 0 ? (
          <div
            inert={readOnly}
            aria-disabled={readOnly || undefined}
            className={cn(SETTINGS_ROW_DIVIDERS_CLASS, readOnlyClass)}
          >
            {environmentFields.map((field) => (
              <ProviderEnvironmentFieldRow
                key={field.name}
                field={field}
                variable={readProviderEnvironmentVariable(instance.environment, field.name)}
                idPrefix={`provider-instance-${instanceId}`}
                onCommit={updateEnvironmentField}
                onSecretChange={updateEnvironmentFieldSecret}
                onRemove={removeEnvironmentField}
                managedReason={
                  instanceLocks?.wholeEnvironment || instanceLocks?.environmentNames.has(field.name)
                    ? instanceLocks.reason
                    : undefined
                }
                secretSources={secretSources}
              />
            ))}
          </div>
        ) : null}
        {managedCodex || (driverOption && installationKeys.length === 0) ? null : (
          <div
            inert={readOnly}
            aria-disabled={readOnly || undefined}
            className={cn(SETTINGS_ROW_DIVIDERS_CLASS, readOnlyClass)}
          >
            {runtimeFields}
          </div>
        )}
      </SettingsSection>

      {managedCodex ? (
        <div inert={readOnly} aria-disabled={readOnly || undefined} className={readOnlyClass}>
          <FoldedSettingsSection
            key={instanceId}
            id={`provider-instance-${instanceId}-runtime`}
            title={t("Configuration")}
            headerPlacement="outside"
          >
            {runtime ?? runtimeFields}
          </FoldedSettingsSection>
        </div>
      ) : null}

      {contextKeys.length > 0 && !managedCodex ? (
        <SettingsSection
          title="Context"
          icon={<FoldVerticalIcon className={SECTION_ICON_CLASS} />}
          inert={readOnly}
          aria-disabled={readOnly || undefined}
          className={readOnlyClass}
        >
          {settingsForm(contextKeys)}
        </SettingsSection>
      ) : null}

      {extraKeys.length > 0 && !managedCodex ? (
        <SettingsSection
          title="Extras"
          icon={<PuzzleIcon className={SECTION_ICON_CLASS} />}
          inert={readOnly}
          aria-disabled={readOnly || undefined}
          className={readOnlyClass}
        >
          {settingsForm(extraKeys)}
        </SettingsSection>
      ) : null}

      <SettingsSection
        title="Environment"
        icon={<BracesIcon className={SECTION_ICON_CLASS} />}
        inert={readOnly || instanceLocks?.wholeEnvironment}
        aria-disabled={readOnly || instanceLocks?.wholeEnvironment || undefined}
        className={readOnly ? READ_ONLY_CONTROLS_CLASS_NAME : undefined}
      >
        {instanceLocks?.wholeEnvironment ? (
          <ManagedNotice>{instanceLocks.reason}</ManagedNotice>
        ) : null}
        <div className={instanceLocks?.wholeEnvironment ? "opacity-50" : undefined}>
          <ProviderEnvironmentSection
            environment={genericEnvironment}
            onChange={updateGenericEnvironment}
            secretSources={secretSources}
            managed={
              instanceLocks && {
                names: instanceLocks.environmentNames,
                reason: instanceLocks.reason,
              }
            }
          />
        </div>
      </SettingsSection>
      {environmentId !== undefined && liveProvider?.driver === "acpRegistry" ? (
        <AcpSessionManagementSection
          environmentId={environmentId}
          instanceId={instanceId}
          provider={liveProvider}
          projects={acpProjects}
          readOnly={readOnly}
        />
      ) : null}

      <SettingsSection title="In Houston" icon={<TagIcon className={SECTION_ICON_CLASS} />}>
        <SettingsRow
          title="Display name"
          control={
            <div
              inert={readOnly}
              aria-disabled={readOnly || undefined}
              className={cn(
                "flex w-full min-w-0 items-center justify-end @min-[32rem]/settings-row:w-auto",
                readOnly && "opacity-50 select-none",
              )}
            >
              <DraftInput
                id={`provider-instance-${instanceId}-display-name`}
                size="compact"
                className="min-w-0 flex-1 @min-[32rem]/settings-row:w-56"
                value={instance.displayName ?? ""}
                onCommit={updateDisplayName}
                placeholder={driverOption?.label ?? t("Instance label")}
                spellCheck={false}
              />
            </div>
          }
        />
        <SettingsRow
          title="Accent color"
          control={
            <div
              inert={readOnly}
              aria-disabled={readOnly || undefined}
              className={readOnly ? "opacity-50 select-none" : undefined}
            >
              <ProviderAccentColorPicker
                layout="inline"
                displayName={displayName}
                value={accentColor}
                onCommit={updateAccentColor}
              />
            </div>
          }
        />
        <SettingsRow
          title="Runs local models"
          control={
            <Switch
              checked={instance.inference === "local"}
              disabled={readOnly}
              onCheckedChange={(checked) => updateInference(Boolean(checked))}
              aria-label={t("Runs local models")}
            />
          }
        />
        {INFERENCE_CAPABLE_DRIVERS.has(String(instance.driver)) ? (
          <ModelServerRow
            instance={instance}
            environmentId={environmentId}
            readOnly={readOnly}
            onUpdate={onUpdate}
          />
        ) : null}
        {removal ? <SettingsRow title="Remove" control={removal} /> : null}
      </SettingsSection>
    </SettingsRowLayoutContext>
  );
}
