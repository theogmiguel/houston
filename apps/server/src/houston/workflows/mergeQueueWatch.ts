// A wait on a pull request in a project's merge queue: what it keeps for the engine, what it
// gives back, and how a pull request's address is read from what a workflow passes.
import * as Schema from "effect/Schema";

import type { HoustonPullRequestAddress, MergeQueuePosition } from "./houstonServices.ts";

export const MERGE_QUEUE_UNTIL = ["merged", "removed"] as const;
export type MergeQueueUntil = (typeof MERGE_QUEUE_UNTIL)[number];

/** What a wait on the merge queue keeps for the engine to look at. */
export const MergeQueueWatch = Schema.Struct({
  kind: Schema.Literal("mergeQueue"),
  until: Schema.Literals(MERGE_QUEUE_UNTIL),
  pullRequest: Schema.Struct({
    project: Schema.String,
    number: Schema.Number,
    repository: Schema.String,
    url: Schema.String,
  }),
});
export type MergeQueueWatch = typeof MergeQueueWatch.Type;

/** How the pull request left the line. */
export const MergeQueueOutcome = Schema.Struct({
  outcome: Schema.Literals(["merged", "removed"]),
  number: Schema.Number,
  repository: Schema.String,
  url: Schema.String,
});
export type MergeQueueOutcome = typeof MergeQueueOutcome.Type;

/** What the pull request was put in the queue as, for the workflow to read back. */
export const MergeQueueEntered = Schema.Struct({
  number: Schema.Number,
  repository: Schema.String,
  url: Schema.String,
});
export type MergeQueueEntered = typeof MergeQueueEntered.Type;

/**
 * Both `until` values end when the pull request is no longer in line, whichever way it left, so a
 * wait never outlives the entry it is for; `outcome` says which way it was.
 */
export const mergeQueueReached = (
  watch: Pick<MergeQueueWatch, "pullRequest">,
  position: MergeQueuePosition,
): MergeQueueOutcome | undefined =>
  position === "queued"
    ? undefined
    : {
        outcome: position,
        number: watch.pullRequest.number,
        repository: watch.pullRequest.repository,
        url: watch.pullRequest.url,
      };

const PULL_REQUEST_URL = /^https?:\/\/[^/\s]+\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)\/?(?:[?#]\S*)?$/i;

/** The address the merge queue is asked about, from a pull request as a workflow names it. */
export const mergeQueueAddress = (
  what: string,
  pullRequest:
    | { readonly project: string; readonly url: string }
    | {
        readonly projectId: string;
        readonly host: string;
        readonly repository: string;
        readonly number: number;
      },
): HoustonPullRequestAddress => {
  if (!("project" in pullRequest)) {
    return {
      project: pullRequest.projectId,
      number: pullRequest.number,
      repository: pullRequest.repository,
      url: `https://${pullRequest.host}/${pullRequest.repository}/pull/${pullRequest.number}`,
    };
  }
  const match = PULL_REQUEST_URL.exec(pullRequest.url.trim());
  if (match === null) {
    throw new Error(
      `${what} needs a pull request address, as in { project, url: "https://github.com/owner/name/pull/12" }; got url ${JSON.stringify(pullRequest.url)}.`,
    );
  }
  return {
    project: pullRequest.project,
    number: Number(match[2]),
    repository: match[1]!,
    url: pullRequest.url.trim(),
  };
};
