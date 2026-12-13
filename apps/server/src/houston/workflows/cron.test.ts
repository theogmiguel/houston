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
    assert.equal(next("5-10/5 3 * * *", "UTC", "2026-12-11T03:05:00Z"), "2026-12-11T03:10:00.000Z");
  });

  it("read a day of the month and a day of the week, both written, as either", () => {
    // The 13th or a Friday: Friday 4 December comes first.
    assert.equal(next("0 0 13 * 5", "UTC", "2026-12-01T00:00:00Z"), "2026-12-04T00:00:00.000Z");
    assert.equal(next("0 0 29 2 *", "UTC", "2026-12-01T00:00:00Z"), "2028-02-29T00:00:00.000Z");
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
