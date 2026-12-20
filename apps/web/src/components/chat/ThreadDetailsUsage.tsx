import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@houston-app/contracts";
import {
  collectProviderUsageLimits,
  formatDuration,
  type LimitPace,
  limitsNotice,
  paceOf,
  remainingPercent,
  sortUsageWindows,
} from "@houston-app/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { CalendarIcon, ChevronDownIcon, GaugeIcon, MemoryStickIcon, TimerIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { type ContextWindowSnapshot, formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { usageRemainingTone } from "../usage/usageRemaining";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { useThreadMemoryRow } from "./ThreadDetailsMemory";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { summarizeFoldedLimits } from "./ThreadDetailsUsage.logic";
import { THREAD_DETAILS_PANEL_CHEVRON_CLASS } from "./threadDetailsPanelStyles";
import { useT } from "~/i18n/useT";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: "Ahead of pace",
  on: "On pace",
  under: "Under pace",
};

/** Opens Usage on its Limits view, where every account's windows sit side by side. */
function openUsageLimits() {
  saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
}

const LONG_SPAN = /week|month|day/i;
const SHORT_SPAN = /session|hour|minute/i;

/** A limit window's glyph, from the span its label names; other windows read as a gauge. */
function UsageGlyph({ label }: { readonly label: string }) {
  const className = "size-4 shrink-0";
  if (LONG_SPAN.test(label)) return <CalendarIcon aria-hidden className={className} />;
  if (SHORT_SPAN.test(label)) return <TimerIcon aria-hidden className={className} />;
  return <GaugeIcon aria-hidden className={className} />;
}

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  /** Which rows the Usage, Context and Memory items turn on. */
  readonly showLimits?: boolean;
  readonly showContext?: boolean;
  /** Set only while the Memory item is visible, so no sampler runs for a hidden row. */
  readonly memory?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
}

/**
 * The selected provider's limit windows, the thread's context window and its memory use, each behind its own item.
 * Every row reads as room left, so a longer bar always means more headroom.
 */
