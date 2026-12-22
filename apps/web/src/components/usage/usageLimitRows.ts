import type { ServerProviderUsageWindow, UsageProviderKind } from "@houston-app/contracts";
import {
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  formatDuration,
  type LimitAccount,
} from "@houston-app/shared/usageLimits";

import { providerClients } from "../settings/providerDriverMeta";
import { projectWindow, type Projection } from "./usageProjection";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";

export interface LimitRowAccount {
  readonly account: LimitAccount;
  readonly window: ServerProviderUsageWindow;
  readonly projection: Projection;
}

/** One provider window, pooled over every account that reports it. */
export interface LimitRow {
  readonly key: string;
  readonly driver: LimitAccount["driver"];
  readonly provider: UsageProviderKind | undefined;
  readonly agent: string;
  readonly name: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly durationMins: number | undefined;
  readonly leftPercent: number;
  /** Most room first. */
  readonly accounts: readonly LimitRowAccount[];
  /** The account that can still be used longest, which is what the row says. */
  readonly best: LimitRowAccount;
}

const SHORT_AGENT_NAMES: Partial<Record<string, string>> = { claudeAgent: "Claude" };

function agentName(driver: LimitAccount["driver"]): string {
  return SHORT_AGENT_NAMES[driver] ?? providerClients.get(driver)?.label ?? String(driver);
}

export function providerOfDriver(driver: LimitAccount["driver"]): UsageProviderKind | undefined {
  return PROVIDER_ORDER.find((provider) => PROVIDER_PRESENTATION[provider].driverKind === driver);
}

/** Lower is more room. */
function roominess({ projection }: LimitRowAccount): readonly [number, number] {
  switch (projection.status) {
    case "lasts":
      return [0, projection.usedPercent];
    case "fresh":
      return [1, projection.usedPercent];
    case "unknown":
      return [2, projection.usedPercent];
    case "tight":
      return [3, projection.usedPercent];
    case "stale":
      return [4, projection.usedPercent];
    case "runsOut":
      return [5, -(projection.runsOutAt ?? 0)];
    case "limit":
      return [6, projection.resetsAt ?? Number.MAX_SAFE_INTEGER];
  }
}

/** Lower is more urgent: at the limit, then the soonest to run out, then the fullest. */
function urgency({ best }: LimitRow): readonly [number, number] {
  const { projection } = best;
  if (projection.status === "limit") return [0, -(projection.resetsAt ?? 0)];
  if (projection.status === "runsOut") return [1, projection.runsOutAt ?? 0];
  return [2, -projection.usedPercent];
}

const byPair =
  <T>(key: (value: T) => readonly [number, number]) =>
  (left: T, right: T) => {
    const [a, b] = [key(left), key(right)];
    return a[0] - b[0] || a[1] - b[1];
  };

export function buildLimitRows(accounts: readonly LimitAccount[], now: number): LimitRow[] {
  return collectLimitPools(accounts, now).flatMap((pool) =>
    displayLimitWindows(pool).flatMap((pooled) => {
      const members = pooled.members
        .map(({ account, window }) => {
          const checkedAt = Date.parse(account.limits.checkedAt ?? "");
          return {
            account,
            window,
            projection: projectWindow(window, now, Number.isFinite(checkedAt) ? checkedAt : now),
          };
        })
        .toSorted(byPair(roominess));
      const best = members[0];
      if (best === undefined) return [];
      const label =
        (pool.driver === "cursor" ? cursorUsageWindowDetails(pooled.id)?.label : undefined) ??
        pooled.label;
      const agent = agentName(pool.driver);
      return [
        {
          key: `${pool.driver}:${pooled.kind}:${pooled.id}`,
          driver: pool.driver,
          provider: providerOfDriver(pool.driver),
          agent,
          name: `${agent} ${label.charAt(0).toLowerCase()}${label.slice(1)}`,
          kind: pooled.kind,
          durationMins: best.window.windowDurationMins,
          leftPercent: pooled.remainingPercent,
          accounts: members,
          best,
        },
      ];
    }),
  );
}

export function mostUrgentRow(rows: readonly LimitRow[]): LimitRow | null {
  return rows.toSorted(byPair(urgency))[0] ?? null;
}

