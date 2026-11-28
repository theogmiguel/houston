import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { usesChatGptSharing } from "@houston-app/shared/usageLimits";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  effectiveUsageRetentionDays,
  ProviderDriverKind,
  USAGE_CONTRACT_VERSION,
  USAGE_RETENTION_DEFAULT_DAYS,
  USAGE_RETENTION_MAX_DAYS,
  type EnvironmentId,
  type UsageProviderKind,
  type UsageSummaryInput,
} from "@houston-app/contracts";
import { CircleAlertIcon, ChevronDownIcon, InfoIcon, SlidersHorizontalIcon } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { settlePromise } from "@houston-app/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import {
  cursorKeychainAccessEnvironments,
  refreshUsageLimits,
} from "@houston-app/client-runtime/state/usage";
import {
  updatingProvidersLabel,
  usageEnvironmentProgress,
  usageLoadingState,
} from "@houston-app/client-runtime/state/usage-progress";

import {
  isCompatibleUsageContractVersion,
  isModelCostUnknown,
  type DailyTotals,
  type HourlyTotals,
  type MergedUsage,
} from "@houston-app/shared/usageMerge";

import { cn } from "../../lib/utils";
import { isDesktopHost } from "../../env";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinuteMs } from "../../hooks/useNowMinute";
import { resolveHour12 } from "../../timestampFormat";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { shortcutLabelForCommand } from "../../keybindings";
import { useUsage, type EnvironmentUsageStatus } from "../../state/usage";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  enumerateDays,
  enumerateHourStarts,
  formatDateTimeShort,
  formatDayShort,
  formatHourShort,
  formatPercent,
  formatSessions,
  formatTokens,
  formatUsageContractMismatch,
  formatUsd,
  makeWindow,
  usageSourceMessages,
} from "@houston-app/shared/usageFormat";
import { Button, InlineButton } from "../ui/button";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { UsageLimitsSection } from "./UsageLimits";
import { UsagePlanLimits } from "./UsagePlanLimits";
import { UsageActivity } from "./UsageActivity";
import { UsagePriceOverrides } from "./UsagePriceOverrides";
import { UsageProviderChart } from "./UsageProviderChart";
import { UsageModelDialog } from "./UsageModelDialog";
import { UsageShareBar } from "./UsageShareBar";
import { UsageModelRow } from "./UsageModelRow";
import { UsageRetentionSettings } from "./UsageRetentionSettings";
import { UsageModelCards } from "~/mobile/UsageModelCards";
import { UsageLocalCompute } from "./UsageLocalCompute";
import { PhonePageBar } from "~/mobile/PhonePageBar";
import { USAGE_MODEL_EMPTY_CLS } from "../ui/usage-model-recipes";
import { useIsPhone } from "~/mobile/usePhone";
import { ProviderMark } from "./UsageProviderMark";
import {
  costTypeBoardSegments,
  modelShare,
  sortModelsByTokens,
  tokenTypeSegments,
} from "./usageBreakdown";
import {
  METRIC_OPTIONS,
  WINDOW_OPTIONS,
  resolveUsageShortcut,
  type UsageMetric,
} from "./usageShortcuts";
import {
  PROVIDER_ORDER,
  PROVIDER_PRESENTATION,
  providersWithUsage,
  rankProvidersByMetric,
} from "./usageProviders";
import {
  readUsagePagePreferences,
  saveUsagePagePreferences,
  type UsagePagePreferences,
} from "./usagePagePreferences";
import { PHONE_NOTE_CLS } from "~/components/ui/phone-recipes";
import { PhoneEmptyState } from "~/mobile/PhoneEmptyState";

function isUsageMetric(value: string | null | undefined): value is UsageMetric {
  return METRIC_OPTIONS.some((option) => option.value === value);
}

function isUsageWindowDays(value: number): value is UsagePagePreferences["windowDays"] {
  return WINDOW_OPTIONS.some((option) => option.days === value);
}

const providerLabel = (provider: UsageProviderKind) => PROVIDER_PRESENTATION[provider].label;

function usageLoading(
  showingKept: boolean,
  selectedEnvironments: Parameters<typeof usageLoadingState>[0],
  refreshingUsage: boolean,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
) {
  if (showingKept) {
    return { partial: true, everyProvider: true, providers: new Set<UsageProviderKind>() };
  }
  const state = usageLoadingState(selectedEnvironments, refreshingUsage);
  const providers = new Set([...state.providers].filter((p) => !hiddenProviders.has(p)));
  return {
    partial: state.everyProvider || providers.size > 0,
    everyProvider: state.everyProvider,
    providers,
  };
}

/** Keep dialog selection outside UsagePage so opening/closing rerenders only its host. */
const selectedUsageModelKeyAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("usage:selected-model-key"),
);

function selectUsageModel(key: string | null): void {
  appAtomRegistry.set(selectedUsageModelKeyAtom, key);
}

function UsageModelDialogHost({
  models,
  onSetPrice,
  ...dialogProps
}: Omit<Parameters<typeof UsageModelDialog>[0], "model" | "onSetPrice" | "onClose"> & {
  readonly models: MergedUsage["models"];
  readonly onSetPrice: (model: string) => void;
}) {
  const selectedKey = useAtomValue(selectedUsageModelKeyAtom);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- clears the shared selected-model atom on unmount
  useEffect(() => () => selectUsageModel(null), []);
  const model =
    selectedKey === null
      ? undefined
      : models.find((candidate) => `${candidate.provider}:${candidate.model}` === selectedKey);
  if (model === undefined) return null;
  return (
    <UsageModelDialog
      {...dialogProps}
      model={model}
      onSetPrice={() => {
        selectUsageModel(null);
        onSetPrice(model.model);
      }}
      onClose={() => selectUsageModel(null)}
    />
  );
}