export function ThreadDetailsUsage({
  providerInstanceId,
  providers,
  sources,
  contextWindow: contextWindowSnapshot,
  memory,
  showLimits = true,
  showContext = true,
}: ThreadDetailsUsageInput) {
  const t = useT();
  const [folded, setFolded] = useLocalStorage(
    `houston:thread-details:limits-folded:${providerInstanceId ?? ""}`,
    false,
    Schema.Boolean,
  );
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const report =
    providerInstanceId !== null
      ? collectProviderUsageLimits(providerInstanceId, providers, sources, now)
      : null;
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const matchedProvider = providers.find((provider) => provider.instanceId === providerInstanceId);
  const fallbackOwn = matchedProvider?.usageLimits;
  const fallbackWindows =
    fallbackOwn && matchedProvider
      ? sortUsageWindows(matchedProvider.driver, fallbackOwn.windows)
      : undefined;
  const limits = showLimits
    ? (report?.accounts.find((entry) => entry.instanceId === providerInstanceId)?.limits ??
      (fallbackOwn && fallbackWindows !== fallbackOwn.windows
        ? { ...fallbackOwn, windows: fallbackWindows! }
        : fallbackOwn))
    : undefined;
  const contextWindow = showContext ? contextWindowSnapshot : null;
  const notice = limits ? limitsNotice(limits) : null;
  const providerName =
    matchedProvider?.displayName?.trim() ||
    (matchedProvider
      ? (providerClients.get(matchedProvider.driver)?.label ?? matchedProvider.driver)
      : "");
  if (!limits && !contextWindow && !memory) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={t("Usage")}
      showHeading={false}
    >
      <div className="grid grid-cols-[minmax(0,auto)_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {notice ? (
          <UsageRow
            label={t("Limits")}
            left={null}
            value={t("Unavailable")}
            tooltip={<span className="text-foreground">{notice}</span>}
            opensUsage
          />
        ) : null}
        {limits && matchedProvider && !notice && limits.windows.length > 0 ? (
          <Collapsible
            open={!folded}
            onOpenChange={(open) => setFolded(!open)}
            className="col-span-3 grid grid-cols-subgrid"
          >
            <CollapsibleTrigger
              render={<ThreadDetailsControl className="group/limits col-span-3 gap-2" />}
            >
              <ProviderInstanceIcon
                driverKind={matchedProvider.driver}
                displayName={providerName}
                accentColor={matchedProvider.accentColor}
                iconClassName="size-4"
              />
              <span className="min-w-0 truncate">{providerName}</span>
              <span className="ms-auto flex shrink-0 items-center gap-2">
                <FoldedLimitValues windows={limits.windows} />
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                    "-rotate-90 transition-transform group-aria-expanded/limits:rotate-0 motion-reduce:transition-none",
                  )}
                />
              </span>
            </CollapsibleTrigger>
            <CollapsiblePanel animate={false} className="col-span-3 grid grid-cols-subgrid">
              {limits.windows.map((window) => (
                <LimitRow key={window.id} window={window} now={now} />
              ))}
            </CollapsiblePanel>
          </Collapsible>
        ) : null}
        {contextWindow ? <ContextRow usage={contextWindow} spaced={limits !== undefined} /> : null}
        {memory ? (
          <MemoryRow
            environmentId={memory.environmentId}
            threadId={memory.threadId}
            spaced={limits !== undefined || contextWindow !== null || notice !== null}
          />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

/** The room left in each window, shown in place of the rows while the provider is folded. */
function FoldedLimitValues({
  windows,
}: {
  readonly windows: readonly ServerProviderUsageWindow[];
}) {
  const t = useT();
  const { shown, hidden } = summarizeFoldedLimits(windows);
  return (
    <span className="flex items-center gap-2 text-xs tabular-nums group-aria-expanded/limits:hidden">
      {shown.map((window) => {
        const left = remainingPercent(window);
        const tone = usageRemainingTone(left);
        return (
          <span
            key={window.id}
            className={
              tone === "low" || tone === "empty"
                ? "font-emphasis text-foreground"
                : "font-medium text-muted-foreground"
            }
          >
            <span className="sr-only">
              {t("{label}: {percent}% left", { label: window.label, percent: left })}
            </span>
            <span aria-hidden>{left}%</span>
          </span>
        );
      })}
      {hidden > 0 ? <span className="text-muted-foreground">+{hidden}</span> : null}
    </span>
  );
}

function LimitRow({
  window,
  now,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const t = useT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = remainingPercent(window);
  const pace = paceOf(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return (
    <UsageRow
      label={window.label}
      left={left}
      tooltip={
        <>
          <span className="text-foreground">
            {t("{label}: {percent}% left", { label: window.label, percent: left })}
          </span>
          {window.resetsAt && resetsAt > now ? (
            <span className="text-muted-foreground">
              {t("Resets in {duration} · {time}", {
                duration: formatDuration(resetsAt - now),
                time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now),
              })}
            </span>
          ) : null}
          {pace ? <span className="text-muted-foreground">{t(PACE_LABEL[pace])}</span> : null}
          <span className="text-muted-foreground">{t("Open usage")}</span>
        </>
      }
      opensUsage
    />
  );
}

function MemoryRow({
  environmentId,
  threadId,
  spaced,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly spaced: boolean;
}) {
  const row = useThreadMemoryRow(environmentId, threadId);
  return (
    <UsageRow
      label={row.label}
      left={row.left}
      className={cn(spaced && "mt-1")}
      icon={<MemoryStickIcon aria-hidden className="size-4 shrink-0" />}
      value={row.value}
      tooltip={row.tooltip}
    />
  );
}

function ContextRow({
  usage,
  spaced,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly spaced: boolean;
}) {
  const t = useT();
  const maxTokens = usage.maxTokens ?? null;
  const left =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(100 - Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const used = formatContextWindowTokens(usage.usedTokens);
  return (
    <UsageRow
      label={t("Context")}
      left={left}
      className={cn(spaced && "mt-1")}
      tooltip={
        <>
          {left !== null ? (
            <span className="text-foreground">
              {t("Context: {percent}% left", { percent: left })}
            </span>
          ) : null}
          <span className={left !== null ? "text-muted-foreground" : "text-foreground"}>
            {maxTokens !== null
              ? t("{used} of {total} tokens used", {
                  used,
                  total: formatContextWindowTokens(maxTokens),
                })
              : t("{used} tokens used", { used })}
          </span>
        </>
      }
      value={left === null ? used : undefined}
    />
  );
}

/** One label, hairline, and value row; the whole row opens the details tooltip. */
function UsageRow({
  label,
  left,
  tooltip,
  value,
  className,
  icon,
  opensUsage = false,
}: {
  readonly label: string;
  readonly left: number | null;
  readonly tooltip: ReactNode;
  /** Replaces the percentage when there is none. */
  readonly value?: string | undefined;
  readonly className?: string | undefined;
  /** Replaces the glyph chosen from the label. */
  readonly icon?: ReactNode | undefined;
  /** Makes the row a link to the Usage page's Limits view. */
  readonly opensUsage?: boolean;
}) {
  const t = useT();
  const tone = left === null ? null : usageRemainingTone(left);
  const rowProps = {
    "aria-label":
      value !== undefined
        ? t("{label}: {value}", { label, value })
        : left !== null
          ? t("{label}: {percent}% left", { label, percent: left })
          : label,
    className: cn(
      "col-span-3 grid min-h-7 max-phone:min-h-11 max-phone:px-4 grid-cols-subgrid items-center rounded-md px-2 py-0.5 outline-none hover:bg-[var(--hover)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-[var(--hover)]",
      opensUsage ? "cursor-pointer" : "cursor-default",
      className,
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opensUsage ? (
            <Link to="/usage" onClick={openUsageLimits} {...rowProps} />
          ) : (
            <div tabIndex={0} {...rowProps} />
          )
        }
      >
        <span className="flex min-w-0 max-w-32 items-center gap-1.5 text-muted-foreground">
          {icon ?? <UsageGlyph label={label} />}
          <span className="truncate">{label}</span>
        </span>
        {left !== null ? (
          <span className="relative h-1 rounded-full bg-muted-foreground/25">
            {left > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  tone === "empty" ? "bg-error" : "bg-muted-foreground",
                )}
                style={{ width: `max(${left}%, 6px)` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end tabular-nums",
            left === null && "col-span-2",
            tone === "low" || tone === "empty"
              ? "font-emphasis text-foreground"
              : "font-medium text-muted-foreground",
          )}
        >
          {value ?? `${left}%`}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
