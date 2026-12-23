import type { PullRequestDetailView } from "@houston-app/contracts";

import {
  buildPullRequestTimeline,
  filterPullRequestConversationItems,
  isPullRequestCommentFinished,
  pullRequestConversationItemComments,
  pullRequestConversationItems,
  pullRequestReviewOutcome,
  type PullRequestTimelineEvent,
} from "./pullRequestDetail.logic";

// Hosts post a review's line comments as it is written, so they are stamped shortly before the
// verdict; half an hour covers a long review without claiming an earlier, separate remark.
const REVIEW_LEAD_MS = 30 * 60_000;
// A host stamps the review and its comments separately, at most moments apart.
const REVIEW_TRAIL_MS = 60_000;

export interface PullRequestConversationFilter {
  readonly bots: boolean;
  readonly resolved: boolean;
}

export interface PullRequestActivityRow {
  readonly event: PullRequestTimelineEvent;
  /** The line conversations opened as part of this review. */
  readonly threads: ReadonlyArray<PullRequestTimelineEvent>;
  /** Settled: shown as one line until opened. */
  readonly folded: boolean;
}

function commentCountOf(event: PullRequestTimelineEvent): number {
  return event.thread ? 1 + event.thread.replies.length : 1;
}

/** Commits, comments, reviews and lifecycle events as the page lists them, each said once. */
export function pullRequestActivity(
  detail: PullRequestDetailView,
  filter: PullRequestConversationFilter,
  order: "oldest" | "newest",
): { readonly rows: ReadonlyArray<PullRequestActivityRow>; readonly hiddenComments: number } {
  const items = pullRequestConversationItems(detail.comments, detail.reviewThreads);
  const kept = new Set(
    filterPullRequestConversationItems(items, filter).flatMap((item) =>
      pullRequestConversationItemComments(item).map((comment) => comment.id),
    ),
  );
  let hiddenComments = 0;
  // The header already says who opened it and when.
  const events = buildPullRequestTimeline(detail)
    .filter((event) => event.kind !== "opened")
    .filter((event) => {
      if (event.comment === undefined || kept.has(event.comment.id)) return true;
      hiddenComments += commentCountOf(event);
      return false;
    })
    .toReversed();

  const reviews = events.filter(
    (event) => event.thread === undefined && pullRequestReviewOutcome(event.reviewState) !== null,
  );
  const threadsByReview = new Map<string, PullRequestTimelineEvent[]>();
  const nested = new Set<string>();
  for (const event of events) {
    if (event.thread === undefined || event.thread.isResolved) continue;
    const at = Date.parse(event.at);
    const review = reviews.find((candidate) => {
      const lead = Date.parse(candidate.at) - at;
      return (
        candidate.actor?.login === event.actor?.login &&
        lead <= REVIEW_LEAD_MS &&
        lead >= -REVIEW_TRAIL_MS
      );
    });
    if (review === undefined) continue;
    nested.add(event.id);
    threadsByReview.set(review.id, [...(threadsByReview.get(review.id) ?? []), event]);
  }

  const rows = events
    .filter((event) => !nested.has(event.id))
    // A review with neither words, a verdict nor a line comment has nothing to show.
    .filter(
      (event) =>
        event.kind !== "review" ||
        event.body !== null ||
        event.thread !== undefined ||
        pullRequestReviewOutcome(event.reviewState) !== null,
    )
    .map((event) => ({
      event,
      threads: threadsByReview.get(event.id) ?? [],
      folded:
        event.comment !== undefined &&
        isPullRequestCommentFinished(
          event.comment,
          detail.reviewThreads.find((thread) =>
            thread.comments.some((comment) => comment.id === event.comment?.id),
          ),
        ),
    }));
  return { rows: order === "newest" ? rows.toReversed() : rows, hiddenComments };
}
