import { ProviderDriverKind } from "@houston-app/contracts";
import type { LimitAccount } from "@houston-app/shared/usageLimits";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { setActiveLocale } from "../../i18n/locale";
import { loadCatalogue, translate } from "../../i18n/translate";
import type { Translate } from "../../i18n/useT";

import { buildLimitRows, headline, longerOutage, rowVerdict } from "./usageLimitRows";

const NOW = Date.parse("2026-12-22T14:32:00.000Z");
const HOUR = 3_600_000;
const t: Translate = (source, params) => translate("en", source, params);

function account(key: string, driver: string, usedPercent: number, elapsedHours = 2): LimitAccount {
  return {
    key,
    driver: ProviderDriverKind.make(driver),
    displayName: null,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: {
      checkedAt: new Date(NOW).toISOString(),
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent,
          resetsAt: new Date(NOW + (5 - elapsedHours) * HOUR).toISOString(),
          windowDurationMins: 300,
        },
      ],
    },
  };
}

describe("plan limit rows", () => {
  it("reads a pooled window from the account that can be used longest", () => {
    const rows = buildLimitRows(
      [account("a", "claudeAgent", 100), account("b", "claudeAgent", 20)],
      NOW,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.accounts).toHaveLength(2);
    expect(rows[0]!.best.account.key).toBe("b");
    expect(rows[0]!.leftPercent).toBe(40);
    expect(headline(rows, NOW, true, t)).toBe("Every limit lasts until it resets.");
  });

  it("names no time when every pooled account is running out", () => {
    const rows = buildLimitRows(
      [account("a", "claudeAgent", 80), account("b", "claudeAgent", 90)],
      NOW,
    );
    expect(headline(rows, NOW, true, t)).toBe(
      "Every Claude account is on pace to run out of its session limit before it resets.",
    );
    expect(rowVerdict(rows[0]!, NOW, true, t)).toBe("All accounts running out");
    expect(longerOutage(rows, NOW, true, t)).toBeNull();
  });

  it("says another agent still has room when one is at its limit", () => {
    const rows = buildLimitRows([account("a", "claudeAgent", 100), account("b", "codex", 20)], NOW);
    expect(headline(rows, NOW, true, t)).toContain("Claude is at its limit until");
    expect(headline(rows, NOW, true, t)).toContain("Codex still has 80% left.");
  });

  it("does not claim limits will last from a window that just started", () => {
    const rows = buildLimitRows([account("a", "claudeAgent", 5, 0.1)], NOW);
    expect(headline(rows, NOW, true, t)).toBe("Too soon to tell how long your limits will last.");
  });

  it("says so when nothing reports a limit", () => {
    expect(headline([], NOW, true, t)).toBe("No plan limit is reported.");
  });
});

describe("plan limit rows in Portuguese", () => {
  afterEach(() => setActiveLocale("en"));

  it("writes the headline and its date in Portuguese", async () => {
    await loadCatalogue("pt-BR");
    setActiveLocale("pt-BR");
    const portuguese: Translate = (source, params) => translate("pt-BR", source, params);
    const spent = account("a", "claudeAgent", 100);
    const resetsAt = new Date(NOW + 72 * HOUR);
    const rows = buildLimitRows(
      [
        {
          ...spent,
          limits: {
            ...spent.limits,
            windows: [
              {
                id: "weekly",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 100,
                resetsAt: resetsAt.toISOString(),
                windowDurationMins: 10_080,
              },
            ],
          },
        },
      ],
      NOW,
    );
    const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "long" }).format(resetsAt);
    const text = headline(rows, NOW, false, portuguese);
    expect(text).toContain(`Semanal do Claude está no limite até ${weekday}`);
  });
});
