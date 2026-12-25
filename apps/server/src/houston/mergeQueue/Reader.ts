// Reads every queued pull request once a minute, and fresh when asked. An entry GitHub reports
// merged or closed leaves the queue; a read that changes nothing publishes nothing.
import { HOUSTON_MERGE_QUEUE_LIMITS } from "@houston-app/contracts/houston/mergeQueue";
import type { ProjectId } from "@houston-app/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { HoustonMergeQueueGitHub, type PullRead, type ReadOptions } from "./GitHubQueueClient.ts";
import { HoustonMergeQueueProject, type ProjectTarget } from "./Project.ts";
import { HoustonMergeQueueOutcomes } from "./Outcomes.ts";
import {
  failureHolds,
  handOffMode,
  sameAnswer,
  targetBase,
  verificationHolds,
  type Facts,
  type QueueRow,
} from "./rules.ts";
import { HoustonMergeQueueStore, nowIso } from "./Store.ts";
import { HoustonMergeVerifier } from "./Verifier.ts";
import * as WideEvents from "../observability/WideEvents.ts";

export class HoustonMergeQueueReader extends Context.Service<
  HoustonMergeQueueReader,
  {
    /** Reads one entry and applies the answer; the read, or its failure's text. */
    readonly readEntry: (
      target: ProjectTarget,
      row: QueueRow,
      options?: ReadOptions,
    ) => Effect.Effect<{ readonly read: PullRead | null; readonly error: string | null }>;
    readonly readProject: (projectId: ProjectId) => Effect.Effect<void>;
    readonly readAll: Effect.Effect<void>;
    /** How many read loops this reader started; one per server. */
    readonly loopsStarted: Effect.Effect<number>;
  }
>()("@houston-app/cli/houston/mergeQueue/Reader/HoustonMergeQueueReader") {}

export const failedFacts = (error: string, readAt: string, row: QueueRow): Facts => ({
  readAt,
  error,
  state: "open",
  isDraft: false,
  headSha: row.headSha,
  headRef: row.headRef,
  baseRef: row.baseRef,
  baseSha: row.facts?.baseSha ?? null,
  title: row.title,
  url: row.url,
  checks: [],
  reviewDecision: null,
  mergeState: null,
  mergeability: "unknown",
  unresolvedThreads: null,
  threadsTruncated: false,
  mergeMethods: { merge: false, squash: false, rebase: false },
  defaultBranch: null,
  handOff: null,
  // The pull request's node id does not change; a hold is taken back with it after a failed read.
  nodeId: row.facts?.nodeId ?? null,
  ...(row.facts?.retargetedFrom === undefined ? {} : { retargetedFrom: row.facts.retargetedFrom }),
});

/**
 * How long a sent merge is still looked for while GitHub reports the request open. A merge by hand
 * of the same commit within that time is recorded as the queue's.
 */
const SENT_MERGE_KEPT_MS = 10 * 60 * 1_000;

/** What the queue remembers about its own merge, carried over to a newer read. */
const carried = (previous: Facts | null, next: Facts, now: number): Facts => {
  const { sentMerge, mergeWait } = previous ?? {};
  return {
    ...next,
    // A failed read says nothing about the request, so it ages nothing out.
    ...(sentMerge != null &&
    (next.error !== null ||
      (sentMerge.sha === next.headSha && now - Date.parse(sentMerge.at) < SENT_MERGE_KEPT_MS))
      ? { sentMerge }
      : {}),
    ...(mergeWait != null && now < Date.parse(mergeWait.until) ? { mergeWait } : {}),
  };
};

