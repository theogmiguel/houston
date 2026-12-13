// When a schedule next runs, and which of its times a server back from a stop is still on time
// for. A cron schedule answers here; every other schedule is the scheduled tasks' own.
import * as DateTime from "effect/DateTime";

import {
  currentFixedTimeSlot,
  isMissedFixedTimeRun,
  MISSED_FIXED_TIME_GRACE_MS,
  nextScheduledRunAt,
} from "../../scheduledTasks/Schedule.ts";
import type { ScheduleTrigger } from "../../workflows/triggers.ts";
import { type Cron, nextCronAfter, parseCron } from "./cron.ts";

type Schedule = ScheduleTrigger["schedule"];
type CronSchedule = Extract<Schedule, { readonly type: "cron" }>;

const parsed = new Map<string, Cron>();
const cronOf = (schedule: CronSchedule): Cron => {
  const kept = parsed.get(schedule.expression);
  if (kept !== undefined) return kept;
  const made = parseCron(schedule.expression);
  parsed.set(schedule.expression, made);
  return made;
};

const cronAfter = (schedule: CronSchedule, afterMs: number): DateTime.DateTime | null => {
  const next = nextCronAfter(cronOf(schedule), schedule.timezone, afterMs);
  return next === null ? null : DateTime.makeUnsafe(next);
};

export const nextRunOf = (schedule: Schedule, from: DateTime.DateTime): DateTime.DateTime | null =>
  schedule.type === "cron"
    ? cronAfter(schedule, DateTime.toEpochMillis(from))
    : nextScheduledRunAt(schedule, from);

/** Whether the time the schedule was due is further back than a server may be late for. */
export const isMissed = (
  schedule: Schedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
): boolean =>
  schedule.type === "cron"
    ? DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > MISSED_FIXED_TIME_GRACE_MS
    : isMissedFixedTimeRun(schedule, dueAt, now);

/**
 * The time of the schedule that `now` is no more than the grace period past, if any: a server
 * back after missing one time can still be on time for a later one.
 */
export const currentSlot = (
  schedule: Schedule,
  now: DateTime.DateTime,
): DateTime.DateTime | null => {
  if (schedule.type !== "cron") return currentFixedTimeSlot(schedule, now);
  const slot = cronAfter(schedule, DateTime.toEpochMillis(now) - MISSED_FIXED_TIME_GRACE_MS - 1);
  return slot !== null && DateTime.toEpochMillis(slot) <= DateTime.toEpochMillis(now) ? slot : null;
};