export function UsagePage({ embedded = false }: { readonly embedded?: boolean } = {}) {
  const isPhone = useIsPhone();
  const [preferences, setPreferences] = useState(readUsagePagePreferences);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const shortcutTitle = (
    option: (typeof METRIC_OPTIONS)[number] | (typeof WINDOW_OPTIONS)[number],
  ) => {
    const shortcut = shortcutLabelForCommand(keybindings, option.command, {
      context: { usagePageOpen: true },
    });
    return shortcut ? `${option.label} (${shortcut})` : option.label;
  };
  const [windowSelection, setWindowSelection] = useState(() => ({
    days: preferences.windowDays,
    window: makeWindow(
      preferences.windowDays,
      undefined,
      preferences.windowDays === 1 ? "hour" : "day",
    ),
  }));
  const metric = preferences.metric;
  const showingLimits = metric === "limits";
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [limitsRefreshedAt, setLimitsNow] = useState(() => Date.now());
  // Reset countdowns and elapsed windows keep moving between refreshes.
  const minuteNow = useNowMinuteMs();
  const limitsNow = Math.max(limitsRefreshedAt, minuteNow);
  const refreshingRef = useRef(false);
  const [priceDialog, setPriceDialog] = useState<{ readonly model?: string } | null>(null);
  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =
    useState<ReadonlySet<EnvironmentId> | null>(null);
  // Identity-stable so kept usage survives a window switch instead of blanking to skeletons.
  const hiddenProviders = useMemo(
    () => new Set(preferences.hiddenProviders),
    [preferences.hiddenProviders],
  );
  const { days: windowDays, window } = windowSelection;
  const isPast24Hours = windowDays === 1;
  const {
    merged: answeredUsage,
    environments,
    selectedEnvironments,
    shown,
    isPartial,
    refresh,
  } = useUsage(window, selectedEnvironmentIds, hiddenProviders);
  const merged = shown?.merged ?? answeredUsage;
  const shownWindow = shown?.window ?? window;
  const shownHourly = shownWindow.resolution === "hour";
  const refreshingUsage = isRefreshing && !showingLimits;
  const showingKept = shown !== null && shown.window !== window;
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const retentionDays = Math.min(
    USAGE_RETENTION_MAX_DAYS,
    ...selectedEnvironments.map((environment) =>
      effectiveUsageRetentionDays(
        presentations.get(environment.environmentId)?.serverConfig?.settings.usageRetentionDays ??
          USAGE_RETENTION_DEFAULT_DAYS,
      ),
    ),
  );
  const cursorAccessEnvironments = hiddenProviders.has("cursor")
    ? []
    : cursorKeychainAccessEnvironments(selectedEnvironments);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const canReadDiagnostics = selectedEnvironments.some(
    (environment) => environment.canReadDiagnostics,
  );

  const updatePreferences = (patch: Partial<UsagePagePreferences>) => {
    const nextPreferences = { ...preferences, ...patch };
    setPreferences(nextPreferences);
    saveUsagePagePreferences(nextPreferences);
  };
  const selectWindow = (days: number) => {
    if (!isUsageWindowDays(days)) return;
    updatePreferences({ windowDays: days });
    setWindowSelection({
      days,
      window: makeWindow(days, undefined, days === 1 ? "hour" : "day"),
    });
  };
  const selectMetric = (nextMetric: UsageMetric) => {
    if (nextMetric === "limits") setLimitsNow(Date.now());
    updatePreferences({ metric: nextMetric });
  };
  const refreshLimits = (automatic = false, afterPending = false) =>
    // Settled so the timestamp still advances when a refresh throws.
    settlePromise(() =>
      Promise.all(
        Array.from(presentations, ([environmentId, presentation]) => {
          if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(environmentId)) return;
          if (presentation.connection.phase === "connected" && presentation.serverConfig !== null) {
            return refreshUsageLimits(
              environmentId,
              () => refreshProviders({ environmentId, input: {} }),
              automatic,
              afterPending,
            );
          }
        }),
      ),
    ).then((result) => {
      setLimitsNow(Date.now());
      if (!AsyncResult.isSuccess(result)) throw Cause.squash(result.cause);
    });
  const onUsageKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      isCommandPaletteOpen() ||
      isModelPickerOpen()
    )
      return;

    const command = resolveUsageShortcut(event, keybindings);
    const metricOption = METRIC_OPTIONS.find((option) => option.command === command);
    const periodOption = WINDOW_OPTIONS.find((option) => option.command === command);
    if (!metricOption && !periodOption) return;

    event.preventDefault();
    event.stopPropagation();
    if (metricOption) selectMetric(metricOption.value);
    if (periodOption && !showingLimits) selectWindow(periodOption.days);
  });

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- window capture keydown listener for usage metric and period shortcuts
  useEffect(() => {
    globalThis.window.addEventListener("keydown", onUsageKeyDown, true);
    return () => globalThis.window.removeEventListener("keydown", onUsageKeyDown, true);
  }, []);

  const refreshWindow = () => {
    if (refreshingRef.current) return;

    if (showingLimits) {
      refreshingRef.current = true;
      setIsRefreshing(true);
      void refreshLimits().finally(() => {
        refreshingRef.current = false;
        setIsRefreshing(false);
      });
      return;
    }
    const nextWindow = makeWindow(windowDays, undefined, isPast24Hours ? "hour" : "day");
    if (
      nextWindow.sinceDay !== window.sinceDay ||
      nextWindow.untilDay !== window.untilDay ||
      nextWindow.sinceTime !== window.sinceTime ||
      nextWindow.untilTime !== window.untilTime
    ) {
      setWindowSelection({ days: windowDays, window: nextWindow });
    }
    refreshingRef.current = true;
    setIsRefreshing(true);
    void refresh(nextWindow).finally(() => {
      refreshingRef.current = false;
      setIsRefreshing(false);
    });
  };
  const connectedLimitsEnvironments = [...presentations]
    .filter(
      ([environmentId, presentation]) =>
        presentation.connection.phase === "connected" &&
        presentation.serverConfig !== null &&
        (selectedEnvironmentIds === null || selectedEnvironmentIds.has(environmentId)),
    )
    .map(([environmentId]) => environmentId)
    .sort()
    .join(",");
  const autoRefreshLimits = useEffectEvent(() => {
    void refreshLimits(true);
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- refreshes provider limits from the server when the connected environment set changes
  useEffect(() => {
    if (showingLimits && connectedLimitsEnvironments) autoRefreshLimits();
  }, [showingLimits, connectedLimitsEnvironments]);

  const days = enumerateDays(shownWindow.sinceDay, shownWindow.untilDay);
  const hours =
    shownWindow.sinceTime === undefined || shownWindow.untilTime === undefined
      ? []
      : enumerateHourStarts(shownWindow.sinceTime, shownWindow.untilTime);
  const showChatGptSharing =
    !hiddenProviders.has("codex") &&
    [...presentationsWithProviders].some(
      ([id, presentation]) =>
        (selectedEnvironmentIds === null || selectedEnvironmentIds.has(id)) &&
        (presentation.serverConfig?.providers ?? []).some(usesChatGptSharing),
    );

  const windowLabel =
    shownHourly && shownWindow.sinceTime !== undefined && shownWindow.untilTime !== undefined
      ? `${formatDateTimeShort(shownWindow.sinceTime, shownWindow.timeZone, hour12)} to ${formatDateTimeShort(shownWindow.untilTime, shownWindow.timeZone, hour12)}`
      : `${formatDayShort(shownWindow.sinceDay)} to ${formatDayShort(shownWindow.untilDay)}`;
  const refreshButton = (
    <Button
      onClick={refreshWindow}
      aria-label={showingLimits ? "Refresh limits" : "Refresh usage"}
      aria-busy={isRefreshing}
      disabled={isRefreshing || (!showingLimits && !canReadDiagnostics)}
      size="icon-sm"
      variant="ghost"
      className="max-phone:-mr-3.5 max-phone:size-11"
    >
      <RefreshIcon size="sm" refreshing={isRefreshing} />
    </Button>
  );
  const usageFilters = (
    <>
      <UsageEnvironmentFilter
        environments={environments}
        selectedEnvironments={selectedEnvironments}
        selectedEnvironmentIds={selectedEnvironmentIds}
        onSelectionChange={setSelectedEnvironmentIds}
        showUsageStatus={!showingLimits}
        refreshing={refreshingUsage}
        isPartial={isPartial}
        duplicateSources={merged.duplicateSources}
        contractMismatches={merged.contractMismatches}
        onOpenModelPrices={() => setPriceDialog({})}
      />
      <UsageProviderFilter
        hiddenProviders={hiddenProviders}
        onChange={(next) => updatePreferences({ hiddenProviders: next })}
      />
    </>
  );
  const usageControls = (
    <div className="flex min-w-0 flex-wrap items-center gap-2 max-phone:contents">
      {showingLimits ? null : (
        <ToggleGroup
          aria-label="Usage period"
          className="max-phone:order-2 max-phone:w-full max-phone:*:h-11 max-phone:*:flex-1"
          variant="segmented"
          value={[String(windowDays)]}
          onValueChange={(next) => {
            const value = next[0];
            if (value) selectWindow(Number(value));
          }}
        >
          {WINDOW_OPTIONS.map((option) => (
            <Toggle key={option.days} value={String(option.days)} title={shortcutTitle(option)}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
      )}
      <ToggleGroup
        aria-label="Usage metric"
        className="max-phone:order-3 max-phone:w-full max-phone:*:h-11 max-phone:*:flex-1"
        variant="segmented"
        value={[metric]}
        onValueChange={(next) => {
          const value = next[0];
          if (isUsageMetric(value)) selectMetric(value);
        }}
      >
        {METRIC_OPTIONS.map((option) => (
          <Toggle key={option.value} value={option.value} title={shortcutTitle(option)}>
            {option.label}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
  const usageActions = (
    <div className="flex min-w-0 flex-wrap items-center gap-2 max-phone:gap-x-4">
      {usageFilters}
      <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2 max-phone:contents">
        {usageControls}
      </div>
    </div>
  );

  const body = (
    <>
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          {showingLimits ? null : (
            <>
              {embedded ? null : (
                <p className="mt-1 max-w-[62ch] text-sm leading-5 text-secondary-foreground">
                  What your Claude Code and Codex sessions on this machine would cost at API prices.
                  Houston reads their transcripts locally; nothing is sent anywhere.
                </p>
              )}
              <p className="mt-1 text-xs leading-4 text-muted-foreground">{windowLabel}</p>
            </>
          )}
        </div>
      </div>
      {isPhone ? usageActions : null}
      {selectedEnvironments.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {environments.length === 0
            ? `Connect an environment to see ${showingLimits ? "limits" : "usage"}.`
            : `Select an environment to see ${showingLimits ? "limits" : "usage"}.`}
        </p>
      ) : showingLimits ? (
        <UsageLimitsSection
          selectedEnvironmentIds={selectedEnvironmentIds}
          hiddenProviders={hiddenProviders}
          now={limitsNow}
          cursorPrompt={
            cursorAccessEnvironments.length > 0 ? (
              <CursorEnableLimits
                environments={cursorAccessEnvironments}
                onEnabled={() => {
                  void refresh();
                  void refreshLimits(false, true);
                }}
              />
            ) : null
          }
        />
      ) : shown === null ? (
        <UsageSkeleton />
      ) : !canReadDiagnostics ? (
        <div className="space-y-2 py-12 text-center text-sm text-muted-foreground">
          {selectedEnvironments.map((environment) => (
            <p key={environment.environmentId}>
              {selectedEnvironments.length > 1 ? `${environment.label}: ` : null}
              {environment.error}
            </p>
          ))}
        </div>
      ) : (
        <UsageOverview
          merged={merged}
          shownWindow={shownWindow}
          hour12={hour12}
          days={days}
          hours={hours}
          retentionDays={retentionDays}
          showingKept={showingKept}
          metric={metric === "tokens" ? "tokens" : "cost"}
          selectedEnvironments={selectedEnvironments}
          selectedEnvironmentIds={selectedEnvironmentIds}
          hiddenProviders={hiddenProviders}
          refreshingUsage={refreshingUsage}
          cursorAccessEnvironments={cursorAccessEnvironments}
          showChatGptSharing={showChatGptSharing}
          onCursorEnabled={() => {
            void refresh();
            void refreshLimits(false, true);
          }}
          onSelectModel={selectUsageModel}
          now={limitsNow}
        />
      )}
    </>
  );
  const dialogs = (
    <>
      {showingLimits ? null : (
        <UsageModelDialogHost
          models={merged.models}
          environments={selectedEnvironments}
          metric={metric === "tokens" ? "tokens" : "cost"}
          chartWindow={{
            days,
            hours,
            resolution: shownHourly ? "hour" : "day",
            timeZone: shownWindow.timeZone,
            referenceTime: shownWindow.untilTime,
            hour12,
          }}
          onSetPrice={(model) => setPriceDialog({ model })}
        />
      )}
      {priceDialog ? (
        <UsagePriceOverrides
          usage={environments}
          initialSelectedEnvironmentIds={selectedEnvironmentIds}
          initialModel={priceDialog.model}
          onOpenChange={(open) => {
            if (!open) setPriceDialog(null);
          }}
        />
      ) : null}
    </>
  );

  // Inside Settings the page is a column of its own: the controls lead it, and the board sizes
  // against that column rather than the window.
  if (embedded) {
    return (
      <div className="@container/usage flex min-w-0 flex-col gap-7">
        <div data-usage-controls="" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">
          {usageFilters}
          <div className="ms-auto flex min-w-0 flex-wrap items-center gap-2">
            {usageControls}
            {refreshButton}
          </div>
        </div>
        <div data-usage-body="" className="flex min-w-0 flex-col gap-7">
          {body}
        </div>
        <UsageRetentionSettings />
        {dialogs}
      </div>
    );
  }

  return (
    <SidebarInset className="min-h-0 overflow-hidden overscroll-y-none">
      {isPhone ? (
        <PhonePageBar title="Usage">{refreshButton}</PhonePageBar>
      ) : (
        <WorkspacePageHeader desktop={isDesktopHost}>
          <WorkspaceBreadcrumb ariaLabel="Usage breadcrumb" className="min-w-0">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">Usage</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {usageFilters}
          <div className="min-w-0 flex-1" />
          {usageControls}
          {refreshButton}
        </WorkspacePageHeader>
      )}

      <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto max-phone:[scrollbar-gutter:auto]">
        <WorkspacePageContainer
          width="wide"
          className="@container/usage gap-7 max-phone:gap-4 max-phone:px-4"
        >
          {body}
        </WorkspacePageContainer>
      </div>
      {dialogs}
    </SidebarInset>
  );
}

type AgentSummaryRow =
  | { readonly kind: "usage"; readonly provider: UsageProviderKind }
  | { readonly kind: "enable"; readonly environment: EnvironmentUsageStatus };

function UsageOverview({
  merged,
  shownWindow,
  hour12,
  days,
  hours,
  retentionDays,
  showingKept,
  metric,
  selectedEnvironments,
  selectedEnvironmentIds,
  hiddenProviders,
  refreshingUsage,
  cursorAccessEnvironments,
  showChatGptSharing,
  onCursorEnabled,
  onSelectModel,
  now,
}: {
  readonly merged: MergedUsage;
  readonly shownWindow: UsageSummaryInput;
  readonly hour12: boolean;
  readonly days: readonly string[];
  readonly hours: readonly string[];
  readonly retentionDays: number;
  readonly showingKept: boolean;
  readonly metric: "tokens" | "cost";
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly refreshingUsage: boolean;
  readonly cursorAccessEnvironments: readonly EnvironmentUsageStatus[];
  readonly showChatGptSharing: boolean;
  readonly onCursorEnabled: () => void;
  readonly onSelectModel: (key: string) => void;
  readonly now: number;
}) {
  const [breakdown, setBreakdown] = useState<"model" | "time">("model");
  const isPhone = useIsPhone();
  const shownHourly = shownWindow.resolution === "hour";
  const loading = usageLoading(showingKept, selectedEnvironments, refreshingUsage, hiddenProviders);
  // Copy the primitive; JSX reads of loading.partial would merge all derivations into one compiler cache
  // scope.
  const loadingPartial = loading.partial === true;
  const loadingProviders = new Set(
    PROVIDER_ORDER.filter((provider) => loading.everyProvider || loading.providers.has(provider)),
  );
  const providersWithData = new Set(providersWithUsage(merged.providers));
  // Only loading.providers excludes hidden providers without data. Filter a fresh array so the compiler can
  // cache independently.
  const activeProviders = [...PROVIDER_ORDER].filter(
    (provider) => providersWithData.has(provider) || loading.providers.has(provider),
  );
  const chartLoadingProviders = new Set(
    activeProviders.filter((provider) => loadingProviders.has(provider)),
  );
  const sourceMessages = usageSourceMessages(
    selectedEnvironments.flatMap(
      (environment) =>
        environment.summary?.sources.filter(
          (source) => !hiddenProviders.has(source.fingerprint.provider),
        ) ?? [],
    ),
  );
  const breakdownPeriods: readonly (DailyTotals | HourlyTotals)[] = (
    shownHourly ? merged.hourly : merged.daily
  ).toReversed();
  const breakdownModels =
    breakdown === "model" && metric === "tokens"
      ? sortModelsByTokens(merged.models)
      : merged.models;
  const rankedProviders = rankProvidersByMetric(activeProviders, merged.providers, metric);
  const cursorInsertAt =
    Math.max(rankedProviders.indexOf("codex"), rankedProviders.indexOf("claude")) + 1;
  const cacheReadShare = merged.totalTokens > 0 ? merged.cachedInputTokens / merged.totalTokens : 0;
  const averageCostPerDay = merged.costUsd / Math.max(days.length, 1);
  const summaryRows: ReadonlyArray<AgentSummaryRow> = [
    ...rankedProviders
      .slice(0, cursorInsertAt)
      .map((provider) => ({ kind: "usage" as const, provider })),
    ...cursorAccessEnvironments.map((environment) => ({ kind: "enable" as const, environment })),
    ...rankedProviders
      .slice(cursorInsertAt)
      .map((provider) => ({ kind: "usage" as const, provider })),
  ];

  // A phone has no room for a board of zeroes, so an empty window says so in one line.
  const noUsage =
    isPhone &&
    !loadingPartial &&
    merged.sessions === 0 &&
    merged.totalTokens === 0 &&
    merged.costUsd === 0 &&
    merged.models.length === 0;

  if (noUsage) {
    return (
      <div className="flex flex-col gap-6">
        {sourceMessages.map((message) => (
          <p key={message} className={PHONE_NOTE_CLS}>
            {message}
          </p>
        ))}
        <PhoneEmptyState data-usage-empty="" title="No usage in this window" className="py-12">
          Sessions you run will show up here.
        </PhoneEmptyState>
        <UsagePlanLimits
          selectedEnvironmentIds={
            new Set(selectedEnvironments.map((environment) => environment.environmentId))
          }
          hiddenProviders={hiddenProviders}
          now={now}
        />
      </div>
    );
  }

  return (
    <div aria-busy={loadingPartial} className="flex flex-col gap-6">
      {sourceMessages.map((message) => (
        <p key={message} className="mb-4 text-sm text-muted-foreground">
          {message}
        </p>
      ))}
      <section className="grid grid-cols-1 gap-3 @2xl/usage:grid-cols-2 @3xl/usage:grid-cols-4">
        <Metric
          loading={loadingPartial}
          label="API-equivalent cost"
          value={formatUsd(merged.costUsd)}
          detail={`${formatSessions(merged.sessions)} · ${formatUsd(averageCostPerDay)} a day`}
        />
        <Metric
          loading={loadingPartial}
          label="Tokens processed"
          value={formatTokens(merged.totalTokens)}
          detail={`${formatPercent(cacheReadShare)} read from cache`}
        />
        <Metric
          loading={loadingPartial}
          label="Output tokens"
          value={formatTokens(merged.outputTokens)}
          detail={`${formatTokens(merged.uncachedInputTokens)} uncached input`}
        />
        <Metric
          loading={loadingPartial}
          label="Saved by caching"
          value={formatUsd(merged.costQuality.cacheSavingsUsd)}
          detail="against full input prices"
        />
      </section>

      <section className="flex min-w-0 flex-col gap-4 rounded-[10px] border border-border bg-card p-5 max-phone:p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-[13px] leading-[18px] font-semibold text-[var(--t1)]">
            {metric === "tokens" ? "Tokens per" : "Cost per"} {shownHourly ? "hour" : "day"}
          </h2>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--houston)]">
            {activeProviders.map((provider) => (
              <span key={provider} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 rounded-full"
                  style={{ backgroundColor: PROVIDER_PRESENTATION[provider].color }}
                />
                {PROVIDER_PRESENTATION[provider].label}
              </span>
            ))}
          </div>
        </div>
        <UsageProviderChart
          providers={activeProviders}
          loadingProviders={chartLoadingProviders}
          days={days}
          daily={merged.daily}
          hours={hours}
          hourly={merged.hourly}
          metric={metric}
          referenceTime={shownWindow.untilTime}
          resolution={shownHourly ? "hour" : "day"}
          timeZone={shownWindow.timeZone}
          hour12={hour12}
        />
      </section>

      <div className="grid gap-3 @4xl/usage:grid-cols-2 @4xl/usage:items-start">
        <ByAgentCard
          mode={metric === "tokens" ? "tokens" : "cost"}
          merged={merged}
          loadingPartial={loadingPartial}
          loadingProviders={loadingProviders}
          providersWithData={providersWithData}
          rows={summaryRows}
          selectedEnvironments={selectedEnvironments}
          showChatGptSharing={showChatGptSharing}
          onCursorEnabled={onCursorEnabled}
        />
        {metric === "tokens" ? (
          <section className="flex min-w-0 flex-col gap-3 rounded-[10px] border border-border bg-card p-5 max-phone:p-4">
            <UsageShareBar
              label="Tokens by type"
              segments={tokenTypeSegments(merged)}
              format={formatTokens}
            />
          </section>
        ) : merged.totalTokens > 0 ? (
          <WhereCostGoesCard merged={merged} />
        ) : null}
      </div>

      <UsagePlanLimits
        selectedEnvironmentIds={
          new Set(selectedEnvironments.map((environment) => environment.environmentId))
        }
        hiddenProviders={hiddenProviders}
        now={now}
      />

      <UsageActivity
        timeZone={shownWindow.timeZone}
        untilDay={shownWindow.untilDay}
        retentionDays={retentionDays}
        selectedEnvironmentIds={selectedEnvironmentIds}
        hiddenProviders={hiddenProviders}
      />

      <UsageLocalCompute
        environments={selectedEnvironments.map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.label,
        }))}
      />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[13px] leading-[18px] font-semibold text-[var(--t1)]">Breakdown</h2>
          <ToggleGroup
            aria-label="Usage breakdown"
            className="max-phone:*:h-11"
            variant="segmented"
            value={[breakdown]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "model" || value === "time") setBreakdown(value);
            }}
          >
            {(
              [
                { value: "model", label: "By model" },
                { value: "time", label: shownHourly ? "By hour" : "By day" },
              ] as const
            ).map((option) => (
              <Toggle key={option.value} value={option.value}>
                {option.label}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>

        <div className="overflow-hidden rounded-[10px] border border-border bg-card">
          {breakdown === "model" ? (
            isPhone ? (
              breakdownModels.length === 0 ? (
                <p className={USAGE_MODEL_EMPTY_CLS}>No activity in this window.</p>
              ) : (
                <UsageModelCards
                  models={breakdownModels}
                  metric={metric === "tokens" ? "tokens" : "cost"}
                  loadingProviders={loadingProviders}
                  onSelectModel={onSelectModel}
                />
              )
            ) : (
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="h-8 text-right text-xs text-[var(--houston)]">
                    <th className="px-4 text-left font-medium">Model</th>
                    <th className="w-20 px-4 font-medium">Tokens</th>
                    <th className="w-[100px] px-4 font-medium">Cost</th>
                    <th className="w-40 px-4 font-medium">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdownModels.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-muted-foreground">
                        No activity in this window.
                      </td>
                    </tr>
                  ) : (
                    breakdownModels.map((model) => (
                      <UsageModelRow
                        key={`${model.provider}:${model.model}`}
                        loading={loadingProviders.has(model.provider)}
                        metric={metric === "tokens" ? "tokens" : "cost"}
                        model={model}
                        onSelectModel={onSelectModel}
                      />
                    ))
                  )}
                </tbody>
              </table>
            )
          ) : (
            <div
              className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              role="region"
              aria-label="Usage breakdown by time"
              tabIndex={0}
            >
              <table className="w-full text-sm whitespace-nowrap">
                <colgroup>
                  <col className="w-2/5" />
                </colgroup>
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pl-2 font-normal">{shownHourly ? "Hour" : "Day"}</th>
                    {activeProviders.map((provider) => (
                      <th key={provider} className="py-2 pl-4 text-right font-normal">
                        {PROVIDER_PRESENTATION[provider].label}
                      </th>
                    ))}
                    <th className="py-2 pl-4 text-right font-normal">Total</th>
                    <th className="py-2 pr-2 pl-4 text-right font-normal">Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdownPeriods.length === 0 ? (
                    <tr>
                      <td
                        colSpan={activeProviders.length + 3}
                        className="py-6 text-center text-muted-foreground"
                      >
                        No activity in this window.
                      </td>
                    </tr>
                  ) : (
                    breakdownPeriods.map((period) => (
                      <tr
                        key={"hourStart" in period ? period.hourStart : period.day}
                        className="border-b border-border/50 transition-colors hover:bg-muted/50"
                      >
                        <td className="py-2 pl-2 text-foreground">
                          {"hourStart" in period
                            ? formatHourShort(period.hourStart, shownWindow.timeZone, hour12)
                            : formatDayShort(period.day)}
                        </td>
                        {activeProviders.map((provider) => (
                          <td
                            key={provider}
                            className={cn(
                              "py-2 pl-4 text-right text-muted-foreground tabular-nums",
                              figureClass(loadingProviders.has(provider)),
                            )}
                          >
                            {formatUsd(period.byProvider.get(provider)?.costUsd ?? 0)}
                          </td>
                        ))}
                        <td
                          className={cn(
                            "py-2 pl-4 text-right text-foreground tabular-nums",
                            figureClass(loadingPartial),
                          )}
                        >
                          {formatUsd(period.costUsd)}
                        </td>
                        <td
                          className={cn(
                            "py-2 pr-2 pl-4 text-right text-muted-foreground tabular-nums",
                            figureClass(loadingPartial),
                          )}
                        >
                          {formatTokens(period.totalTokens)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
      <UsageSourceFootnote environments={selectedEnvironments} />
    </div>
  );
}

function ByAgentCard({
  mode,
  merged,
  loadingPartial,
  loadingProviders,
  providersWithData,
  rows,
  selectedEnvironments,
  showChatGptSharing,
  onCursorEnabled,
}: {
  readonly mode: "cost" | "tokens";
  readonly merged: MergedUsage;
  readonly loadingPartial: boolean;
  readonly loadingProviders: ReadonlySet<UsageProviderKind>;
  readonly providersWithData: ReadonlySet<UsageProviderKind>;
  readonly rows: ReadonlyArray<AgentSummaryRow>;
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly showChatGptSharing: boolean;
  readonly onCursorEnabled: () => void;
}) {
  return (
    <section className="rounded-[10px] border border-border bg-card">
      <h2 className="px-4 pb-1 pt-3 text-[13px] leading-[18px] font-semibold text-[var(--t1)]">
        By agent
      </h2>
      {rows.map((row) => {
        if (row.kind === "enable") {
          return (
            <div
              key={`enable:${row.environment.environmentId}`}
              className="border-t border-border px-4 py-2.5"
            >
              <CursorEnableRow
                environmentId={row.environment.environmentId}
                label={row.environment.label}
                showEnvironment={selectedEnvironments.length > 1}
                onEnabled={onCursorEnabled}
              />
            </div>
          );
        }
        const provider = row.provider;
        const totals = merged.providers.find((entry) => entry.provider === provider);
        const share = mode === "cost" ? (totals?.costShare ?? 0) : (totals?.tokenShare ?? 0);
        const providerSessions = totals?.sessions ?? 0;
        const providerLoading = loadingProviders.has(provider);
        const awaitingData = providerLoading && !providersWithData.has(provider);
        return (
          <div key={provider} className="border-t border-border px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden
                className="inline-grid size-5 shrink-0 place-items-center rounded-[5px] border border-border"
              >
                <ProviderMark provider={provider} className="size-3" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-medium text-[var(--t1)]">
                  {PROVIDER_PRESENTATION[provider].label}
                </span>
                <span
                  className={cn(
                    "text-xs text-[var(--houston)] tabular-nums",
                    figureClass(providerLoading),
                    awaitingData && "invisible",
                  )}
                >
                  {awaitingData
                    ? ""
                    : `${formatSessions(providerSessions)} · ${formatTokens(totals?.totalTokens ?? 0)} tokens`}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end">
                <span
                  className={cn(
                    "text-[13px] font-medium text-[var(--t1)] tabular-nums",
                    figureClass(providerLoading),
                  )}
                >
                  {awaitingData
                    ? "-"
                    : mode === "cost"
                      ? formatUsd(totals?.costUsd ?? 0)
                      : formatTokens(totals?.totalTokens ?? 0)}
                </span>
                <span
                  className={cn(
                    "text-xs text-[var(--houston)] tabular-nums",
                    figureClass(providerLoading),
                    awaitingData && "invisible",
                  )}
                >
                  {awaitingData ? "" : formatPercent(share)}
                </span>
              </span>
            </div>
            <span
              aria-hidden
              className="mt-1.5 block h-1 w-full overflow-hidden rounded-full bg-border"
            >
              <span
                className={cn("block h-full rounded-full", figureClass(providerLoading))}
                style={{
                  width: `${Math.min(100, Math.max(0, share * 100))}%`,
                  backgroundColor: PROVIDER_PRESENTATION[provider].color,
                }}
              />
            </span>
          </div>
        );
      })}
      {showChatGptSharing ? (
        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-[var(--houston)]">
          <span>ChatGPT shared usage</span>
          <ChatGptUsageButton size="xs" />
        </div>
      ) : null}
    </section>
  );
}

function WhereCostGoesCard({ merged }: { readonly merged: MergedUsage }) {
  const segments = costTypeBoardSegments(merged.categoryCost).filter(
    (segment) => segment.value > 0,
  );
  const segmentTotal = segments.reduce((total, segment) => total + segment.value, 0);
  const total = merged.costUsd > 0 ? merged.costUsd : segmentTotal;
  if (segments.length === 0 || total <= 0) return null;
  const speedUpgrade = merged.speedCost.fast + merged.speedCost.ultrafast;
  const cacheSavings = merged.costQuality.cacheSavingsUsd;
  return (
    <section className="grid gap-3 rounded-[10px] border border-border bg-card p-5 max-phone:p-4">
      <h2 className="text-[13px] leading-[18px] font-semibold text-[var(--t1)]">
        Where the cost goes
      </h2>
      <span
        className="flex h-2.5 gap-0.5 overflow-hidden rounded-[5px]"
        aria-label={`Where the cost goes, total ${formatUsd(total)}`}
      >
        {segments.map((segment) => (
          <i
            key={segment.label}
            aria-hidden
            className="block"
            style={{ width: `${(segment.value / total) * 100}%`, backgroundColor: segment.color }}
          />
        ))}
      </span>
      <div className="grid gap-1.5">
        {segments.map((segment) => {
          const share = Math.round((segment.value / total) * 100);
          return (
            <span key={segment.label} className="flex items-center gap-2 text-xs leading-4">
              <i
                aria-hidden
                className="size-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: segment.color }}
              />
              <span className="flex-1 text-[var(--t2)]">{segment.label}</span>
              <span className="w-12 text-right text-[var(--houston)] tabular-nums">{share}%</span>
              <span className="w-20 text-right text-[var(--t1)] tabular-nums">
                {formatUsd(segment.value)}
              </span>
            </span>
          );
        })}
      </div>
      {speedUpgrade > 0 || cacheSavings > 0 ? (
        <p className="border-t border-border pt-2 text-xs leading-4 text-[var(--houston)]">
          {speedUpgrade > 0 ? `Fast mode added ${formatUsd(speedUpgrade)}.` : ""}
          {speedUpgrade > 0 && cacheSavings > 0 ? " " : ""}
          {cacheSavings > 0
            ? `Caching saved ${formatUsd(cacheSavings)} against full input prices.`
            : ""}
        </p>
      ) : null}
    </section>
  );
}

function UsageSourceFootnote({
  environments,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
}) {
  const sources = new Map<string, { path: string; sessions: number }>();
  for (const environment of environments) {
    for (const source of environment.summary?.sources ?? []) {
      if (source.fingerprint.provider !== "claude" && source.fingerprint.provider !== "codex") {
        continue;
      }
      if (source.distinctSessions === 0) continue;
      const path = source.fingerprint.resolvedHomePath;
      const seen = sources.get(path);
      sources.set(path, {
        path,
        sessions: Math.max(seen?.sessions ?? 0, source.distinctSessions),
      });
    }
  }
  if (sources.size === 0) return null;
  return (
    <p className="px-1 text-xs leading-4 text-[var(--houston)]">
      Read from{" "}
      {[...sources.values()]
        .sort((left, right) => left.path.localeCompare(right.path))
        .map((source) => `${source.path} (${formatSessions(source.sessions)})`)
        .join(" and ")}
      . Costs are estimates at API list prices; a subscription is billed differently.
    </p>
  );
}

const CURSOR_KEYCHAIN_COPY = "Requires access to your Cursor login in macOS Keychain.";

function CursorEnableButton({
  environmentId,
  label,
  onEnabled,
  tooltip,
  buttonText = "Enable",
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly onEnabled: () => void;
  readonly tooltip: boolean;
  readonly buttonText?: string;
}) {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "enable Cursor account usage",
  });
  const [pending, setPending] = useState(false);
  const enable = async () => {
    setPending(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { cursorKeychainUsageEnabled: true } },
    });
    if (result._tag === "Success") onEnabled();
    setPending(false);
  };
  const button = tooltip ? (
    <InlineButton
      disabled={pending}
      aria-busy={pending}
      aria-label={`Enable Cursor usage from ${label}`}
      onClick={() => void enable()}
    >
      {buttonText}
    </InlineButton>
  ) : (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      aria-busy={pending}
      aria-label={`Enable Cursor usage from ${label}`}
      onClick={() => void enable()}
    >
      {buttonText}
    </Button>
  );
  if (!tooltip) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>{CURSOR_KEYCHAIN_COPY}</TooltipPopup>
    </Tooltip>
  );
}

function CursorEnableRow({
  environmentId,
  label,
  showEnvironment,
  onEnabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly showEnvironment: boolean;
  readonly onEnabled: () => void;
}) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 text-sm">
      <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: PROVIDER_PRESENTATION.cursor.color }}
        />
        <ProviderMark provider="cursor" className="size-4" />
        <span className="truncate">Cursor{showEnvironment ? ` · ${label}` : ""}</span>
      </span>
      <CursorEnableButton
        environmentId={environmentId}
        label={label}
        onEnabled={onEnabled}
        tooltip
      />
    </div>
  );
}

