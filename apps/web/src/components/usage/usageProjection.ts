import type { ServerProviderUsageWindow } from "@houston-app/contracts";

const MINUTE = 60_000;

/**
 * Below this elapsed share the average pace is one or two requests divided by almost no time,
 * so no time of running out is stated. 5% is 15 minutes of a 5 hour window.
 */
const MIN_ELAPSED_SHARE = 0.05;

/**
 * An average pace cannot tell a near miss from a near hit, so a gap under 3% of the window
 * (9 minutes of 5 hours, 5 hours of a week) is called tight instead of naming a time.
 */
const MIN_GAP_SHARE = 0.03;

type ProjectionStatus =
  | "limit"
  | "runsOut"
  | "tight"
  /** The reading is so old that the pace it gives would already have run out. */
  | "stale"
  | "lasts"
  /** The window has only just started. */
  | "fresh"
  /** The provider reported no reset time or window length. */
  | "unknown";

export interface Projection {
  readonly status: ProjectionStatus;
  readonly usedPercent: number;
  readonly leftPercent: number;
  /** Null when `status` is `unknown`, and `resetsAt` may then still be known. */
  readonly startsAt: number | null;
  readonly resetsAt: number | null;
  /** When the average pace reaches the limit. Set only for `runsOut`. */
  readonly runsOutAt: number | null;
  /** Percent used at the reset if the average pace holds, capped at 100. */
  readonly usedAtReset: number | null;
}

/**
 * Projects a window from its average pace. `observedAt` is when `usedPercent` was read, which
 * the pace divides by, so an old reading does not look slower than it was.
 */
export function projectWindow(
  window: ServerProviderUsageWindow,
  now: number,
  observedAt: number = now,
): Projection {
  const usedPercent = Math.min(100, Math.max(0, window.usedPercent));
  const parsed = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  const resetsAt = Number.isFinite(parsed) && parsed > now ? parsed : null;
  const duration = (window.windowDurationMins ?? 0) * MINUTE;
  const startsAt = resetsAt === null || duration <= 0 ? null : resetsAt - duration;
  const base = {
    usedPercent,
    leftPercent: Math.round(100 - usedPercent),
    startsAt,
    resetsAt,
    runsOutAt: null,
    usedAtReset: null,
  };
  if (usedPercent >= 100) return { ...base, status: "limit", usedAtReset: 100 };
  if (resetsAt === null || startsAt === null) return { ...base, status: "unknown" };
  const elapsed = Math.min(duration, Math.max(0, Math.min(now, observedAt) - startsAt));
  if (elapsed / duration < MIN_ELAPSED_SHARE) return { ...base, status: "fresh" };
  const atReset = (usedPercent * duration) / elapsed;
  if (atReset <= 100) return { ...base, status: "lasts", usedAtReset: atReset };
  const runsOutAt = Math.round((startsAt + (elapsed * 100) / usedPercent) / MINUTE) * MINUTE;
  if (runsOutAt <= now) return { ...base, status: "stale" };
  if (resetsAt - runsOutAt < duration * MIN_GAP_SHARE) {
    return { ...base, status: "tight", usedAtReset: 100 };
  }
  return { ...base, status: "runsOut", runsOutAt, usedAtReset: 100 };
}