export const makeReader = Effect.fn("HoustonMergeQueueReader.make")(function* (options: {
  readonly loops: boolean;
}) {
  const store = yield* HoustonMergeQueueStore;
  const github = yield* HoustonMergeQueueGitHub;
  const projects = yield* HoustonMergeQueueProject;
  const verifier = yield* HoustonMergeVerifier;
  const outcomes = yield* HoustonMergeQueueOutcomes;
  let loops = 0;

  /** As stored now: a landing may have written its merge while the host was being asked. */
  const storedFacts = (target: ProjectTarget, row: QueueRow) =>
    store
      .rows(target.projectId)
      .pipe(
        Effect.map((rows) => rows.find((value) => value.number === row.number)?.facts ?? row.facts),
      );

  const leave = Effect.fn("HoustonMergeQueueReader.leave")(function* (
    target: ProjectTarget,
    row: QueueRow,
    merged: boolean,
  ) {
    yield* store.removeEntry(target.projectId, row.number);
    yield* store.clearDependency(
      target.projectId,
      row.number,
      merged
        ? { number: row.number, headSha: row.headSha, headRef: row.headRef, baseRef: row.baseRef }
        : null,
    );
    yield* verifier.forget(target.workspaceRoot, target.remote, row.headRef);
  });

  /**
   * Parks a request whose base branch changed under the queue, until Retry; a push does not accept
   * the new one. The queue's own stack retarget and GitHub's after a deleted base park nothing,
   * and one GitHub holds is GitHub's to land. Returns the facts to store.
   */
  const parkRetargeted = Effect.fn("HoustonMergeQueueReader.parkRetargeted")(function* (
    target: ProjectTarget,
    number: number,
    facts: Facts,
  ) {
    // Read again: a dependency that left earlier in this pass has changed the row.
    const rows = yield* store.rows(target.projectId);
    const row = rows.find((candidate) => candidate.number === number);
    if (row === undefined || row.github !== null) return facts;
    const { baseRef } = facts;
    const held = row.failure === null ? undefined : row.facts?.retargetedFrom;
    const from = held ?? row.baseRef;
    if (from === null || baseRef === null || baseRef === from) return facts;
    const parked: Facts = { ...facts, retargetedFrom: from };
    if (held === undefined) {
      if (baseRef === targetBase(row)) return facts;
      const dependency = rows.find((candidate) => candidate.number === row.dependsOn);
      if (dependency?.headRef === from && dependency.baseRef === baseRef) return facts;
      // A remote that cannot be listed parks: Retry is cheaper than a merge into the wrong branch.
      const kept = yield* verifier
        .hasBranch(target.workspaceRoot, target.remote, from)
        .pipe(Effect.orElseSucceed(() => true));
      if (!kept) return facts;
    } else if (failureHolds(row) !== null && row.baseRef === baseRef) {
      return parked;
    }
    const message = `PR #${number} was retargeted from ${from} to ${baseRef} after it was queued; nothing merged. Retry to merge it into ${baseRef}`;
    const at = yield* nowIso;
    yield* store.setFailure(target.projectId, number, {
      kind: "refused",
      message,
      headSha: facts.headSha,
      baseSha: null,
      files: [],
      outputTail: null,
      notifiedThreadId: null,
      at,
    });
    yield* store.appendLog(target.projectId, {
      kind: "park",
      number,
      repository: row.repository,
      url: row.url,
      title: row.title,
      refName: row.headRef,
      oldSha: null,
      newSha: null,
      headSha: facts.headSha,
      forkSha: null,
      method: null,
      detail: message,
      unattended: true,
    });
    return parked;
  });

  const readEntry: HoustonMergeQueueReader["Service"]["readEntry"] = Effect.fn(
    "HoustonMergeQueueReader.readEntry",
  )(function* (target, row, options) {
    const read = yield* Effect.result(github.read(target, row.number, options));
    if (read._tag === "Failure") {
      const facts = carried(
        yield* storedFacts(target, row),
        failedFacts(read.failure, yield* nowIso, row),
        yield* Clock.currentTimeMillis,
      );
      yield* store.setFacts(target.projectId, row.number, facts, !sameAnswer(row.facts, facts));
      return { read: null, error: read.failure };
    }
    const previous = yield* storedFacts(target, row);
    const facts = carried(previous, read.success.facts, yield* Clock.currentTimeMillis);
    const base = targetBase({ baseRef: facts.baseRef, stacked: row.stacked });
    if (facts.handOff !== undefined && facts.handOff !== null && base !== null) {
      yield* store.recordHandOff(target.projectId, base, handOffMode(facts, base, {}));
    }
    const hold = row.github;
    if (facts.state === "merged" && hold !== null && facts.headSha === hold.headSha) {
      // GitHub landed what Houston handed it: the landing finishes as for Houston's own merge.
      // A merge of another head is not the queue's and leaves as any outside merge does.
      const verification = verificationHolds(row);
      yield* outcomes.finishMerge(target, row, {
        commit: facts.headSha,
        method: hold.method ?? null,
        baseBefore: verification?.baseSha ?? null,
        unattended: hold.unattended === true,
      });
      return { read: read.success, error: null };
    }
    const sent = previous?.sentMerge ?? null;
    if (facts.state === "merged" && sent !== null && facts.headSha === sent.sha) {
      // The merge whose answer was lost did land: it is the queue's, with history and Revert.
      yield* outcomes.finishMerge(target, row, {
        commit: sent.sha,
        method: sent.method,
        baseBefore: sent.baseBefore,
        unattended: sent.unattended,
      });
      return { read: read.success, error: null };
    }
    if (facts.state !== "open") {
      yield* leave(target, row, facts.state === "merged");
      return { read: read.success, error: null };
    }
    const stored = yield* parkRetargeted(target, row.number, facts);
    yield* store.setFacts(target.projectId, row.number, stored, !sameAnswer(row.facts, stored));
    return { read: read.success, error: null };
  });

  const readProject = (projectId: ProjectId) =>
    Effect.gen(function* () {
      const target = yield* projects.target("houston.mergeQueue.read", projectId);
      for (const row of yield* store.rows(projectId)) yield* readEntry(target, row);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(`Reading the merge queue of ${projectId} failed.`, cause),
      ),
    );

  const readAll = Effect.gen(function* () {
    const projectIds = yield* WideEvents.findWork(store.projectsWithEntries);
    if (projectIds.length === 0) return;
    yield* Effect.forEach(projectIds, readProject, { discard: true }).pipe(
      WideEvents.jobTick("mergeQueue.read"),
    );
  });

  if (options.loops) {
    loops += 1;
    yield* Effect.forever(
      readAll.pipe(
        Effect.andThen(
          Effect.sleep(Duration.seconds(HOUSTON_MERGE_QUEUE_LIMITS.readIntervalSeconds)),
        ),
      ),
    ).pipe(Effect.forkScoped);
  }

  return HoustonMergeQueueReader.of({
    readEntry,
    readProject,
    readAll,
    loopsStarted: Effect.sync(() => loops),
  });
});

export const layer = (options: { readonly loops: boolean }) =>
  Layer.effect(HoustonMergeQueueReader, makeReader(options));
