// `mergeQueue`: put a pull request in the project's merge queue from a workflow, and wait in the
// body until the queue has landed it or dropped it. The wait is ended by the queue's own events,
// so it costs no model tokens and nothing while the line does not move.
import * as Effect from "effect/Effect";
import type * as Duration from "effect/Duration";
import type * as Option from "effect/Option";

import { checkOptions } from "../../workflows/options.ts";
import type { PullRequestAddress } from "../../workflows/WorkflowForge.ts";
import { type InRun, step, waitAs } from "../../workflows/workflow.ts";
import { HoustonStep } from "./houstonStep.ts";
import {
  MERGE_QUEUE_UNTIL,
  MergeQueueEntered,
  MergeQueueOutcome,
  type MergeQueueUntil,
  type MergeQueueWatch,
  mergeQueueAddress,
} from "./mergeQueueWatch.ts";

export const mergeQueue = {
  /**
   * Put a pull request in its project's merge queue, which lands it by the project's own rules
   * (checks, review, a rebase on the base) and its queue settings. One already in line stays where
   * it is. Gives the pull request, or pauses the run with the queue's refusal (a pull request that
   * is closed, a full queue, a queue paused) written out.
   */
  // oxlint-disable-next-line houston/require-traced-definition -- an authoring call: it checks its arguments when called and returns a journaled step, which opens its own spans
  enqueue: (
    name: string,
    pullRequest: PullRequestAddress,
  ): Effect.Effect<MergeQueueEntered, never, InRun> => {
    const address = mergeQueueAddress(`mergeQueue.enqueue("${name}")`, pullRequest);
    return Effect.orDie(
      step(
        name,
        { returns: MergeQueueEntered },
        Effect.flatMap(HoustonStep, (houston) => houston.enqueueInMergeQueue(address)),
      ),
    );
  },
  /**
   * Wait in the body until the pull request is no longer in line. `merged` expects the queue to
   * land it and `removed` expects it to be dropped; both end however it left, and `outcome` in
   * what comes back says which: `merged` when the queue landed it, `removed` when anything else
   * took it out, it was never in line, or its project is gone. Gives nothing after `timeout`.
   */
  // oxlint-disable-next-line houston/require-traced-definition -- an authoring call: it checks its arguments when called and returns a journaled step, which opens its own spans
  wait: (
    name: string,
    pullRequest: PullRequestAddress,
    options: { readonly until: MergeQueueUntil; readonly timeout?: Duration.Input },
  ): Effect.Effect<Option.Option<MergeQueueOutcome>, never, InRun> => {
    checkOptions(`mergeQueue.wait("${name}")`, options, ["until", "timeout"]);
    if (!MERGE_QUEUE_UNTIL.includes(options.until)) {
      throw new Error(
        `mergeQueue.wait("${name}") cannot wait until ${String(options.until)}: until is one of ${MERGE_QUEUE_UNTIL.join(", ")}.`,
      );
    }
    return Effect.orDie(
      waitAs("wait", name, {
        returns: MergeQueueOutcome,
        timeout: options.timeout,
        watch: {
          kind: "mergeQueue",
          until: options.until,
          pullRequest: mergeQueueAddress(`mergeQueue.wait("${name}")`, pullRequest),
        } satisfies MergeQueueWatch as never,
      }),
    );
  },
};
