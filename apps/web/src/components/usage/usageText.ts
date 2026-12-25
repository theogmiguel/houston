import type { ServerProviderUsageWindow } from "@houston-app/contracts";
import type { TimestampFormat } from "@houston-app/contracts/settings";
import * as shared from "@houston-app/shared/usageFormat";
import { formatDuration, formatResetsIn } from "@houston-app/shared/usageLimits";

import { getActiveLocale } from "../../i18n/locale";
import type { Translate } from "../../i18n/useT";
import { formatUpcomingTimestamp, resolveHour12 } from "../../timestampFormat";

export const formatUsd = (value: number) => shared.formatUsd(value, getActiveLocale());
export const formatTokens = (value: number) => shared.formatTokens(value, getActiveLocale());
export const formatCount = (value: number) => shared.formatCount(value, getActiveLocale());
export const formatPercent = (share: number, digits?: number) =>
  shared.formatPercent(share, digits, getActiveLocale());
export const formatDayShort = (day: string) => shared.formatDayShort(day, getActiveLocale());
export const formatHourShort = (hourStart: string, timeZone?: string, hour12?: boolean) =>
  shared.formatHourShort(hourStart, timeZone, hour12, getActiveLocale());
export const formatRelativeHourShort = (
  hourStart: string,
  relativeTo: string,
  timeZone?: string,
  hour12?: boolean,
) => shared.formatRelativeHourShort(hourStart, relativeTo, timeZone, hour12, getActiveLocale());

export function sessionsText(value: number, t: Translate): string {
  const count = Math.round(value);
  return count === 1 ? t("1 session") : t("{count} sessions", { count: formatCount(count) });
}

/** The provider's window name in the interface language; an unknown one stays as reported. */
export function windowLabelText(label: string, t: Translate): string {
  const weekly = "Weekly · ";
  return label.startsWith(weekly)
    ? t("Weekly · {model}", { model: label.slice(weekly.length) })
    : t(label);
}

export function resetsInText(
  window: ServerProviderUsageWindow,
  now: number,
  t: Translate,
): string | null {
  const english = formatResetsIn(window, now);
  if (english === null) return null;
  if (english === "resets now") return t("resets now");
  if (english === "Resets momentarily") return t("Resets momentarily");
  return t("resets in {duration}", {
    duration: formatDuration(Date.parse(window.resetsAt!) - now),
  });
}

/** The countdown beside a ↻ glyph, which already says "resets". */
export function compactResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  t: Translate,
): string | null {
  const english = formatResetsIn(window, now);
  if (english === null) return null;
  return english.startsWith("resets in ")
    ? `↻ ${formatDuration(Date.parse(window.resetsAt!) - now)}`
    : resetsInText(window, now, t);
}

export function upcomingText(
  isoDate: string,
  timestampFormat: TimestampFormat,
  now: number,
): string {
  const locale = getActiveLocale();
  if (locale === "en") return formatUpcomingTimestamp(isoDate, timestampFormat, now);
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  const time = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: resolveHour12(timestampFormat),
  }).format(date);
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric" }).format(date);
  return `${day} ${time}`;
}