function CursorEnableLimits({
  environments,
  onEnabled,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly onEnabled: () => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderInstanceIcon
          driverKind={ProviderDriverKind.make("cursor")}
          displayName="Cursor"
          indicatorBackground="var(--background)"
          className="size-5"
          iconClassName="size-4 text-foreground/80"
        />
        Cursor
      </h2>
      <div className="flex flex-col items-start gap-3 rounded-lg border border-border/60 p-4">
        <p className="text-xs text-muted-foreground">{CURSOR_KEYCHAIN_COPY}</p>
        <div className="flex flex-wrap gap-2">
          {environments.map((environment) => (
            <CursorEnableButton
              key={environment.environmentId}
              environmentId={environment.environmentId}
              label={environment.label}
              buttonText={environments.length > 1 ? `Enable on ${environment.label}` : "Enable"}
              onEnabled={onEnabled}
              tooltip={false}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function figureClass(loading: boolean) {
  return cn("transition-opacity", loading && "opacity-40 delay-150");
}

function Metric({
  label,
  value,
  detail,
  loading,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail?: string;
  readonly loading: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card px-5 py-4 max-phone:px-4">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span
        className={cn("text-stat font-semibold text-foreground tabular-nums", figureClass(loading))}
      >
        {value}
      </span>
      {detail === undefined ? null : (
        <span className="text-xs text-muted-foreground">{detail}</span>
      )}
    </div>
  );
}

function UsageCoverageNotice({
  environments,
  duplicateSources,
  contractMismatches,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly duplicateSources: readonly string[];
  readonly contractMismatches: MergedUsage["contractMismatches"];
}) {
  const failed = environments.filter((environment) => environment.error !== null);
  const mismatchByEnvironment = new Map(
    contractMismatches.map((mismatch) => [mismatch.environmentId, mismatch]),
  );
  const incompatible = environments.flatMap((environment) => {
    const mismatch = mismatchByEnvironment.get(environment.environmentId);
    return mismatch === undefined ? [] : [{ environment, mismatch }];
  });
  if (failed.length === 0 && incompatible.length === 0 && duplicateSources.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1 border-t border-border px-2 py-2 text-xs text-muted-foreground">
      {failed.map((environment) => (
        <span key={environment.label}>
          {environment.label}: {environment.error}
        </span>
      ))}
      {incompatible.map(({ environment, mismatch }) => (
        <span key={environment.environmentId}>
          {formatUsageContractMismatch(environment.label, mismatch)}
        </span>
      ))}
      {duplicateSources.length > 0 ? (
        <span>
          Counted once across environments sharing a transcript directory:{" "}
          {duplicateSources.join(", ")}
        </span>
      ) : null}
    </div>
  );
}

function UsageEnvironmentFilter({
  environments,
  selectedEnvironments,
  selectedEnvironmentIds,
  onSelectionChange,
  showUsageStatus,
  refreshing,
  isPartial,
  duplicateSources,
  contractMismatches,
  onOpenModelPrices,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly onSelectionChange: (ids: ReadonlySet<EnvironmentId> | null) => void;
  readonly showUsageStatus: boolean;
  readonly refreshing: boolean;
  readonly isPartial: boolean;
  readonly duplicateSources: readonly string[];
  readonly contractMismatches: MergedUsage["contractMismatches"];
  readonly onOpenModelPrices: () => void;
}) {
  const allSelected = selectedEnvironmentIds === null;
  const label = allSelected
    ? "All environments"
    : selectedEnvironments.length === 1
      ? selectedEnvironments[0]!.label
      : `${selectedEnvironments.length} environments`;
  const hasIssue =
    selectedEnvironments.some((environment) => environment.error !== null) ||
    contractMismatches.length > 0;

  return (
    <Menu>
      <MenuTrigger
        render={<InlineButton />}
        className="group/usage-environment min-w-0 max-w-full max-phone:inline-flex max-phone:min-h-11 max-phone:items-center"
      >
        <WorkspaceBreadcrumbText>{label}</WorkspaceBreadcrumbText>
        <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
          {showUsageStatus && hasIssue ? (
            <CircleAlertIcon
              className="size-3.5 text-warning-foreground"
              aria-label="Some environments could not report usage"
            />
          ) : (
            <ChevronDownIcon
              className="size-3.5 opacity-60 transition-opacity group-hover/usage-environment:opacity-100 group-focus-visible/usage-environment:opacity-100 group-data-popup-open/usage-environment:opacity-100"
              aria-hidden
            />
          )}
        </span>
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuCheckboxItem
          checked={allSelected}
          closeOnClick={false}
          onCheckedChange={(checked) => onSelectionChange(checked ? null : new Set())}
        >
          All environments
        </MenuCheckboxItem>
        <MenuSeparator />
        {environments.map((environment) => {
          const checked =
            selectedEnvironmentIds === null ||
            selectedEnvironmentIds.has(environment.environmentId);
          const progress = usageEnvironmentProgress(environment, refreshing);
          const status =
            environment.error !== null
              ? "Unavailable"
              : environment.summary !== null &&
                  !isCompatibleUsageContractVersion(
                    environment.summary.contractVersion,
                    USAGE_CONTRACT_VERSION,
                  )
                ? "Update required"
                : !environment.isConnected
                  ? "Connecting…"
                  : progress.phase === "loading"
                    ? "Scanning…"
                    : progress.phase === "stale"
                      ? "Refreshing…"
                      : progress.phase === "partway"
                        ? updatingProvidersLabel(progress.providers, providerLabel)
                        : "Ready";
          return (
            <MenuCheckboxItem
              key={environment.environmentId}
              checked={checked}
              closeOnClick={false}
              onCheckedChange={(nextChecked) => {
                const next = new Set(selectedEnvironments.map((entry) => entry.environmentId));
                if (nextChecked) next.add(environment.environmentId);
                else next.delete(environment.environmentId);
                onSelectionChange(next.size === environments.length ? null : next);
              }}
            >
              <span className="flex min-w-0 items-center gap-3">
                <span className="min-w-0 flex-1 truncate">{environment.label}</span>
                {showUsageStatus ? (
                  <span
                    className={cn(
                      "shrink-0 text-xs text-muted-foreground",
                      environment.error !== null && "text-destructive",
                    )}
                  >
                    {status}
                  </span>
                ) : null}
              </span>
            </MenuCheckboxItem>
          );
        })}
        {environments.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">No environments connected.</p>
        ) : null}
        {showUsageStatus && isPartial ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            Totals are partial while selected environments scan.
          </p>
        ) : null}
        {showUsageStatus ? (
          <UsageCoverageNotice
            environments={selectedEnvironments}
            duplicateSources={duplicateSources}
            contractMismatches={contractMismatches}
          />
        ) : null}
        <MenuSeparator />
        <MenuItem onClick={onOpenModelPrices}>
          <SlidersHorizontalIcon aria-hidden />
          Model prices
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function UsageProviderFilter({
  hiddenProviders,
  onChange,
}: {
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly onChange: (hiddenProviders: readonly UsageProviderKind[]) => void;
}) {
  const visible = PROVIDER_ORDER.filter((provider) => !hiddenProviders.has(provider));
  const label =
    visible.length === PROVIDER_ORDER.length
      ? "All providers"
      : visible.length === 0
        ? "No providers"
        : visible.length === 1
          ? PROVIDER_PRESENTATION[visible[0]!].label
          : `${visible.length} providers`;

  return (
    <Menu>
      <MenuTrigger
        render={<InlineButton />}
        className="group/usage-provider min-w-0 max-w-full max-phone:inline-flex max-phone:min-h-11 max-phone:items-center"
      >
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon
          className="size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover/usage-provider:opacity-100 group-focus-visible/usage-provider:opacity-100 group-data-popup-open/usage-provider:opacity-100"
          aria-hidden
        />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuCheckboxItem
          checked={hiddenProviders.size === 0}
          closeOnClick={false}
          onCheckedChange={(checked) => onChange(checked ? [] : PROVIDER_ORDER)}
        >
          All providers
        </MenuCheckboxItem>
        <MenuSeparator />
        {PROVIDER_ORDER.map((provider) => (
          <MenuCheckboxItem
            key={provider}
            checked={!hiddenProviders.has(provider)}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              onChange(
                PROVIDER_ORDER.filter((entry) =>
                  entry === provider ? !checked : hiddenProviders.has(entry),
                ),
              )
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <ProviderMark provider={provider} className="size-3.5" />
              <span className="truncate">{PROVIDER_PRESENTATION[provider].label}</span>
            </span>
          </MenuCheckboxItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function UsageSkeleton() {
  return (
    <>
      <section className="grid gap-6 @4xl/usage:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <Skeleton className="h-10 w-36" />
            <Skeleton className="h-4 w-32" />
          </div>
          {PROVIDER_ORDER.map((provider) => (
            <div key={provider} className="flex flex-col gap-1">
              <div className="flex min-h-5 items-center justify-between gap-4">
                <span className="flex items-center gap-2">
                  <Skeleton shape="pill" className="size-2 shrink-0" />
                  <Skeleton shape="pill" className="size-4 shrink-0" />
                  <Skeleton className="h-3.5 w-20" />
                </span>
                <Skeleton className="h-3.5 w-14" />
              </div>
              <Skeleton className="h-4 w-36" />
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-3">
          <Skeleton className="h-5 w-24" />
          <div className="flex flex-col gap-1">
            <Skeleton className="ml-16 h-56" />
            <Skeleton className="ml-16 h-4" />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium text-foreground">Totals</h2>
        <MetricSkeletons
          labels={["Processed tokens", "Cached input", "Uncached input", "Output", "Cache savings"]}
        />
      </section>

      <section className="grid gap-x-12 gap-y-8 @4xl/usage:grid-cols-2">
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-2" />
          <Skeleton className="h-4 w-72" />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-foreground">Breakdown</h2>
          <Skeleton shape="card" className="h-7 w-28" />
        </div>
        <Skeleton className="h-44" />
      </section>
    </>
  );
}

function MetricSkeletons({ labels }: { readonly labels: readonly string[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-4 py-1 @3xl/usage:grid-cols-5">
      {labels.map((label) => (
        <div key={label} className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">{label}</span>
          <Skeleton className="h-6 w-16" />
        </div>
      ))}
    </div>
  );
}
