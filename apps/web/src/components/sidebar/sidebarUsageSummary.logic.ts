import {
  collectLimitPools,
  displayLimitWindows,
  cursorUsageWindowDetails,
  formatResetsIn,
  type LimitAccount,
} from "@houston-app/shared/usageLimits";

export interface UsageSummaryRow {
  readonly id: string;
  readonly label: string;
  readonly remaining: number;
  readonly resetsIn: string | null;
}

export interface UsageSummaryGroup {
  readonly key: string;
  readonly account: LimitAccount;
  readonly rows: readonly UsageSummaryRow[];
}

/** The most quota rows the tooltip shows, however tall the window is. */
export const MAX_SUMMARY_ROWS = 4;

// Heights in px at the default interface font size, measured on the rendered tooltip;
// the short-window test in SidebarUsageSummary.browser.test.tsx fails if they run low.
const POPUP_PADDING_PX = 14;
const GROUP_HEADING_PX = 30;
const ROW_PX = 46;
const MORE_ROW_PX = 35;
// The footer, the tooltip offset and the viewport collision padding sit between the tooltip and the top of the window.
const VIEWPORT_RESERVE_PX = 72;

/**
 * One group per account, with each window shown the way the Usage screen shows it: the same
 * pooling rules decide which windows exist, what is left and when it resets.
 */
export function collectUsageSummaryGroups(
  accounts: readonly LimitAccount[],
  now: number,
): readonly UsageSummaryGroup[] {
  return accounts.flatMap((account) => {
    const [pool] = collectLimitPools([account], now);
    if (!pool) return [];
    const rows = displayLimitWindows(pool).map((window) => ({
      id: window.id,
      label:
        (pool.driver === "cursor" ? cursorUsageWindowDetails(window.id)?.label : undefined) ??
        window.label,
      remaining: window.remainingPercent,
      resetsIn: formatResetsIn(window.members[0]!.window, now),
    }));
    return rows.length > 0 ? [{ key: account.key, account, rows }] : [];
  });
}

function estimatedHeight(groups: number, rows: number, cut: boolean, fontScale: number): number {
  return (
    fontScale *
    (POPUP_PADDING_PX + groups * GROUP_HEADING_PX + rows * ROW_PX + (cut ? MORE_ROW_PX : 0))
  );
}

/** Keeps leading rows, group by group, so the tooltip never needs to scroll or leave the viewport. */
export function fitUsageSummary(
  groups: readonly UsageSummaryGroup[],
  viewport: { readonly height: number; readonly fontScale: number },
): { readonly shown: readonly UsageSummaryGroup[]; readonly hidden: number } {
  const total = groups.reduce((count, group) => count + group.rows.length, 0);
  const budget = viewport.height - VIEWPORT_RESERVE_PX;
  const take = (limit: number) => {
    let left = limit;
    return groups.flatMap((group) => {
      const rows = group.rows.slice(0, left);
      left -= rows.length;
      return rows.length > 0 ? [{ ...group, rows }] : [];
    });
  };
  for (let limit = Math.min(MAX_SUMMARY_ROWS, total); limit > 0; limit -= 1) {
    const shown = take(limit);
    if (estimatedHeight(shown.length, limit, limit < total, viewport.fontScale) <= budget) {
      return { shown, hidden: total - limit };
    }
  }
  return { shown: [], hidden: total };
}

const PLAN_PROVIDER_PREFIX = /^(?:claude|chatgpt|codex|cursor|grok|opencode)\s+/i;
const PLAN_SUBSCRIPTION_SUFFIX = /\s+subscription$/i;

/** The provider is already in the heading, so "Claude Max Subscription" reads as "Max". */
export function compactPlan(plan: string): string {
  const compact = plan.replace(PLAN_PROVIDER_PREFIX, "").replace(PLAN_SUBSCRIPTION_SUFFIX, "");
  return compact.trim() === "" ? plan : compact;
}
