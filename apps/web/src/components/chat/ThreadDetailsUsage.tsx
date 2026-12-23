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
import type { ReactNode } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { type ContextWindowSnapshot, formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageLimitValue } from "../ui/usage-limit-value";
import { usageRemainingTone } from "../usage/usageRemaining";
import { useThreadMemoryRow } from "./ThreadDetailsMemory";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { useT } from "~/i18n/useT";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: "Ahead of pace",
  on: "On pace",
  under: "Under pace",
};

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
  const windows = limits && matchedProvider && !notice ? limits.windows : [];
  const bars = windows.length + [contextWindow, notice, memory].filter(Boolean).length;

  return (
    <ThreadDetailsSection title={t("Usage")}>
      <div
        className={cn(
          "gap-x-4 gap-y-2 px-2 py-1 empty:hidden max-phone:px-4",
          // Three names and figures do not fit one line of the card, so they pair up instead, and
          // one left over takes the whole line.
          bars > 2 ? "grid grid-cols-2 *:last:odd:col-span-2" : "flex",
        )}
      >
        {contextWindow ? <ContextBar usage={contextWindow} /> : null}
        {windows.map((window) => (
          <LimitBar key={window.id} window={window} now={now} providerName={providerName} />
        ))}
        {notice ? (
          <UsageBar
            label={t("Limits")}
            left={null}
            value={t("Unavailable")}
            tooltip={<span className="text-foreground">{notice}</span>}
            opensUsage
          />
        ) : null}
        {memory ? (
          <MemoryBar environmentId={memory.environmentId} threadId={memory.threadId} />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function LimitBar({
  window,
  now,
  providerName,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly providerName: string;
}) {
  const t = useT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = remainingPercent(window);
  const pace = paceOf(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return (
    <UsageBar
      label={window.label}
      left={left}
      opensUsage
      tooltip={
        <>
          <span className="text-foreground">
            {providerName} · {t("{label}: {percent}% left", { label: window.label, percent: left })}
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
    />
  );
}

function ContextBar({ usage }: { readonly usage: ContextWindowSnapshot }) {
  const t = useT();
  const maxTokens = usage.maxTokens ?? null;
  const left =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(100 - Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const used = formatContextWindowTokens(usage.usedTokens);
  return (
    <UsageBar
      label={t("Context")}
      left={left}
      value={left === null ? used : undefined}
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
    />
  );
}

/** A label and figure over a thin bar of the room left; the whole column opens the tooltip. */
function UsageBar({
  label,
  left,
  value,
  tooltip,
  opensUsage = false,
}: {
  readonly label: string;
  readonly left: number | null;
  /** Replaces the percentage when there is none. */
  readonly value?: string | undefined;
  readonly tooltip: ReactNode;
  /** Makes the column a link to the Usage page's Limits view. */
  readonly opensUsage?: boolean;
}) {
  const t = useT();
  const tone = left === null ? null : usageRemainingTone(left);
  const props = {
    "aria-label":
      left !== null
        ? t("{label}: {percent}% left", { label, percent: left })
        : t("{label}: {value}", { label, value: value ?? "" }),
    className: cn(
      "flex min-w-0 flex-1 flex-col gap-1.5 rounded-sm py-0.5 text-2xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-phone:min-h-11 max-phone:justify-center",
      opensUsage ? "cursor-pointer" : "cursor-default",
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={opensUsage ? <Link to="/usage" {...props} /> : <div tabIndex={0} {...props} />}
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-muted-foreground">{label}</span>
          <UsageLimitValue emphasized={tone === "low" || tone === "empty"}>
            {value ?? `${left}%`}
          </UsageLimitValue>
        </span>
        <span className="h-0.5 overflow-hidden rounded-full bg-(--line-strong)">
          <span
            data-usage-fill={tone ?? undefined}
            className={cn(
              "block h-full rounded-full",
              tone === "low" ? "bg-warning" : tone === "empty" ? "bg-error" : "bg-(--t2)",
            )}
            style={{ width: `${tone === "empty" ? 100 : (left ?? 0)}%` }}
          />
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}

function MemoryBar({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const row = useThreadMemoryRow(environmentId, threadId);
  return <UsageBar label={row.label} left={row.left} value={row.value} tooltip={row.tooltip} />;
}
