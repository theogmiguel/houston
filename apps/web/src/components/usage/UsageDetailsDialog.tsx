import type { EnvironmentId, UsageProviderKind } from "@houston-app/contracts";
import {
  formatDayShort,
  formatSessions,
  formatTokens,
  formatUsd,
} from "@houston-app/shared/usageFormat";
import type { MergedUsage } from "@houston-app/shared/usageMerge";

import { useT } from "~/i18n/useT";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import type { UsageChartMetric } from "./UsageProviderChart";
import { ProviderMark } from "./UsageProviderMark";
import { UsageLocalCompute } from "./UsageLocalCompute";
import { UsageShareBar } from "./UsageShareBar";
import { costTypeSegments, speedCostSegments, tokenTypeSegments } from "./usageBreakdown";
import { PROVIDER_PRESENTATION, providersWithUsage, rankProvidersByMetric } from "./usageProviders";

export interface UsageSourceLine {
  readonly path: string;
  readonly sessions: number;
}

export function UsageDetailsDialog({
  merged,
  days,
  rangeLabel,
  metric,
  environments,
  sources,
  coverage,
  onClose,
}: {
  readonly merged: MergedUsage;
  readonly days: readonly string[];
  readonly rangeLabel: string;
  readonly metric: UsageChartMetric;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly sources: readonly UsageSourceLine[];
  readonly coverage: readonly string[];
  readonly onClose: () => void;
}) {
  const t = useT();
  const providers: readonly UsageProviderKind[] = rankProvidersByMetric(
    providersWithUsage(merged.providers),
    merged.providers,
    metric,
  );
  const format = metric === "cost" ? formatUsd : formatTokens;
  const split =
    metric === "tokens"
      ? tokenTypeSegments(merged)
      : costTypeSegments(merged.categoryCost).filter((segment) => segment.value > 0);
  const speed = speedCostSegments(merged.speedCost).filter((segment) => segment.value > 0);
  const totals = [
    { label: t("Sessions"), value: formatSessions(merged.sessions) },
    {
      label: t("Average a day"),
      value: formatUsd(merged.costUsd / Math.max(days.length, 1)),
    },
    { label: t("Output tokens"), value: formatTokens(merged.outputTokens) },
    { label: t("Uncached input"), value: formatTokens(merged.uncachedInputTokens) },
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("Usage details, {range}", { range: rangeLabel })}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6 text-sm tabular-nums">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {totals.map((total) => (
                <div key={total.label}>
                  <dt className="text-xs text-muted-foreground">{total.label}</dt>
                  <dd className="font-emphasis">{total.value}</dd>
                </div>
              ))}
            </dl>
            {providers.length > 0 ? (
              <table className="w-full">
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="py-1 text-left font-normal">{t("Agent")}</th>
                    <th className="py-1 text-right font-normal">{t("Tokens")}</th>
                    <th className="py-1 text-right font-normal">{t("API price")}</th>
                  </tr>
                </thead>
                <tbody>
                  {providers.map((provider) => {
                    const total = merged.providers.find((entry) => entry.provider === provider);
                    return (
                      <tr key={provider} className="border-b border-border">
                        <td className="flex items-center gap-2 py-1.5">
                          <ProviderMark provider={provider} className="size-3.5" />
                          {PROVIDER_PRESENTATION[provider].label}
                        </td>
                        <td className="text-right">{formatTokens(total?.totalTokens ?? 0)}</td>
                        <td className="text-right">{formatUsd(total?.costUsd ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
            {split.length > 0 ? (
              <UsageShareBar
                label={metric === "tokens" ? t("Tokens by type") : t("Where the cost goes")}
                segments={split}
                format={format}
              />
            ) : null}
            {metric === "cost" && speed.length > 1 ? (
              <UsageShareBar label={t("Cost by speed")} segments={speed} format={formatUsd} />
            ) : null}
            {merged.daily.length > 0 ? (
              <table className="w-full">
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="py-1 text-left font-normal">{t("Day")}</th>
                    <th className="py-1 text-right font-normal">{t("Tokens")}</th>
                    <th className="py-1 text-right font-normal">{t("API price")}</th>
                  </tr>
                </thead>
                <tbody>
                  {merged.daily.toReversed().map((day) => (
                    <tr key={day.day} className="border-b border-border">
                      <td className="py-1">{formatDayShort(day.day)}</td>
                      <td className="text-right">{formatTokens(day.totalTokens)}</td>
                      <td className="text-right">{formatUsd(day.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <UsageLocalCompute environments={environments} />
            <div className="flex flex-col gap-1 text-xs break-words text-muted-foreground">
              {coverage.map((line) => (
                <p key={line}>{line}</p>
              ))}
              {sources.length > 0 ? (
                <p>
                  {t("Read from {sources}.", {
                    sources: sources
                      .map((source) => `${source.path} (${formatSessions(source.sessions)})`)
                      .join(", "),
                  })}
                </p>
              ) : null}
              <p>
                {t("Costs are estimates at API list prices; a subscription is billed differently.")}
              </p>
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
