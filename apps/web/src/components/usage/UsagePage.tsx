import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useAtomValue } from "@effect/atom-react";
import {
  cursorKeychainAccessEnvironments,
  refreshUsageLimits,
} from "@houston-app/client-runtime/state/usage";
import {
  usageEnvironmentProgress,
  usageLoadingState,
} from "@houston-app/client-runtime/state/usage-progress";
import { settlePromise } from "@houston-app/client-runtime/state/runtime";
import {
  effectiveUsageRetentionDays,
  USAGE_CONTRACT_VERSION,
  USAGE_RETENTION_DEFAULT_DAYS,
  USAGE_RETENTION_MAX_DAYS,
  UsageDay,
  type EnvironmentId,
  type UsageProviderKind,
  type UsageSummaryInput,
} from "@houston-app/contracts";
import {
  enumerateDays,
  enumerateHourStarts,
  makeWindow,
  usageSourceMessages,
} from "@houston-app/shared/usageFormat";
import {
  collectLimitAccounts,
  collectLimitNotices,
  collectProvidersWithoutLimits,
  usesChatGptSharing,
} from "@houston-app/shared/usageLimits";
import { isCompatibleUsageContractVersion } from "@houston-app/shared/usageMerge";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  EllipsisIcon,
  MonitorIcon,
  TriangleAlertIcon,
} from "lucide-react";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useT, type Translate } from "~/i18n/useT";
import { isDesktopHost } from "../../env";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { useMacWindowHeaderStyle } from "../../hooks/useMacWindowControlsInset";
import { useNowMinuteMs } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { environmentPresentations } from "../../state/presentation";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import {
  mergeAnsweredUsage,
  useUsage,
  useUsageWindows,
  withoutProviders,
  type EnvironmentUsageStatus,
} from "../../state/usage";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveHour12 } from "../../timestampFormat";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { Skeleton } from "../ui/skeleton";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { UsageCursorPrompt } from "./UsageCursorPrompt";
import { UsageDetailsDialog, type UsageSourceLine } from "./UsageDetailsDialog";
import { HISTORY_RANGES, UsageHistory, type HistoryDays } from "./UsageHistory";
import { limitPresentationsFor, UsageLimitsSection } from "./UsageLimits";
import { buildLimitRows, providerOfDriver, type LimitRow } from "./usageLimitRows";
import { UsageLimitsOverview } from "./UsageLimitsOverview";
import { UsageModelDialog } from "./UsageModelDialog";
import {
  readUsagePagePreferences,
  saveUsagePagePreferences,
  type UsagePagePreferences,
} from "./usagePagePreferences";
import { UsagePriceOverrides } from "./UsagePriceOverrides";
import type { UsageChartMetric } from "./UsageProviderChart";
import { ProviderMark } from "./UsageProviderMark";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";
import { RANKING_PERIODS, UsageRanking, type RankingPeriod } from "./UsageRanking";
import type { RankingGrouping, RankingSource } from "./usageRankingRows";
import { UsageRetentionSettings } from "./UsageRetentionSettings";
import { resolveUsageShortcut } from "./usageShortcuts";
import { formatCount } from "./usageText";

const MINUTE = 60_000;
const RETENTION_ANCHOR = "usage-history-retention";
const DAY_PERIODS = { "7d": 7, "30d": 30, "90d": 90 } as const;

const PERIOD_COMMANDS = {
  "24h": "usage.period.day",
  "7d": "usage.period.week",
  "30d": "usage.period.month",
  "90d": "usage.period.quarter",
} as const;
const METRIC_COMMANDS = { cost: "usage.cost", tokens: "usage.tokens" } as const;

interface RankingQuery {
  readonly input: UsageSummaryInput;
  /** Null counts every provider. */
  readonly providers: ReadonlySet<UsageProviderKind> | null;
}

