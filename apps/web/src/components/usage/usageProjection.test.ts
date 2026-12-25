import type { ServerProviderUsageWindow } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import { projectWindow } from "./usageProjection";

const NOW = Date.parse("2026-12-22T14:32:00.000Z");
const HOUR = 3_600_000;

/** A 5 hour window that started `elapsedHours` ago. */
const window = (usedPercent: number, elapsedHours: number): ServerProviderUsageWindow => ({
  id: "session",
  kind: "session",
  label: "Session",
  usedPercent,
  resetsAt: new Date(NOW + (5 - elapsedHours) * HOUR).toISOString(),
  windowDurationMins: 300,
});

describe("projectWindow", () => {
  it("states when the average pace reaches the limit", () => {
    const projection = projectWindow(window(80, 2), NOW);
    expect(projection.status).toBe("runsOut");
    expect(projection.runsOutAt).toBe(NOW + 0.5 * HOUR);
  });

  it("says a window lasts when the pace stays under the limit", () => {
    expect(projectWindow(window(30, 2.5), NOW)).toMatchObject({
      status: "lasts",
      usedAtReset: 60,
      runsOutAt: null,
    });
  });

  it("names no time for a near miss", () => {
    expect(projectWindow(window(81, 4), NOW).status).toBe("tight");
  });

  it("projects nothing from a window that just started", () => {
    expect(projectWindow(window(20, 0.1), NOW)).toMatchObject({
      status: "fresh",
      usedAtReset: null,
    });
  });

  it("projects nothing without a reset time or a window length", () => {
    const { resetsAt: _resetsAt, ...noReset } = window(40, 2);
    const { windowDurationMins: _duration, ...noDuration } = window(40, 2);
    expect(projectWindow(noReset, NOW).status).toBe("unknown");
    expect(projectWindow(noDuration, NOW)).toMatchObject({ status: "unknown", startsAt: null });
  });

  it("divides by the time of the reading, not by now", () => {
    // 40% used 1 hour in is a fast pace; divided by 2 hours it would look like it lasts.
    expect(projectWindow(window(40, 2), NOW, NOW - HOUR).status).toBe("runsOut");
  });

  it("says nothing from a reading whose pace would already have run out", () => {
    expect(projectWindow(window(90, 4), NOW, NOW - 3 * HOUR).status).toBe("stale");
  });

  it("reports a spent window as at its limit, even without a reset time", () => {
    const { resetsAt: _resetsAt, ...noReset } = window(100, 2);
    expect(projectWindow(noReset, NOW)).toMatchObject({ status: "limit", leftPercent: 0 });
  });
});
