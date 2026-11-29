import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@houston-app/contracts";
import { collectLimitAccounts } from "@houston-app/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  collectUsageSummaryGroups,
  compactPlan,
  fitUsageSummary,
  MAX_SUMMARY_ROWS,
} from "./sidebarUsageSummary.logic";

const NOW = Date.parse("2026-10-31T12:00:00.000Z");
const CHECKED_AT = "2026-10-31T11:58:00.000Z";

const session = (usedPercent: number): ServerProviderUsageWindow => ({
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent,
  resetsAt: "2026-10-31T13:30:00.000Z",
  windowDurationMins: 300,
});
const weekly = (usedPercent: number): ServerProviderUsageWindow => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent,
  resetsAt: "2026-11-04T12:00:00.000Z",
  windowDurationMins: 10_080,
});

function claude(
  id: string,
  windows: readonly ServerProviderUsageWindow[],
  email = `${id}@example.com`,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "2.1.0",
    status: "ready",
    auth: { status: "authenticated", email, label: "Claude Max Subscription" },
    checkedAt: CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt: CHECKED_AT, windows },
  };
}

function groupsOf(providers: readonly ServerProvider[]) {
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      { entry: { target: { label: "Desk" } }, serverConfig: { providers } },
    ],
  ]);
  return collectUsageSummaryGroups(collectLimitAccounts(presentations, NOW), NOW);
}

describe("collectUsageSummaryGroups", () => {
  it("reports what is left and when it resets, per account", () => {
    const [group] = groupsOf([claude("work", [session(12), weekly(70)])]);
    expect(group?.rows).toEqual([
      { id: "five_hour", label: "Session", remaining: 88, resetsIn: "resets in 1h 30m" },
      { id: "seven_day", label: "Weekly", remaining: 30, resetsIn: "resets in 4d 0h" },
    ]);
  });

  it("keeps two accounts of one provider apart", () => {
    const groups = groupsOf([
      claude("work", [session(10)]),
      claude("home", [session(90)], "home@example.com"),
    ]);
    expect(groups.map((group) => group.rows[0]?.remaining).toSorted()).toEqual([10, 90]);
  });

  it("omits an account with no usable limits", () => {
    const failed = {
      ...claude("work", []),
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "probeFailed" as const },
      },
    };
    expect(groupsOf([failed])).toEqual([]);
  });
});

describe("fitUsageSummary", () => {
  const many = groupsOf(
    ["a", "b", "c"].map((id) => claude(id, [session(10), weekly(20)], `${id}@example.com`)),
  );

  it("shows at most four rows and counts the rest", () => {
    const { shown, hidden } = fitUsageSummary(many, { height: 2000, fontScale: 1 });
    expect(shown.flatMap((group) => group.rows)).toHaveLength(MAX_SUMMARY_ROWS);
    expect(hidden).toBe(2);
  });

  it("shows every row, and no count, when there are four or fewer", () => {
    const { shown, hidden } = fitUsageSummary(many.slice(0, 2), { height: 2000, fontScale: 1 });
    expect(shown.flatMap((group) => group.rows)).toHaveLength(4);
    expect(hidden).toBe(0);
  });

  it("shows fewer rows in a short window", () => {
    const tall = fitUsageSummary(many, { height: 900, fontScale: 1 });
    const short = fitUsageSummary(many, { height: 300, fontScale: 1 });
    const count = (fit: typeof tall) => fit.shown.flatMap((group) => group.rows).length;
    expect(count(short)).toBeLessThan(count(tall));
    expect(short.hidden + count(short)).toBe(6);
  });

  it("shows fewer rows at a larger interface font", () => {
    const normal = fitUsageSummary(many, { height: 420, fontScale: 1 });
    const large = fitUsageSummary(many, { height: 420, fontScale: 1.5 });
    const count = (fit: typeof normal) => fit.shown.flatMap((group) => group.rows).length;
    expect(count(large)).toBeLessThan(count(normal));
  });

  it("drops a group heading together with its last row", () => {
    const { shown } = fitUsageSummary(many, { height: 2000, fontScale: 1 });
    expect(shown).toHaveLength(2);
    expect(shown.every((group) => group.rows.length > 0)).toBe(true);
  });
});

describe("compactPlan", () => {
  it.each([
    ["Claude Max Subscription", "Max"],
    ["ChatGPT Pro", "Pro"],
    ["Pro", "Pro"],
    ["Claude", "Claude"],
    ["Team Subscription", "Team"],
  ])("shortens %s to %s", (plan, expected) => {
    expect(compactPlan(plan)).toBe(expected);
  });
});