/** When each agent's current session window started, the earliest when accounts differ. */
function sessionStarts(rows: readonly LimitRow[]): ReadonlyMap<UsageProviderKind, number> {
  const starts = new Map<UsageProviderKind, number>();
  for (const row of rows) {
    if (row.kind !== "session" || row.provider === undefined) continue;
    for (const { projection } of row.accounts) {
      if (projection.startsAt === null) continue;
      starts.set(
        row.provider,
        Math.min(projection.startsAt, starts.get(row.provider) ?? projection.startsAt),
      );
    }
  }
  return starts;
}

const currentTime = () => Date.now();

function updatingText(providers: readonly UsageProviderKind[], t: Translate): string {
  return providers.length === 1
    ? t("Updating {name}…", { name: PROVIDER_PRESENTATION[providers[0]!].label })
    : t("Updating {count} providers…", { count: providers.length });
}

function hourInput(sinceMs: number, asOf: number): UsageSummaryInput {
  const template = makeWindow(1, new Date(asOf), "hour");
  const untilMs = Date.parse(template.untilTime!);
  const since = new Date(Math.min(Math.max(sinceMs, untilMs - 24 * 60 * MINUTE), untilMs - MINUTE));
  return {
    ...template,
    sinceDay: UsageDay.make(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: template.timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(since),
    ),
    sinceTime: since.toISOString(),
    threadBreakdown: true,
  };
}

function rankingQueries(
  period: RankingPeriod,
  starts: ReadonlyMap<UsageProviderKind, number>,
  asOf: number,
): readonly RankingQuery[] {
  if (period === "24h") return [{ input: hourInput(0, asOf), providers: null }];
  if (period !== "session") {
    const input = makeWindow(DAY_PERIODS[period], new Date(asOf));
    return [{ input: { ...input, threadBreakdown: true }, providers: null }];
  }
  const midnight = new Date(asOf).setHours(0, 0, 0, 0);
  const byStart = new Map<number, Set<UsageProviderKind>>();
  for (const provider of PROVIDER_ORDER) {
    const start = starts.get(provider) ?? midnight;
    const providers = byStart.get(start) ?? new Set<UsageProviderKind>();
    providers.add(provider);
    byStart.set(start, providers);
  }
  return [...byStart].map(([start, providers]) => ({ input: hourInput(start, asOf), providers }));
}

