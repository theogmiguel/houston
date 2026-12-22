import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  UsageProviderKind,
  UsageTokenTotals,
} from "@houston-app/contracts";
import type { MergedUsage } from "@houston-app/shared/usageMerge";

export type RankingGrouping = "threads" | "projects" | "models";

/** One queried window, narrowed to the providers it was queried for. */
export interface RankingSource {
  readonly merged: MergedUsage;
  /** Null counts every provider. */
  readonly providers: ReadonlySet<UsageProviderKind> | null;
}

export interface RankingThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

type RankingTarget =
  | ({ readonly type: "thread" } & RankingThread)
  | {
      readonly type: "project";
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    }
  | { readonly type: "model"; readonly provider: UsageProviderKind; readonly model: string }
  | { readonly type: "unlinked" };

export interface RankingRow {
  readonly key: string;
  readonly target: RankingTarget;
  readonly tokens: number;
  readonly costUsd: number;
  /** Set when none of the row's records have a price. */
  readonly unpriced: boolean;
  /** Set only on thread rows that sub-agent threads were folded into. */
  readonly subagents?: {
    readonly count: number;
    readonly tokens: number;
    readonly costUsd: number;
  };
}

export interface Ranking {
  readonly rows: readonly RankingRow[];
  /** Cost, unless nothing in the window has a price. */
  readonly shareOf: "cost" | "tokens";
}

export function totalTokens(tokens: UsageTokenTotals): number {
  return (
    tokens.uncachedInputTokens +
    tokens.cachedInputTokens +
    tokens.cacheCreationTokens +
    tokens.outputTokens
  );
}

interface Entry {
  readonly target: RankingTarget;
  readonly tokens: number;
  readonly costUsd: number;
  readonly unpriced: boolean;
  /** The sub-agent thread this usage came from, when folded into its parent. */
  readonly child?: string;
}

function entriesOf(
  grouping: RankingGrouping,
  { merged, providers }: RankingSource,
  parentOf: (thread: RankingThread) => RankingThread,
): Entry[] {
  const counts = (provider: UsageProviderKind) => providers === null || providers.has(provider);
  if (grouping === "models") {
    return merged.models
      .filter((model) => counts(model.provider))
      .map((model) => ({
        target: { type: "model", provider: model.provider, model: model.model },
        tokens: model.totalTokens,
        costUsd: model.costUsd,
        unpriced: model.records > 0 && model.unpricedRecords >= model.records,
      }));
  }
  return merged.threads
    .filter((thread) => counts(thread.provider))
    .map((thread): Entry => {
      const usage = {
        tokens: totalTokens(thread.tokens),
        costUsd: thread.costUsd,
        unpriced: false,
      };
      const { environmentId, threadId, projectId } = thread;
      if (environmentId === null || threadId === null || projectId === null) {
        return { ...usage, target: { type: "unlinked" } };
      }
      if (grouping === "projects") {
        return { ...usage, target: { type: "project", environmentId, projectId } };
      }
      const root = parentOf({ environmentId, threadId });
      return {
        ...usage,
        target: { type: "thread", ...root },
        ...(root.threadId === threadId && root.environmentId === environmentId
          ? {}
          : { child: threadId }),
      };
    });
}

function targetKey(target: RankingTarget): string {
  switch (target.type) {
    case "thread":
      return JSON.stringify([target.environmentId, target.threadId]);
    case "project":
      return JSON.stringify([target.environmentId, target.projectId]);
    case "model":
      return JSON.stringify([target.provider, target.model]);
    case "unlinked":
      return "unlinked";
  }
}

export function rankUsage(
  grouping: RankingGrouping,
  sources: readonly RankingSource[],
  parentOf: (thread: RankingThread) => RankingThread = (thread) => thread,
): Ranking {
  const rows = new Map<
    string,
    Omit<RankingRow, "subagents"> & {
      children: Set<string>;
      childTokens: number;
      childCostUsd: number;
    }
  >();
  for (const source of sources) {
    for (const entry of entriesOf(grouping, source, parentOf)) {
      const key = targetKey(entry.target);
      const row = rows.get(key);
      const children = row?.children ?? new Set<string>();
      if (entry.child !== undefined) children.add(entry.child);
      rows.set(key, {
        key,
        target: entry.target,
        tokens: (row?.tokens ?? 0) + entry.tokens,
        costUsd: (row?.costUsd ?? 0) + entry.costUsd,
        unpriced: (row?.unpriced ?? true) && entry.unpriced,
        children,
        childTokens: (row?.childTokens ?? 0) + (entry.child === undefined ? 0 : entry.tokens),
        childCostUsd: (row?.childCostUsd ?? 0) + (entry.child === undefined ? 0 : entry.costUsd),
      });
    }
  }
  const all = [...rows.values()];
  const shareOf = all.some((row) => row.costUsd > 0) ? "cost" : "tokens";
  const measure = (row: { costUsd: number; tokens: number }) =>
    shareOf === "cost" ? row.costUsd : row.tokens;
  return {
    shareOf,
    rows: all
      .filter((row) => row.tokens > 0 || row.costUsd > 0)
      .toSorted((a, b) => measure(b) - measure(a) || b.tokens - a.tokens)
      .map(({ children, childTokens, childCostUsd, ...row }) =>
        children.size === 0
          ? row
          : {
              ...row,
              subagents: { count: children.size, tokens: childTokens, costUsd: childCostUsd },
            },
      ),
  };
}

/** Largest remainder, so rounded shares still add to 100. */
export function wholePercents(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  const exact = values.map((value) => (total === 0 ? 0 : (value / total) * 100));
  const whole = exact.map(Math.floor);
  const missing = total === 0 ? 0 : 100 - whole.reduce((sum, value) => sum + value, 0);
  exact
    .map((value, index) => [value - whole[index]!, index] as const)
    .toSorted((a, b) => b[0] - a[0])
    .slice(0, missing)
    .forEach(([, index]) => (whole[index]! += 1));
  return whole;
}
