import type { PullRequestComment, PullRequestDetailView } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestActivity } from "./pullRequestConversation.logic";

const author = { login: "alice", name: null, avatarUrl: null };

function comment(
  id: string,
  at: string,
  over: Partial<PullRequestComment> = {},
): PullRequestComment {
  return {
    id,
    kind: "issue-comment",
    author,
    body: id,
    createdAt: at,
    url: null,
    path: null,
    reviewState: null,
    ...over,
  };
}

function detail(
  comments: ReadonlyArray<PullRequestComment>,
  resolved: ReadonlyArray<string> = [],
): PullRequestDetailView {
  return {
    author,
    createdAt: "2026-09-01T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    state: "open",
    commits: [],
    comments,
    reviewThreads: comments
      .filter((item) => item.kind === "review-comment")
      .map((item) => ({
        id: `thread-${item.id}`,
        path: "src/a.ts",
        line: 1,
        side: "right",
        isResolved: resolved.includes(item.id),
        isOutdated: false,
        comments: [item],
      })),
  } as unknown as PullRequestDetailView;
}

const all = { bots: true, resolved: true };
const ids = (result: ReturnType<typeof pullRequestActivity>) =>
  result.rows.map((row) => [row.event.comment?.id, ...row.threads.map((t) => t.comment?.id)]);

describe("the activity list", () => {
  const line = (id: string, at: string) =>
    comment(id, at, { kind: "review-comment", path: "src/a.ts" });
  const verdict = comment("review", "2026-09-02T12:00:00Z", {
    kind: "review",
    reviewState: "CHANGES_REQUESTED",
  });

  it("lists a review's line conversations under it, once", () => {
    const result = pullRequestActivity(
      detail([
        line("early", "2026-09-02T09:00:00Z"),
        line("finding", "2026-09-02T11:50:00Z"),
        verdict,
        comment("later", "2026-09-03T00:00:00Z"),
      ]),
      all,
      "oldest",
    );
    expect(ids(result)).toEqual([["early"], ["review", "finding"], ["later"]]);
  });

  it("folds a resolved conversation to its own line", () => {
    const result = pullRequestActivity(
      detail([line("finding", "2026-09-02T11:50:00Z"), verdict], ["finding"]),
      all,
      "oldest",
    );
    expect(ids(result)).toEqual([["finding"], ["review"]]);
    expect(result.rows.map((row) => row.folded)).toEqual([true, false]);
  });

  it("reverses for newest first and counts what the filter hides", () => {
    const value = detail([
      comment("human", "2026-09-02T00:00:00Z"),
      comment("robot", "2026-09-03T00:00:00Z", { author: { ...author, isBot: true } }),
      line("finding", "2026-09-04T00:00:00Z"),
    ]);
    expect(ids(pullRequestActivity(value, all, "newest"))).toEqual([
      ["finding"],
      ["robot"],
      ["human"],
    ]);
    const filtered = pullRequestActivity(value, { bots: false, resolved: true }, "oldest");
    expect(ids(filtered)).toEqual([["human"], ["finding"]]);
    expect(filtered.hiddenComments).toBe(1);
  });
});