export function UsagePage() {
  const t = useT();
  const headerStyle = useMacWindowHeaderStyle();
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const [preferences, setPreferences] = useState(readUsagePagePreferences);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const metric: UsageChartMetric = preferences.metric === "tokens" ? "tokens" : "cost";
  const historyDays: HistoryDays = preferences.historyDays ?? 30;
  const grouping: RankingGrouping = preferences.grouping ?? "threads";
  const [asOf, setAsOf] = useState(() => Date.now());
  const minuteNow = useNowMinuteMs();
  const now = Math.max(asOf, minuteNow);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =
    useState<ReadonlySet<EnvironmentId> | null>(null);
  const [priceDialog, setPriceDialog] = useState<{ readonly model?: string } | null>(null);
  const [dialog, setDialog] = useState<"details" | "accounts" | "retention" | null>(() =>
    hash === RETENTION_ANCHOR ? "retention" : null,
  );
  const [modelKey, setModelKey] = useState<string | null>(null);
  const limitsRef = useRef<HTMLDivElement>(null);
  const hiddenProviders = new Set(preferences.hiddenProviders);

  const updatePreferences = (patch: Partial<UsagePagePreferences>) => {
    setPreferences((current) => {
      const next = { ...current, ...patch };
      saveUsagePagePreferences(next);
      return next;
    });
  };

  const historyWindow = makeWindow(historyDays, new Date(asOf));
  const { environments, selectedEnvironments, shown, isPartial, refresh } = useUsage(
    historyWindow,
    selectedEnvironmentIds,
    hiddenProviders,
  );

  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const limitPresentations = limitPresentationsFor(
    presentationsWithProviders,
    selectedEnvironmentIds,
    hiddenProviders,
  );
  const limitRows = buildLimitRows(collectLimitAccounts(limitPresentations, now), now);

  const starts = sessionStarts(limitRows);
  const periods = RANKING_PERIODS.map(({ value }) => value).filter(
    (value) => value !== "session" || starts.size > 0,
  );
  const preferredPeriod = preferences.period ?? "session";
  const period: RankingPeriod = periods.includes(preferredPeriod) ? preferredPeriod : "7d";
  const queries = rankingQueries(period, starts, asOf);
  const answers = useUsageWindows(queries.map((query) => query.input));
  const selected = (statuses: readonly EnvironmentUsageStatus[]) =>
    selectedEnvironmentIds === null
      ? statuses
      : statuses.filter((status) => selectedEnvironmentIds.has(status.environmentId));
  const rankingStatuses = answers.map((statuses) =>
    withoutProviders(selected(statuses), hiddenProviders),
  );
  const rankingAnswered = rankingStatuses.every((statuses) =>
    statuses.some((status) => status.summary !== null),
  );
  const rankingSources: readonly RankingSource[] = queries.map((query, index) => ({
    merged: mergeAnsweredUsage(rankingStatuses[index] ?? []),
    providers: query.providers,
  }));
  // A refresh moves the time windows, so the last answer stays up until the new one arrives.
  const rankingKey = `${period}:${selectedEnvironmentIds === null ? "all" : [...selectedEnvironmentIds].join()}:${[...hiddenProviders].join()}`;
  const [keptRanking, setKeptRanking] = useState<{
    readonly key: string;
    readonly asOf: number;
    readonly sources: readonly RankingSource[];
  } | null>(null);
  if (rankingAnswered && (keptRanking?.key !== rankingKey || keptRanking.asOf !== asOf)) {
    setKeptRanking({ key: rankingKey, asOf, sources: rankingSources });
  }
  const rankingShown = rankingAnswered
    ? rankingSources
    : keptRanking?.key === rankingKey
      ? keptRanking.sources
      : null;
  const rankingSummaries = rankingStatuses.flat().filter((status) => status.summary !== null);
  const threadsAvailable =
    rankingSummaries.length === 0 ||
    rankingSummaries.some((status) => status.summary!.threadRows !== undefined);
  const withoutBreakdown = [
    ...new Set(
      rankingSummaries
        .filter((status) => status.summary!.threadRows === undefined)
        .map((status) => status.label),
    ),
  ];

  const cursorAccess = hiddenProviders.has("cursor")
    ? []
    : cursorKeychainAccessEnvironments(selectedEnvironments);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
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
      if (!AsyncResult.isSuccess(result)) throw Cause.squash(result.cause);
    });

  const refreshAll = () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    const next = currentTime();
    setAsOf(next);
    void Promise.all([
      refresh(makeWindow(historyDays, new Date(next))),
      ...rankingQueries(period, starts, next).map((query) => refresh(query.input)),
      refreshLimits(),
    ]).finally(() => {
      refreshingRef.current = false;
      setIsRefreshing(false);
    });
  };
  const connectedEnvironmentKey = [...presentations]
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
    if (connectedEnvironmentKey) autoRefreshLimits();
  }, [connectedEnvironmentKey]);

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
    switch (command) {
      case "usage.cost":
        updatePreferences({ metric: "cost" });
        break;
      case "usage.tokens":
        updatePreferences({ metric: "tokens" });
        break;
      case "usage.limits":
        limitsRef.current?.scrollIntoView({ block: "start" });
        break;
      case "usage.period.day":
        updatePreferences({ period: "24h" });
        break;
      case "usage.period.week":
        updatePreferences({ period: "7d" });
        break;
      case "usage.period.month":
        updatePreferences({ period: "30d", historyDays: 30 });
        break;
      case "usage.period.quarter":
        updatePreferences({ period: "90d", historyDays: 90 });
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- window capture keydown listener for usage metric and period shortcuts
  useEffect(() => {
    globalThis.window.addEventListener("keydown", onUsageKeyDown, true);
    return () => globalThis.window.removeEventListener("keydown", onUsageKeyDown, true);
  }, []);

  const shortcut = (command: Parameters<typeof shortcutLabelForCommand>[1]) =>
    shortcutLabelForCommand(keybindings, command, { context: { usagePageOpen: true } }) ??
    undefined;

  const merged = shown?.merged ?? null;
  const shownWindow = shown?.window ?? historyWindow;
  const days = enumerateDays(shownWindow.sinceDay, shownWindow.untilDay);
  const failed = selectedEnvironments.filter((environment) => environment.error !== null);
  const answered = selectedEnvironments.filter((environment) => environment.summary !== null);
  const pending = selectedEnvironments.filter(
    (environment) => environment.summary === null && environment.error === null,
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
  const retentionSupported = [...presentations.values()].some(
    (presentation) =>
      presentation.serverConfig?.environment.capabilities.usageHistoryRetention === true,
  );
  const holdSuggested = selectedEnvironments.some((environment) => {
    const settings = presentations.get(environment.environmentId)?.serverConfig?.settings;
    return (
      settings !== undefined && !settings.autoResumeLimitedThreads && !settings.snoozeLimitedThreads
    );
  });
  const limitFootnotes = [
    ...collectLimitNotices(limitPresentations),
    ...collectProvidersWithoutLimits(limitPresentations).map((provider) => {
      const kind = providerOfDriver(provider.driver);
      return t("{agent} reports no limits.", {
        agent: kind ? PROVIDER_PRESENTATION[kind].label : provider.name,
      });
    }),
  ];
  const chatGptSharing =
    !hiddenProviders.has("codex") &&
    [...limitPresentations.values()].some((presentation) =>
      (presentation.serverConfig?.providers ?? []).some(usesChatGptSharing),
    );

  const sourceMessages = usageSourceMessages(
    selectedEnvironments.flatMap(
      (environment) =>
        environment.summary?.sources.filter(
          (source) => !hiddenProviders.has(source.fingerprint.provider),
        ) ?? [],
    ),
    (count) =>
      count === 1
        ? t("1 malformed or inconsistent usage record was skipped; usage may be incomplete.")
        : t(
            "{count} malformed or inconsistent usage records were skipped; usage may be incomplete.",
            {
              count: formatCount(count),
            },
          ),
  );
  const loading = usageLoadingState(selectedEnvironments, isRefreshing);
  const updating = [...loading.providers].filter((provider) => !hiddenProviders.has(provider));
  const mismatches = (merged?.contractMismatches ?? []).flatMap((mismatch) => {
    const environment = selectedEnvironments.find(
      (entry) => entry.environmentId === mismatch.environmentId,
    );
    if (!environment) return [];
    const machine = { machine: environment.label };
    return [
      mismatch.direction === "serverBehind"
        ? t("{machine} runs an older server version and is excluded from totals.", machine)
        : t(
            "This client is older than the server on {machine}; its usage is excluded from totals.",
            machine,
          ),
    ];
  });

  const hasAgent = [...presentationsWithProviders.values()].some((presentation) =>
    (presentation.serverConfig?.providers ?? []).some(
      (provider) => provider.enabled && provider.auth.status === "authenticated",
    ),
  );
  const nothingUsed = merged !== null && merged.providers.length === 0;
  const settled = pending.length === 0;
  const noAgent =
    settled && failed.length === 0 && nothingUsed && limitRows.length === 0 && !hasAgent;
  const loadingAll = shown === null && limitRows.length === 0;
  const failedAll = failed.length > 0 && answered.length === 0 && settled;

  const sources = new Map<string, UsageSourceLine>();
  for (const environment of selectedEnvironments) {
    for (const source of environment.summary?.sources ?? []) {
      if (source.distinctSessions === 0) continue;
      const path = source.fingerprint.resolvedHomePath;
      sources.set(path, {
        path,
        sessions: Math.max(sources.get(path)?.sessions ?? 0, source.distinctSessions),
      });
    }
  }

  const modelQuery = modelKey
    ? rankingSources.findIndex((source) =>
        source.merged.models.some(
          (model) =>
            `${model.provider}:${model.model}` === modelKey &&
            (source.providers === null || source.providers.has(model.provider)),
        ),
      )
    : -1;
  const model = rankingSources[modelQuery]?.merged.models.find(
    (entry) => `${entry.provider}:${entry.model}` === modelKey,
  );
  const modelInput = queries[modelQuery]?.input;

  const scrollToTop = () => limitsRef.current?.scrollIntoView({ block: "start" });
  const tryAgain = () => {
    scrollToTop();
    refreshAll();
  };

  let body;
  if (environments.length === 0 || selectedEnvironments.length === 0) {
    body = (
      <p className="pt-16 text-sm text-muted-foreground">
        {environments.length === 0
          ? t("Connect a machine to see usage.")
          : t("Select a machine to see usage.")}
      </p>
    );
  } else if (noAgent) {
    body = (
      <div data-usage-no-agent="" className="flex flex-col items-start gap-3 pt-16">
        <h2 className="text-2xl font-emphasis tracking-tight">{t("No agent is connected yet.")}</h2>
        <p className="max-w-[52ch] text-sm text-muted-foreground">
          {t(
            "Connect Claude, Codex or another agent to see how much of your limit is left and what is using it.",
          )}
        </p>
        <Button size="sm" onClick={() => void navigate({ to: "/settings/providers" })}>
          {t("Connect an agent")}
        </Button>
      </div>
    );
  } else if (failedAll && limitRows.length === 0) {
    const detail = failed
      .map((environment) => `${environment.label}: ${environment.error}`)
      .join("\n");
    body = (
      <div role="alert" className="flex flex-col items-start gap-3 pt-16">
        <h2 className="text-2xl font-emphasis tracking-tight">{t("Usage could not be read.")}</h2>
        <p className="max-w-[52ch] text-sm whitespace-pre-line text-muted-foreground">{detail}</p>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => tryAgain()}>
            {t("Try again")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void writeTextToClipboard(detail)}>
            {t("Copy details")}
          </Button>
        </div>
      </div>
    );
  } else if (loadingAll) {
    body = <UsageSkeleton />;
  } else {
    body = (
      <div className="flex flex-col gap-12">
        <div className="flex flex-col gap-3 empty:hidden">
          {failed.length > 0 ? (
            <Alert variant="stateWarning">
              <TriangleAlertIcon />
              <AlertTitle className="break-words">
                {answered.length > 0
                  ? t("{failed} did not answer. These numbers are from {answered} only.", {
                      failed: failed.map((environment) => environment.label).join(", "),
                      answered: answered.map((environment) => environment.label).join(", "),
                    })
                  : failed
                      .map((environment) => `${environment.label}: ${environment.error}`)
                      .join(" ")}
              </AlertTitle>
              <AlertAction>
                <Button variant="outline" size="sm" onClick={() => tryAgain()}>
                  {t("Try again")}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {mismatches.map((line) => (
            <Alert key={line} variant="stateWarning">
              <TriangleAlertIcon />
              <AlertTitle className="break-words">{line}</AlertTitle>
            </Alert>
          ))}
          {sourceMessages.map((line) => (
            <p key={line} className="text-sm break-words text-muted-foreground">
              {line}
            </p>
          ))}
          {isPartial ? (
            <p className="text-sm text-muted-foreground">
              {t("Still reading {machines}. Totals are partial.", {
                machines: pending.map((environment) => environment.label).join(", "),
              })}
            </p>
          ) : updating.length > 0 ? (
            <p className="text-sm text-muted-foreground">{updatingText(updating, t)}</p>
          ) : null}
        </div>
        <div ref={limitsRef} className="flex flex-col gap-4 empty:hidden">
          <UsageLimitsOverview
            rows={limitRows}
            now={now}
            hour12={hour12}
            holdSuggested={holdSuggested}
            footnotes={limitFootnotes}
            onOpenAccounts={() => setDialog("accounts")}
          />
          <UsageCursorPrompt
            environments={cursorAccess}
            onEnabled={() => {
              void refresh();
              void refreshLimits(false, true);
            }}
          />
        </div>
        {failedAll ? null : (
          <>
            <UsageRanking
              sources={rankingShown ?? []}
              loading={rankingShown === null}
              periods={periods}
              period={period}
              onPeriodChange={(next) => updatePreferences({ period: next })}
              periodHint={(value) =>
                value === "session" ? undefined : shortcut(PERIOD_COMMANDS[value])
              }
              grouping={grouping}
              onGroupingChange={(next) => updatePreferences({ grouping: next })}
              threadsAvailable={threadsAvailable}
              environments={environments}
              onSelectModel={setModelKey}
              note={[
                threadsAvailable && withoutBreakdown.length > 0
                  ? t(
                      "{machines} cannot tell threads apart yet. Their use is not linked to a thread.",
                      { machines: withoutBreakdown.join(", ") },
                    )
                  : null,
                period === "session" && PROVIDER_ORDER.length > starts.size
                  ? t("Agents without a session limit count since midnight.")
                  : null,
              ]
                .filter(Boolean)
                .join(" ")}
            />
            <UsageHistory
              merged={merged ?? mergeAnsweredUsage([])}
              loading={merged === null}
              days={days}
              rangeDays={historyDays}
              onRangeChange={(next) => updatePreferences({ historyDays: next })}
              metric={metric}
              onMetricChange={(next) => updatePreferences({ metric: next })}
              metricHint={(value) => shortcut(METRIC_COMMANDS[value])}
              timeZone={shownWindow.timeZone}
              hour12={hour12}
              note={
                retentionDays < historyDays
                  ? t("History is kept for {days} days.", { days: retentionDays })
                  : null
              }
            />
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <WorkspacePageHeader
        desktop={isDesktopHost}
        className="border-b border-border max-sm:gap-1"
        style={headerStyle}
      >
        <DialogPrimitive.Close
          aria-label={t("Back to threads")}
          render={<Button variant="ghost" className="-ms-2 max-phone:size-11" />}
        >
          <ArrowLeftIcon />
          <span className="max-sm:sr-only">{t("Back to threads")}</span>
        </DialogPrimitive.Close>
        <h1 className="text-sm font-emphasis">{t("Usage")}</h1>
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <MachinesMenu
            environments={environments}
            selectedEnvironments={selectedEnvironments}
            selectedIds={selectedEnvironmentIds}
            refreshing={isRefreshing}
            onChange={setSelectedEnvironmentIds}
          />
          <Button
            variant="ghost"
            size="icon-xs"
            className="max-phone:size-11"
            aria-label={t("Refresh usage")}
            aria-busy={isRefreshing}
            disabled={isRefreshing}
            onClick={() => refreshAll()}
          >
            <RefreshIcon refreshing={isRefreshing} />
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="max-phone:size-11"
                  aria-label={t("More")}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuSub>
                <MenuSubTrigger>{t("Providers")}</MenuSubTrigger>
                <MenuSubPopup>
                  <MenuCheckboxItem
                    checked={hiddenProviders.size === 0}
                    closeOnClick={false}
                    onCheckedChange={(checked) =>
                      updatePreferences({ hiddenProviders: checked ? [] : PROVIDER_ORDER })
                    }
                  >
                    {t("All providers")}
                  </MenuCheckboxItem>
                  <MenuSeparator />
                  {PROVIDER_ORDER.map((provider) => (
                    <MenuCheckboxItem
                      key={provider}
                      checked={!hiddenProviders.has(provider)}
                      closeOnClick={false}
                      onCheckedChange={(checked) =>
                        updatePreferences({
                          hiddenProviders: PROVIDER_ORDER.filter((entry) =>
                            entry === provider ? !checked : hiddenProviders.has(entry),
                          ),
                        })
                      }
                    >
                      <span className="flex items-center gap-2">
                        <ProviderMark provider={provider} className="size-3.5" />
                        {PROVIDER_PRESENTATION[provider].label}
                      </span>
                    </MenuCheckboxItem>
                  ))}
                </MenuSubPopup>
              </MenuSub>
              <MenuItem onClick={() => setDialog("details")}>{t("Usage details")}</MenuItem>
              <MenuItem onClick={() => setDialog("accounts")}>{t("Limits by account")}</MenuItem>
              <MenuItem onClick={() => setPriceDialog({})}>{t("Model prices")}</MenuItem>
              {retentionSupported ? (
                <MenuItem onClick={() => setDialog("retention")}>{t("History retention")}</MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      </WorkspacePageHeader>
      <div
        data-usage-scroll=""
        className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto max-phone:[scrollbar-gutter:auto]"
      >
        <WorkspacePageContainer
          width="wide"
          data-usage-body=""
          className="@container block px-4 pt-4 sm:px-8 sm:pt-8"
        >
          {body}
        </WorkspacePageContainer>
      </div>

      {dialog === "details" && merged ? (
        <UsageDetailsDialog
          merged={merged}
          days={days}
          rangeLabel={t(HISTORY_RANGES.find((range) => range.days === historyDays)!.label)}
          metric={metric}
          environments={selectedEnvironments}
          sources={[...sources.values()]}
          coverage={
            merged.duplicateSources.length > 0
              ? [
                  t("Counted once across machines sharing a transcript directory: {paths}", {
                    paths: merged.duplicateSources.join(", "),
                  }),
                ]
              : []
          }
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "accounts" ? (
        <Dialog open onOpenChange={(open) => !open && setDialog(null)}>
          <DialogPopup className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{t("Limits by account")}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-6">
                <UsageLimitsSection
                  selectedEnvironmentIds={selectedEnvironmentIds}
                  hiddenProviders={hiddenProviders}
                  now={now}
                />
                {chatGptSharing ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{t("ChatGPT shared usage")}</span>
                    <ChatGptUsageButton size="xs" />
                  </div>
                ) : null}
              </div>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
      {dialog === "retention" ? (
        <Dialog open onOpenChange={(open) => !open && setDialog(null)}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>{t("History retention")}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <SettingsScopeProvider search={{}} onChange={() => {}}>
                <UsageRetentionSettings />
              </SettingsScopeProvider>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
      {model && modelInput ? (
        <UsageModelDialog
          model={model}
          environments={rankingStatuses[modelQuery] ?? []}
          metric={metric}
          chartWindow={{
            days: enumerateDays(modelInput.sinceDay, modelInput.untilDay),
            hours:
              modelInput.sinceTime === undefined || modelInput.untilTime === undefined
                ? []
                : enumerateHourStarts(modelInput.sinceTime, modelInput.untilTime),
            resolution: modelInput.resolution === "hour" ? "hour" : "day",
            timeZone: modelInput.timeZone,
            referenceTime: modelInput.untilTime,
            hour12,
          }}
          onSetPrice={() => {
            setModelKey(null);
            setPriceDialog({ model: model.model });
          }}
          onClose={() => setModelKey(null)}
        />
      ) : null}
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
}

function MachinesMenu({
  environments,
  selectedEnvironments,
  selectedIds,
  refreshing,
  onChange,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly selectedIds: ReadonlySet<EnvironmentId> | null;
  readonly refreshing: boolean;
  readonly onChange: (ids: ReadonlySet<EnvironmentId> | null) => void;
}) {
  const t = useT();
  const label =
    selectedIds === null
      ? t("All machines")
      : selectedEnvironments.length === 1
        ? selectedEnvironments[0]!.label
        : selectedEnvironments.length === 0
          ? t("No machine")
          : t("{count} machines", { count: selectedEnvironments.length });
  const statusOf = (environment: EnvironmentUsageStatus) => {
    if (environment.error !== null) return t("Unavailable");
    if (
      environment.summary !== null &&
      !isCompatibleUsageContractVersion(environment.summary.contractVersion, USAGE_CONTRACT_VERSION)
    ) {
      return t("Update required");
    }
    if (!environment.isConnected) return t("Connecting…");
    const progress = usageEnvironmentProgress(environment, refreshing);
    if (progress.phase === "loading") return t("Scanning…");
    if (progress.phase === "stale") return t("Refreshing…");
    if (progress.phase === "partway") {
      return updatingText(progress.providers, t);
    }
    return t("Ready");
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            className="max-phone:h-11 max-phone:min-w-0 max-phone:shrink"
          />
        }
      >
        <MonitorIcon />
        <span className="max-w-40 truncate ps-1">{label}</span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuCheckboxItem
          checked={selectedIds === null}
          closeOnClick={false}
          onCheckedChange={(checked) => onChange(checked ? null : new Set())}
        >
          {t("All machines")}
        </MenuCheckboxItem>
        <MenuSeparator />
        {environments.map((environment) => (
          <MenuCheckboxItem
            key={environment.environmentId}
            checked={selectedIds === null || selectedIds.has(environment.environmentId)}
            closeOnClick={false}
            onCheckedChange={(checked) => {
              const next = new Set(selectedEnvironments.map((entry) => entry.environmentId));
              if (checked) next.add(environment.environmentId);
              else next.delete(environment.environmentId);
              onChange(next.size === environments.length ? null : next);
            }}
          >
            <span className="flex min-w-0 items-center gap-3">
              <span className="min-w-0 flex-1 truncate">{environment.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {statusOf(environment)}
              </span>
            </span>
          </MenuCheckboxItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

const PLACEHOLDER_ROWS = ["a", "b", "c", "d", "e"];

/** The screen's own shape, so nothing moves when the numbers arrive. */
function UsageSkeleton() {
  const t = useT();
  return (
    <div aria-busy data-usage-loading="" className="flex flex-col gap-12">
      <span className="sr-only">{t("Reading usage")}</span>
      <section>
        <Skeleton className="h-7 w-[32rem] max-w-full" />
        <Skeleton className="mt-3 h-3.5 w-80 max-w-full" />
        <div className="mt-6 grid gap-x-8 gap-y-5 @3xl:grid-cols-[minmax(0,1fr)_22rem]">
          <Skeleton shape="card" className="h-64" />
          <div className="flex flex-col gap-0.5">
            {PLACEHOLDER_ROWS.map((row) => (
              <div key={row} className="flex h-12 items-center gap-2 px-2.5">
                <Skeleton shape="pill" className="size-3.5" />
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="ms-auto h-3.5 w-16" />
              </div>
            ))}
          </div>
        </div>
      </section>
      <section>
        <h2 className="text-base leading-7 font-emphasis">{t("What is using it")}</h2>
        <div className="mt-9 border-t border-border">
          {PLACEHOLDER_ROWS.map((row, index) => (
            <div key={row} className="flex h-11 items-center gap-2.5 border-b border-border">
              <Skeleton shape="pill" className="size-3.5" />
              <Skeleton className="h-3.5" style={{ width: `${32 - index * 3}%` }} />
              <Skeleton className="ms-auto h-3.5 w-24" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
