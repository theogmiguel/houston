import type { UsageProviderKind } from "@houston-app/contracts";
import { formatDayShort, formatTokens, formatUsd } from "@houston-app/shared/usageFormat";
import type { DailyTotals, MergedUsage } from "@houston-app/shared/usageMerge";

import { useT } from "~/i18n/useT";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { UsageProviderChart, type UsageChartMetric } from "./UsageProviderChart";
import { ProviderMark } from "./UsageProviderMark";
import { PROVIDER_PRESENTATION, providersWithUsage } from "./usageProviders";
import { weeklyTotals } from "./usageWeeks";

export const HISTORY_RANGES = [
  { days: 30, label: "30 days", sentence: "in 30 days" },
  { days: 90, label: "90 days", sentence: "in 90 days" },
  { days: 365, label: "1 year", sentence: "in a year" },
] as const;
export type HistoryDays = (typeof HISTORY_RANGES)[number]["days"];

export function UsageHistory({
  merged,
  loading,
  days,
  rangeDays,
  onRangeChange,
  metric,
  onMetricChange,
  metricHint,
  timeZone,
  hour12,
  note,
}: {
  readonly merged: MergedUsage;
  readonly loading: boolean;
  /** Every day of the range, oldest first. */
  readonly days: readonly string[];
  readonly rangeDays: HistoryDays;
  readonly onRangeChange: (days: HistoryDays) => void;
  readonly metric: UsageChartMetric;
  readonly onMetricChange: (metric: UsageChartMetric) => void;
  readonly metricHint: (metric: UsageChartMetric) => string | undefined;
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly note: string | null;
}) {
  const t = useT();
  const range = HISTORY_RANGES.find((entry) => entry.days === rangeDays)!;
  // A year of single days is noise at this width, so each point is a whole week.
  const weekly = rangeDays === 365;
  const points = weekly ? weeklyTotals(days, merged.daily) : { days, daily: merged.daily };
  const providers: readonly UsageProviderKind[] = providersWithUsage(merged.providers);
  const cachedShare = merged.totalTokens > 0 ? merged.cachedInputTokens / merged.totalTokens : 0;
  const value = (day: DailyTotals | undefined, provider: UsageProviderKind) => {
    const totals = day?.byProvider.get(provider);
    if (totals === undefined) return metric === "cost" ? formatUsd(0) : formatTokens(0);
    return metric === "cost" ? formatUsd(totals.costUsd) : formatTokens(totals.totalTokens);
  };
  const byDay = new Map(points.daily.map((day) => [day.day, day]));

  return (
    <section aria-label={t("How it has been going")} data-usage-history="">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-base font-emphasis">{t("How it has been going")}</h2>
        <ToggleGroup
          className="max-phone:*:h-11"
          aria-label={t("Chart metric")}
          value={[metric]}
          onValueChange={(next) => next[0] && onMetricChange(next[0] as UsageChartMetric)}
        >
          <Toggle value="cost" title={metricHint("cost")}>
            {t("Cost")}
          </Toggle>
          <Toggle value="tokens" title={metricHint("tokens")}>
            {t("Tokens")}
          </Toggle>
        </ToggleGroup>
        <ToggleGroup
          className="max-phone:*:h-11 @3xl:ml-auto"
          aria-label={t("Range")}
          value={[String(rangeDays)]}
          onValueChange={(next) => next[0] && onRangeChange(Number(next[0]) as HistoryDays)}
        >
          {HISTORY_RANGES.map((option) => (
            <Toggle key={option.days} value={String(option.days)}>
              {t(option.label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {loading ? (
        <Skeleton shape="card" className="mt-3 h-64" />
      ) : providers.length === 0 ? (
        <p data-usage-empty="" className="mt-3 text-sm text-muted-foreground">
          {t("No usage in this window")}
        </p>
      ) : (
        <>
          <div className="mt-3 mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
            <p className="text-sm text-muted-foreground tabular-nums">
              <span className="text-foreground">
                {t("{cost} at API prices {range}.", {
                  cost: formatUsd(merged.costUsd),
                  range: t(range.sentence),
                })}
              </span>{" "}
              {t("{tokens} tokens, {percent}% read from cache, which saved {savings}.", {
                tokens: formatTokens(merged.totalTokens),
                percent: Math.round(cachedShare * 100),
                savings: formatUsd(merged.costQuality.cacheSavingsUsd),
              })}
            </p>
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              <span>{weekly ? t("Per week") : t("Per day")}</span>
              {providers.map((provider) => (
                <span key={provider} className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="h-0.5 w-3 rounded-full"
                    style={{ backgroundColor: PROVIDER_PRESENTATION[provider].color }}
                  />
                  <ProviderMark provider={provider} className="size-3.5" />
                  {PROVIDER_PRESENTATION[provider].label}
                </span>
              ))}
            </div>
          </div>
          <UsageProviderChart
            providers={providers}
            days={points.days}
            daily={points.daily}
            hours={[]}
            hourly={[]}
            metric={metric}
            referenceTime={undefined}
            resolution="day"
            timeZone={timeZone}
            hour12={hour12}
          />
          <table className="sr-only">
            <caption>{metric === "cost" ? t("Cost by provider") : t("Tokens by provider")}</caption>
            <thead>
              <tr>
                <th>{weekly ? t("Week of") : t("Day")}</th>
                {providers.map((provider) => (
                  <th key={provider}>{PROVIDER_PRESENTATION[provider].label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.days.map((day) => (
                <tr key={day}>
                  <th>{formatDayShort(day)}</th>
                  {providers.map((provider) => (
                    <td key={provider}>{value(byDay.get(day), provider)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {note ? <p className="mt-2 text-xs text-muted-foreground">{note}</p> : null}
    </section>
  );
}
