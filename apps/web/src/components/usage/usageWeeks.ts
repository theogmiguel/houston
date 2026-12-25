import type { UsageProviderKind } from "@houston-app/contracts";
import type { DailyTotals } from "@houston-app/shared/usageMerge";

/** Sums days into weeks that end on the last day, each named by its first day. */
export function weeklyTotals(days: readonly string[], daily: readonly DailyTotals[]) {
  const byDay = new Map(daily.map((entry) => [entry.day, entry]));
  const starts: string[] = [];
  const weeks: DailyTotals[] = [];
  for (let end = days.length; end > 0; end -= 7) {
    const week = days.slice(Math.max(0, end - 7), end);
    const byProvider = new Map<UsageProviderKind, { costUsd: number; totalTokens: number }>();
    let costUsd = 0;
    let totalTokens = 0;
    for (const day of week) {
      const entry = byDay.get(day);
      if (entry === undefined) continue;
      costUsd += entry.costUsd;
      totalTokens += entry.totalTokens;
      for (const [provider, totals] of entry.byProvider) {
        const sum = byProvider.get(provider);
        byProvider.set(provider, {
          costUsd: (sum?.costUsd ?? 0) + totals.costUsd,
          totalTokens: (sum?.totalTokens ?? 0) + totals.totalTokens,
        });
      }
    }
    starts.unshift(week[0]!);
    weeks.unshift({ day: week[0]!, costUsd, totalTokens, byProvider });
  }
  return { days: starts, daily: weeks };
}
