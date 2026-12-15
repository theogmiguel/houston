import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { checkTimeZone, nextCronAfter, parseCron } from "./cron.ts";
import { currentSlot, isMissed, nextRunOf } from "./scheduling.ts";

const at = (iso: string) => Date.parse(iso);
const next = (expression: string, timeZone: string, after: string) => {
  const found = nextCronAfter(parseCron(expression), timeZone, at(after));
  return found === null ? null : DateTime.formatIso(DateTime.makeUnsafe(found));
};

describe("cron expressions", () => {
  it("find the next time for lists, ranges, steps, names and weekdays", () => {
    assert.equal(next("30 9 * * 1-5", "UTC", "2026-12-11T10:00:00Z"), "2026-12-14T09:30:00.000Z");
    assert.equal(next("*/15 * * * *", "UTC", "2026-12-11T10:07:00Z"), "2026-12-11T10:15:00.000Z");
    assert.equal(next("*/15 * * * *", "UTC", "2026-12-11T10:15:00Z"), "2026-12-11T10:30:00.000Z");
    assert.equal(
      next("0 0 1 jan,jul *", "UTC", "2026-12-11T10:00:00Z"),
      "2027-01-01T00:00:00.000Z",
    );
    assert.equal(
      next("0 12 * * mon-fri", "UTC", "2026-12-12T00:00:00Z"),
      "2026-12-14T12:00:00.000Z",
    );
    assert.equal(next("0 8 * * 7", "UTC", "2026-12-11T00:00:00Z"), "2026-12-13T08:00:00.000Z");
    // A step from one day runs to Saturday, as `*/2` does: it does not reach 7, which is Sunday.
    assert.deepStrictEqual([...parseCron("0 9 * * 1/2").daysOfWeek].toSorted(), [1, 3, 5]);
    assert.deepStrictEqual([...parseCron("0 9 * * 0/3").daysOfWeek].toSorted(), [0, 3, 6]);
    assert.deepStrictEqual([...parseCron("0 9 * * 7/2").daysOfWeek].toSorted(), [0]);
    // A range written up to 7 does include Sunday.
    assert.deepStrictEqual([...parseCron("0 9 * * 1-7/2").daysOfWeek].toSorted(), [0, 1, 3, 5]);
    assert.deepStrictEqual([...parseCron("0 9 * * 5-7").daysOfWeek].toSorted(), [0, 5, 6]);
    assert.equal(next("5-10/5 3 * * *", "UTC", "2026-12-11T03:05:00Z"), "2026-12-11T03:10:00.000Z");
  });

  it("read a day of the month and a day of the week, both written, as either", () => {
    // The 13th or a Friday: Friday 4 December comes first.
    assert.equal(next("0 0 13 * 5", "UTC", "2026-12-01T00:00:00Z"), "2026-12-04T00:00:00.000Z");
    assert.equal(next("0 0 29 2 *", "UTC", "2026-12-01T00:00:00Z"), "2028-02-29T00:00:00.000Z");
  });

  it("narrow a day by a star-step field when the other day field is a star-step too", () => {
    // Vixie cron: a day field that starts with "*" makes both day fields apply together.
    // Tuesday 2 January 2024; every second weekday-number (Sun, Tue, Thu, Sat) next fires on Thursday.
    assert.equal(next("0 0 * * */2", "UTC", "2024-01-02T00:00:00Z"), "2024-01-04T00:00:00.000Z");
    // Every odd day of the month after the 3rd is the 5th, not the 4th.
    assert.equal(next("0 0 */2 * *", "UTC", "2024-01-03T00:00:00Z"), "2024-01-05T00:00:00.000Z");
    // Both fields apply: an odd day that is also a Sunday, Tuesday, Thursday or Saturday.
    assert.equal(next("0 0 */2 * */2", "UTC", "2024-01-03T00:00:00Z"), "2024-01-07T00:00:00.000Z");
  });

  it("keep the either-day reading only when neither day field starts with a star", () => {
    // Day 15 or Monday: Monday 1 January 2024 comes first.
    assert.equal(next("0 0 15 * 1", "UTC", "2023-12-26T00:00:00Z"), "2024-01-01T00:00:00.000Z");
    // A list and a range written without a star are still either.
    assert.equal(
      next("0 0 10,20 * 1-2", "UTC", "2024-01-02T12:00:00Z"),
      "2024-01-08T00:00:00.000Z",
    );
    // A star in the other field leaves one field to decide.
    assert.equal(next("0 0 5 * *", "UTC", "2024-01-01T00:00:00Z"), "2024-01-05T00:00:00.000Z");
    assert.equal(next("0 0 * * 5", "UTC", "2024-01-05T00:00:00Z"), "2024-01-12T00:00:00.000Z");
    // Sunday as 0 and as 7 are the same day.
    assert.equal(next("0 0 * * 0", "UTC", "2024-01-01T00:00:00Z"), "2024-01-07T00:00:00.000Z");
    assert.equal(next("0 0 * * 7", "UTC", "2024-01-01T00:00:00Z"), "2024-01-07T00:00:00.000Z");
    assert.equal(next("0 0 */10 * 7", "UTC", "2024-01-01T00:00:00Z"), "2024-01-21T00:00:00.000Z");
  });

  it("follow the clock of the time zone, including a zone with no daylight saving", () => {
    assert.equal(
      next("0 9 * * *", "America/Sao_Paulo", "2026-12-11T00:00:00Z"),
      "2026-12-11T12:00:00.000Z",
    );
    assert.equal(
      next("0 9 * * *", "Asia/Kolkata", "2026-12-11T00:00:00Z"),
      "2026-12-11T03:30:00.000Z",
    );
  });

  it("skip a time the clocks jump over, and fire a repeated one once", () => {
    // New York, 8 March 2026: 02:00 became 03:00, so 02:30 did not happen that day.
    assert.equal(
      next("30 2 * * *", "America/New_York", "2026-03-07T12:00:00Z"),
      "2026-03-09T06:30:00.000Z",
    );
    // 1 November 2026: 01:30 happened twice, first in daylight time.
    assert.equal(
      next("30 1 * * *", "America/New_York", "2026-10-31T12:00:00Z"),
      "2026-11-01T05:30:00.000Z",
    );
    assert.equal(
      next("30 1 * * *", "America/New_York", "2026-11-01T05:30:00Z"),
      "2026-11-02T06:30:00.000Z",
    );
    // An hour that exists on both sides of the change keeps its wall-clock time.
    assert.equal(
      next("0 9 * * *", "America/New_York", "2026-03-07T20:00:00Z"),
      "2026-03-08T13:00:00.000Z",
    );
  });

  it("refuse what they cannot read, naming the value and the shape", () => {
    assert.throws(() => parseCron("* * * *"), /has 4 fields; it takes 5/);
    assert.throws(
      () => parseCron("61 * * * *"),
      /has 61, which is out of range, in its minute field/,
    );
    assert.throws(() => parseCron("*/0 * * * *"), /step of "0"/);
    assert.throws(() => parseCron("5-1 * * * *"), /runs backwards/);
    assert.throws(
      () => parseCron("* * * foo *"),
      /has "foo", which is not a number, in its month field/,
    );
    assert.throws(() => parseCron(""), /has 0 fields/);
    assert.throws(
      () => checkTimeZone("cron", "Mars/Olympus"),
      /"Mars\/Olympus" is not a time zone/,
    );
  });
});

describe("cron schedules", () => {
  const schedule = {
    type: "cron",
    expression: "30 2 * * *",
    timezone: "America/New_York",
  } as const;
  const time = (iso: string) => DateTime.makeUnsafe(Date.parse(iso));

  it("save the next time across a change of clocks", () => {
    const next = nextRunOf(schedule, time("2026-03-07T12:00:00Z"));
    assert.equal(DateTime.formatIso(next!), "2026-03-09T06:30:00.000Z");
  });

  it("are on time for a time up to ten minutes late and not beyond", () => {
    const due = time("2026-03-09T06:30:00Z");
    assert.isFalse(isMissed(schedule, due, time("2026-03-09T06:40:00Z")));
    assert.isTrue(isMissed(schedule, due, time("2026-03-09T06:40:01Z")));
    assert.equal(
      DateTime.formatIso(currentSlot(schedule, time("2026-03-09T06:35:00Z"))!),
      "2026-03-09T06:30:00.000Z",
    );
    assert.isNull(currentSlot(schedule, time("2026-03-09T06:45:00Z")));
  });
});
