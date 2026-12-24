import type { TimestampFormat } from "@houston-app/contracts/settings";

import type { Translate } from "~/i18n/useT";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatUpcomingTimestamp } from "../../timestampFormat";

const WINDOW_NAME = { session: "Session", weekly: "Weekly", monthly: "Monthly" } as const;

/**
 * The sentence for a provider that has no usage left, from what the snapshot already carries: a
 * turn it rejected, or a probed window that is full. Null while it has usage.
 */
export function modelPickerUsageLimit(
  entry: ProviderInstanceEntry,
  timestampFormat: TimestampFormat,
  t: Translate,
  nowMs: number = Date.now(),
): string | null {
  const readiness = entry.snapshot.readiness;
  const full = entry.snapshot.usageLimits?.windows.find(
    (window) =>
      window.usedPercent >= 100 &&
      (window.resetsAt === undefined || Date.parse(window.resetsAt) > nowMs),
  );
  if (readiness?.state !== "outOfUsage" && !full) return null;
  const window = full
    ? full.kind === "other"
      ? full.label
      : t(WINDOW_NAME[full.kind])
    : t("Usage");
  const resetsAt =
    full?.resetsAt ?? (readiness?.state === "outOfUsage" ? readiness.resetsAt : null);
  if (!resetsAt || !(Date.parse(resetsAt) > nowMs)) return t("{window} limit reached", { window });
  const time = formatUpcomingTimestamp(resetsAt, timestampFormat, nowMs);
  return new Date(resetsAt).toDateString() === new Date(nowMs).toDateString()
    ? t("{window} limit reached, resets at {time}", { window, time })
    : t("{window} limit reached, resets {time}", { window, time });
}
