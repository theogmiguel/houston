import type { EnvironmentId, ProjectId, ThreadId, UsageProviderKind } from "@houston-app/contracts";
import type { MergedUsage, ThreadTotals } from "@houston-app/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import { rankUsage, wholePercents } from "./usageRankingRows";

const thread = (
  threadId: string | null,
  costUsd: number,
  provider: UsageProviderKind = "claude",
): ThreadTotals => ({
  environmentId: (threadId === null ? null : "desk") as EnvironmentId | null,
  threadId: threadId as ThreadId | null,
  projectId: (threadId === null ? null : "project") as ProjectId | null,
  provider,
  model: "m",
  tokens: {
    uncachedInputTokens: 100,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  },
  costUsd,
  cacheSavingsUsd: 0,
});

const merged = (threads: ThreadTotals[]) => ({ threads, models: [] }) as unknown as MergedUsage;

describe("usage ranking", () => {
  it("folds sub-agent threads into their parent and keeps the remainder", () => {
    const { rows } = rankUsage(
      "threads",
      [{ merged: merged([thread("a", 2), thread("child", 6), thread(null, 1)]), providers: null }],
      (ref) => (ref.threadId === "child" ? { ...ref, threadId: "a" as ThreadId } : ref),
    );
    expect(rows.map((row) => [row.target.type, row.costUsd])).toEqual([
      ["thread", 8],
      ["unlinked", 1],
    ]);
    expect(rows[0]!.subagents).toEqual({ count: 1, tokens: 100, costUsd: 6 });
  });

  it("counts each provider only from the window queried for it", () => {
    const source = merged([thread("a", 2, "claude"), thread("b", 5, "codex")]);
    const { rows } = rankUsage("threads", [
      { merged: source, providers: new Set<UsageProviderKind>(["claude"]) },
      { merged: source, providers: new Set<UsageProviderKind>(["codex"]) },
    ]);
    expect(rows.map((row) => row.costUsd)).toEqual([5, 2]);
  });

  it("shares by tokens when nothing has a price", () => {
    const ranking = rankUsage("projects", [{ merged: merged([thread("a", 0)]), providers: null }]);
    expect(ranking.shareOf).toBe("tokens");
  });

  it("rounds shares so they add to 100", () => {
    expect(wholePercents([1, 1, 1])).toEqual([34, 33, 33]);
  });
});