export function formatMoment(
  at: number,
  now: number,
  hour12: boolean,
  weekday: "short" | "long" = "short",
): string {
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12,
  }).format(at);
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time;
  return `${new Intl.DateTimeFormat("en-US", { weekday }).format(at)} ${time}`;
}

export function windowLength(durationMins: number | undefined): string | null {
  if (!durationMins) return null;
  if (durationMins % 1440 === 0) return `${durationMins / 1440} day window`;
  if (durationMins % 60 === 0) return `${durationMins / 60} hour window`;
  return `${durationMins} minute window`;
}

export function rowVerdict(row: LimitRow, now: number, hour12: boolean): string {
  const { projection } = row.best;
  const pooled = row.accounts.length > 1;
  switch (projection.status) {
    case "limit":
      return projection.resetsAt === null
        ? "At the limit"
        : `Back in ${formatDuration(projection.resetsAt - now)}`;
    case "runsOut":
      return pooled
        ? "All accounts running out"
        : `Runs out ${formatMoment(projection.runsOutAt!, now, hour12)}`;
    case "tight":
      return "Barely lasts until reset";
    case "lasts":
      return "Lasts until reset";
    case "fresh":
      return "Too soon to tell";
    case "stale":
      return "Not read recently";
    case "unknown":
      return "No reset time reported";
  }
}

export function isWarning(row: LimitRow): boolean {
  return row.best.projection.status === "runsOut" || row.best.projection.status === "limit";
}

/** Names a later limit that costs more time than the one the headline is about. */
export function longerOutage(
  rows: readonly LimitRow[],
  now: number,
  hour12: boolean,
): string | null {
  const gap = ({ best: { projection }, accounts }: LimitRow) =>
    accounts.length > 1 || projection.runsOutAt === null || projection.resetsAt === null
      ? 0
      : projection.resetsAt - projection.runsOutAt;
  const focus = mostUrgentRow(rows);
  const longest = rows.toSorted((left, right) => gap(right) - gap(left))[0];
  if (!focus || !longest || longest === focus || gap(longest) <= gap(focus)) return null;
  const at = formatMoment(longest.best.projection.runsOutAt!, now, hour12, "long");
  return `${longest.name} runs out ${at}, ${formatDuration(gap(longest))} before it resets.`;
}

export function headline(rows: readonly LimitRow[], now: number, hour12: boolean): string {
  const focus = mostUrgentRow(rows);
  if (focus === null) return "No plan limit is reported.";
  const { projection } = focus.best;
  const pooled = focus.accounts.length > 1;
  // A session limit is the agent's plain limit; longer windows say which one.
  const subject = focus.kind === "session" ? focus.agent : focus.name;

  if (projection.status === "limit") {
    const until =
      projection.resetsAt === null
        ? ""
        : ` until ${formatMoment(projection.resetsAt, now, hour12, "long")}, ${formatDuration(projection.resetsAt - now)} from now`;
    const other = rows.find((row) => row.driver !== focus.driver);
    const left = other
      ? Math.min(...rows.filter((row) => row.driver === other.driver).map((row) => row.leftPercent))
      : 0;
    const room = other && left > 0 ? ` ${other.agent} still has ${left}% left.` : "";
    const who = pooled
      ? `Every account is at the ${focus.name} limit`
      : `${subject} is at its limit`;
    return `${who}${until}.${room}`;
  }
  if (projection.status === "runsOut") {
    if (pooled) {
      return `Every ${focus.agent} account is on pace to run out of its ${focus.kind} limit before it resets.`;
    }
    const at = formatMoment(projection.runsOutAt!, now, hour12, "long");
    return `${subject} runs out around ${at}, ${formatDuration(projection.resetsAt! - projection.runsOutAt!)} before it resets.`;
  }
  const statuses = rows.map((row) => row.best.projection.status);
  const tight = rows.find((row) => row.best.projection.status === "tight");
  if (tight) return `${tight.name} barely lasts until it resets.`;
  if (statuses.every((status) => status === "lasts")) return "Every limit lasts until it resets.";
  if (statuses.includes("lasts")) return "No limit is on pace to run out so far.";
  return "Too soon to tell how long your limits will last.";
}
