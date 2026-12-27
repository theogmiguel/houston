// The houston.mergeQueue.* operations: enqueue checks by rules.ts before GitHub is read, the
// snapshot and its subscriptions, settings, pause, and the user's Merge through the landing.
import { ThreadId, type ProjectId } from "@houston-app/contracts";
import {
  HOUSTON_MERGE_QUEUE_LIMITS,
  HoustonMergeQueueError,
  type HoustonMergeQueueEmptyResult,
  type HoustonMergeQueueEnqueueInput,
  type HoustonMergeQueueEntry,
  type HoustonMergeQueueEntryInput,
  type HoustonMergeQueueHandToThreadInput,
  type HoustonMergeQueueLogEntry,
  type HoustonMergeQueueHandToThreadResult,
  type HoustonMergeQueueMergeHeadInput,
  type HoustonMergeQueueMergeHeadResult,
  type HoustonMergeQueueMessageResult,
  type HoustonMergeQueuePauseInput,
  type HoustonMergeQueueProjectInput,
  type HoustonMergeQueueSettings,
  type HoustonMergeQueueSettingsSetInput,
  type HoustonMergeQueueSnapshot,
  type HoustonMergeQueueSummary,
  type HoustonMergeQueueSummaryInput,
} from "@houston-app/contracts/houston/mergeQueue";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { randomUuidV4 } from "@houston-app/provider-core/server/randomUuid";

import { HoustonMergeQueueGitHub } from "./GitHubQueueClient.ts";
import { HoustonMergeLanding } from "./Landing.ts";
import { HoustonMergeQueueProject, type ProjectInfo, type ProjectTarget } from "./Project.ts";
import {
  checkEnqueue,
  checkSettings,
  failureHolds,
  failureNote,
  handOffMode,
  refuse,
  shortSha,
  type CheckedSettings,
  type QueueRow,
} from "./rules.ts";
import { HoustonMergeQueueStore } from "./Store.ts";
import { ThreadRepositoryResolver } from "../../project/threadRepositories.ts";
import * as HoustonTaskFolders from "../worktrees/TaskFolders.ts";
import { HoustonMergeQueueThreads } from "./Threads.ts";
import { HoustonMergeVerifier } from "./Verifier.ts";

const PULL_URL = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)\/?(?:[?#].*)?$/i;
const HEAD_SHA = /^[0-9a-f]{40}$/i;
// One id per pull request dequeued while failed; the oldest goes first past this many.
const FAILED_HEADS_KEPT = 1_000;
const failedKey = (projectId: string, number: number) => `${projectId}\u0000${number}`;

export class HoustonMergeQueueService extends Context.Service<
  HoustonMergeQueueService,
  {
    readonly get: (
      input: HoustonMergeQueueProjectInput,
    ) => Effect.Effect<HoustonMergeQueueSnapshot, HoustonMergeQueueError>;
    readonly subscribe: (
      input: HoustonMergeQueueProjectInput,
    ) => Stream.Stream<HoustonMergeQueueSnapshot, HoustonMergeQueueError>;
    readonly subscribeSummary: (
      input: HoustonMergeQueueSummaryInput,
    ) => Stream.Stream<HoustonMergeQueueSummary, HoustonMergeQueueError>;
    /**
     * `ownerThreadId` is the enqueuing thread, for an agent's enqueue. `automated` marks an enqueue
     * made by a program on its own, as a workflow's is: it has an agent's limits (no putting a
     * head that failed back in line) without a thread to own the entry.
     */
    readonly enqueue: (
      input: HoustonMergeQueueEnqueueInput,
      ownerThreadId?: string,
      options?: { readonly automated?: boolean },
    ) => Effect.Effect<HoustonMergeQueueEntry, HoustonMergeQueueError>;
    /** Every log row of one pull request, oldest first: what the queue did with it, however long ago. */
    readonly logOf: (
      input: HoustonMergeQueueEntryInput,
    ) => Effect.Effect<ReadonlyArray<HoustonMergeQueueLogEntry>, HoustonMergeQueueError>;
    readonly dequeue: (
      input: HoustonMergeQueueEntryInput,
    ) => Effect.Effect<HoustonMergeQueueEmptyResult, HoustonMergeQueueError>;
    readonly mergeHead: (
      input: HoustonMergeQueueMergeHeadInput,
    ) => Effect.Effect<HoustonMergeQueueMergeHeadResult, HoustonMergeQueueError>;
    readonly setSettings: (
      input: HoustonMergeQueueSettingsSetInput,
    ) => Effect.Effect<HoustonMergeQueueSettings, HoustonMergeQueueError>;
    readonly pause: (
      input: HoustonMergeQueuePauseInput,
    ) => Effect.Effect<HoustonMergeQueueMessageResult, HoustonMergeQueueError>;
    readonly retry: (
      input: HoustonMergeQueueEntryInput,
    ) => Effect.Effect<HoustonMergeQueueMessageResult, HoustonMergeQueueError>;
    readonly handToThread: (
      input: HoustonMergeQueueHandToThreadInput,
    ) => Effect.Effect<HoustonMergeQueueHandToThreadResult, HoustonMergeQueueError>;
    readonly revert: (
      input: HoustonMergeQueueEntryInput,
    ) => Effect.Effect<HoustonMergeQueueMessageResult, HoustonMergeQueueError>;
    readonly acknowledge: (
      input: HoustonMergeQueueProjectInput,
    ) => Effect.Effect<HoustonMergeQueueEmptyResult, HoustonMergeQueueError>;
  }
>()("@houston-app/cli/houston/mergeQueue/Service/HoustonMergeQueueService") {}

const make = Effect.gen(function* () {
  const store = yield* HoustonMergeQueueStore;
  const projects = yield* HoustonMergeQueueProject;
  const github = yield* HoustonMergeQueueGitHub;
  const landing = yield* HoustonMergeLanding;
  const verifier = yield* HoustonMergeVerifier;
  const threads = yield* HoustonMergeQueueThreads;
  const repositoryResolver = yield* ThreadRepositoryResolver;
  const taskFolders = yield* HoustonTaskFolders.HoustonTaskFolders;

  // The head each pull request failed at when it was dequeued, so an agent cannot retry it by
  // dequeue and enqueue (AD-107). Kept in memory, so a server restart forgets it.
  const failedHeads = new Map<string, string>();
  const rememberFailed = (key: string, headSha: string) => {
    failedHeads.delete(key);
    failedHeads.set(key, headSha);
    if (failedHeads.size > FAILED_HEADS_KEPT) {
      failedHeads.delete(failedHeads.keys().next().value!);
    }
  };

  const snapshotOf = Effect.fn("HoustonMergeQueueService.snapshotOf")(function* (
    project: ProjectInfo,
  ) {
    const view = yield* projects.view(project);
    const now = yield* DateTime.now;
    const since = DateTime.formatIso(
      DateTime.subtract(now, { hours: HOUSTON_MERGE_QUEUE_LIMITS.snapshotLogHours }),
    );
    return {
      projectId: project.projectId,
      entries: view.entries,
      log: yield* store.log(project.projectId, since, HOUSTON_MERGE_QUEUE_LIMITS.snapshotLogRows),
      settings: yield* store.settings(project.projectId),
      globalPaused: yield* store.globalPaused,
      away: yield* store.away(project.projectId),
      handOff: yield* store.handOff(project.projectId),
      message: view.context.paused ?? (view.context.commandSet ? view.context.refusal : null),
    } satisfies HoustonMergeQueueSnapshot;
  });

  const get: HoustonMergeQueueService["Service"]["get"] = (input) =>
    projects.target("houston.mergeQueue.get", input.projectId).pipe(Effect.flatMap(snapshotOf));

  const subscribe: HoustonMergeQueueService["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const target = yield* projects.target("houston.mergeQueue.subscribe", input.projectId);
        // Subscribing before the first read keeps every change committed during it.
        const subscription = yield* PubSub.subscribe(store.events);
        const first = yield* snapshotOf(target);
        return Stream.concat(
          Stream.succeed(first),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(
              (event) => event.projectId === null || event.projectId === input.projectId,
            ),
            Stream.mapEffect(() => snapshotOf(target)),
          ),
        );
      }),
    );

  const summary = Effect.gen(function* () {
    const parked: Array<HoustonMergeQueueSummary["parked"][number]> = [];
    for (const projectId of yield* store.projectsWithEntries) {
      const rows = yield* store.rows(projectId);
      parked.push({
        projectId,
        parked: rows.filter((row) => failureHolds(row)?.notifiedThreadId === null).length,
      });
    }
    return { parked, globalPaused: yield* store.globalPaused } satisfies HoustonMergeQueueSummary;
  });

  const subscribeSummary: HoustonMergeQueueService["Service"]["subscribeSummary"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(store.events);
        const first = yield* summary;
        return Stream.concat(
          Stream.succeed(first),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => summary)),
        ).pipe(Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)));
      }),
    );

  const enqueue: HoustonMergeQueueService["Service"]["enqueue"] = Effect.fn(
    "HoustonMergeQueueService.enqueue",
  )(function* (input, ownerThreadId, options) {
    const operation = "houston.mergeQueue.enqueue";
    const target = yield* projects.target(operation, input.projectId);
    if (ownerThreadId !== undefined) {
      const owner = (yield* threads.list(target.projectId)).find(
        (thread) => thread.id === ownerThreadId,
      );
      const folder =
        owner?.worktreePath == null
          ? null
          : yield* taskFolders.find(owner.worktreePath).pipe(Effect.orElseSucceed(() => null));
      if (folder !== null && folder.repositories.length > 1) {
        return yield* refuse(
          "unsupported",
          operation,
          `thread ${ownerThreadId} works in ${folder.repositories.length} repositories in a task folder; the merge queue stays single-repository`,
        );
      }
    }
    let number: number;
    if (typeof input.pullRequest === "number") {
      number = input.pullRequest;
    } else {
      const match = PULL_URL.exec(input.pullRequest.trim());
      if (match === null) {
        return yield* refuse(
          "invalid",
          operation,
          `${input.pullRequest} is not a pull request number or URL`,
        );
      }
      if (match[1]!.toLowerCase() !== target.repository.toLowerCase()) {
        return yield* refuse(
          "invalid",
          operation,
          `${input.pullRequest} is in ${match[1]}, not ${target.repository}; the merge queue of ${target.title} lands only pull requests of ${target.repository}`,
        );
      }
      number = Number(match[2]);
    }
    const dependsOn = input.dependsOn ?? null;
    const rows = yield* store.rows(target.projectId);
    const refused = checkEnqueue(rows, target.title, number, dependsOn);
    if (refused !== undefined) return yield* refused;

    const read = yield* github
      .read(target, number)
      .pipe(
        Effect.mapError((error) =>
          refuse("remote", operation, `could not read PR #${number} from GitHub: ${error}`),
        ),
      );
    const { facts } = read;
    if (facts.state !== "open") {
      return yield* refuse(
        "invalid",
        operation,
        `PR #${number} is ${facts.state}; only an open pull request joins the merge queue`,
      );
    }
    if (read.repository.toLowerCase() !== target.repository.toLowerCase()) {
      return yield* refuse(
        "invalid",
        operation,
        `GitHub answers PR #${number} from ${read.repository}, not ${target.repository}; the merge queue lands only pull requests of ${target.repository}`,
      );
    }
    if (
      read.headRepository !== null &&
      read.headRepository.toLowerCase() !== target.repository.toLowerCase()
    ) {
      return yield* refuse(
        "invalid",
        operation,
        `PR #${number}'s branch is in the fork ${read.headRepository}; the merge queue lands only branches in ${target.repository}`,
      );
    }
    if (facts.headRef.trim().length === 0 || facts.headSha.length === 0) {
      return yield* refuse("invalid", operation, `PR #${number} has no head branch`);
    }
    const queued = rows.find((row) => row.number === number);
    const failedAt =
      queued === undefined
        ? failedHeads.get(failedKey(target.projectId, number))
        : failureHolds(queued)?.headSha;
    if (
      (ownerThreadId !== undefined || options?.automated === true) &&
      failedAt === facts.headSha
    ) {
      return yield* refuse(
        "refused",
        operation,
        `PR #${number} failed in the merge queue at ${shortSha(facts.headSha)}; an agent or a workflow cannot put the same head back in line. Push a new head, or ask the user to Retry it`,
      );
    }
    if (facts.handOff !== undefined && facts.handOff !== null && facts.baseRef !== null) {
      // Unpublished: the entry's write below is the enqueue's one change for subscribers.
      yield* store.recordHandOff(
        target.projectId,
        facts.baseRef,
        handOffMode(facts, facts.baseRef, {}),
        false,
      );
    }
    yield* store.upsertEntry({
      projectId: target.projectId,
      number,
      repository: target.repository,
      url: facts.url,
      title: facts.title,
      headRef: facts.headRef,
      headSha: facts.headSha,
      baseRef: facts.baseRef,
      dependsOn,
      ownerThreadId: ownerThreadId ?? null,
      // Queueing again does not forget a merge of this commit that got no answer.
      facts:
        queued?.facts?.sentMerge?.sha === facts.headSha
          ? { ...facts, sentMerge: queued.facts.sentMerge }
          : facts,
    });
    failedHeads.delete(failedKey(target.projectId, number));
    yield* store.wake;
    const view = yield* projects.view(target);
    return view.entries.find((entry) => entry.number === number)!;
  });

  const logOf: HoustonMergeQueueService["Service"]["logOf"] = Effect.fn(
    "HoustonMergeQueueService.logOf",
  )(function* (input) {
    yield* projects.resolve("houston.mergeQueue.logOf", input.projectId);
    return yield* store.logOf(input.projectId, input.number);
  });

  const dequeue: HoustonMergeQueueService["Service"]["dequeue"] = Effect.fn(
    "HoustonMergeQueueService.dequeue",
  )(function* (input) {
    const operation = "houston.mergeQueue.dequeue";
    const project = yield* projects.resolve(operation, input.projectId);
    const row = (yield* store.rows(input.projectId)).find((value) => value.number === input.number);
    if (row === undefined) {
      return yield* refuse(
        "not_found",
        operation,
        `PR #${input.number} is not in the merge queue of ${project.title}`,
      );
    }
    const target = yield* Effect.result(projects.target(operation, input.projectId));
    if (target._tag === "Success") {
      // What GitHub holds is taken back first; a refusal keeps the entry.
      yield* takeBack(target.success, row).pipe(
        Effect.mapError((error) => refuse("remote", operation, error)),
      );
    }
    yield* store.removeEntry(input.projectId, input.number);
    const failed = failureHolds(row);
    if (failed !== null) rememberFailed(failedKey(input.projectId, input.number), failed.headSha);
    if (target._tag === "Success") {
      yield* verifier.forget(project.workspaceRoot, target.success.remote, row.headRef);
    }
    yield* store.wake;
    return {};
  });

  /** Takes back what GitHub holds for `row` and forgets the hold. */
  const takeBack = Effect.fn("HoustonMergeQueueService.takeBack")(function* (
    target: ProjectTarget,
    row: QueueRow,
  ) {
    const hold = row.github;
    if (hold === null || hold.mode === "houston") return;
    const nodeId = row.facts?.nodeId ?? null;
    if (nodeId === null) {
      return yield* Effect.fail(
        `GitHub gave no node id for PR #${row.number}, so Houston cannot take it back and GitHub still holds it`,
      );
    }
    yield* github.takeBack({ target, number: row.number, nodeId, mode: hold.mode });
    yield* store.setGitHub(target.projectId, row.number, null);
  });

  /** Takes back every hold of the paused projects; the holds GitHub refused to give back. */
  const takeBackAll = Effect.fn("HoustonMergeQueueService.takeBackAll")(function* (
    projectIds: ReadonlyArray<ProjectId>,
  ) {
    const refused: Array<string> = [];
    for (const projectId of projectIds) {
      yield* Effect.gen(function* () {
        const target = yield* projects.target("houston.mergeQueue.pause", projectId);
        for (const row of yield* store.rows(projectId)) {
          yield* takeBack(target, row).pipe(
            Effect.catch((error: string) =>
              Effect.logWarning(
                `Merge queue: taking PR #${row.number} back on pause failed: ${error}`,
              ).pipe(
                Effect.tap(() => Effect.sync(() => refused.push(`PR #${row.number}: ${error}`))),
              ),
            ),
          );
        }
      }).pipe(Effect.ignore);
    }
    return refused;
  });

  /** The pause's answer, naming what GitHub still holds and may merge during it. */
  const pausedAnswer = (message: string, refused: ReadonlyArray<string>) =>
    refused.length === 0
      ? message
      : `${message}, but GitHub still holds ${refused.join("; ")}. GitHub can merge it during the pause; dequeue it, or turn it off on GitHub`;

  const entryRow = Effect.fn("HoustonMergeQueueService.entryRow")(function* (
    operation: string,
    input: HoustonMergeQueueEntryInput,
  ) {
    const project = yield* projects.resolve(operation, input.projectId);
    const row = (yield* store.rows(input.projectId)).find((value) => value.number === input.number);
    if (row === undefined) {
      return yield* refuse(
        "not_found",
        operation,
        `PR #${input.number} is not in the merge queue of ${project.title}`,
      );
    }
    return { project, row };
  });

  const retry: HoustonMergeQueueService["Service"]["retry"] = Effect.fn(
    "HoustonMergeQueueService.retry",
  )(function* (input) {
    const operation = "houston.mergeQueue.retry";
    const { row } = yield* entryRow(operation, input);
    if (failureHolds(row) === null) {
      return yield* refuse(
        "invalid",
        operation,
        `PR #${row.number} is in line, not parked; there is nothing to retry`,
      );
    }
    yield* store.setFailure(input.projectId, row.number, null);
    // Retry accepts the base the request has now.
    if (row.facts?.retargetedFrom !== undefined) {
      const { retargetedFrom: _, ...facts } = row.facts;
      yield* store.setFacts(input.projectId, row.number, facts, false);
    }
    yield* store.wake;
    return { message: `PR #${row.number} is back in line at ${row.headSha}` };
  });

  const handToThread: HoustonMergeQueueService["Service"]["handToThread"] = Effect.fn(
    "HoustonMergeQueueService.handToThread",
  )(function* (input) {
    const operation = "houston.mergeQueue.handToThread";
    const { project, row } = yield* entryRow(operation, input);
    const failure = failureHolds(row);
    if (failure === null) {
      return yield* refuse(
        "invalid",
        operation,
        `PR #${row.number} is in line, not parked or fixing; only a failed entry is handed to a new thread`,
      );
    }
    const threadId = `merge-queue-${yield* randomUuidV4}`;
    const repositories = yield* repositoryResolver.list({
      projectId: project.projectId,
      workspaceRoot: project.workspaceRoot,
    });
    if (repositories.length > 1) {
      return yield* refuse(
        "unsupported",
        operation,
        `thread ${threadId} cannot start: project ${project.projectId} covers ${repositories.length} repositories and the merge queue stays single-repository`,
      );
    }
    const worktreePath = yield* projects.managedWorktreeOf(project, row.headRef);
    // The thread runs the pull request's own code, so its mode is the user's, not the queue's.
    const runtimeMode =
      input.runtimeMode ??
      (yield* projects
        .defaultRuntimeMode(project.projectId)
        .pipe(Effect.mapError((error) => refuse("remote", operation, error))));
    // The only thread the queue launches, and only on the user's word.
    const launched = threads.launch({
      projectId: project.projectId,
      threadId,
      title: `Fix PR #${row.number}${row.title === null ? "" : `: ${row.title}`}`,
      modelSelection: input.modelSelection,
      runtimeMode,
      branch: row.headRef,
      worktreePath,
      messageId: `message:merge-queue:${project.projectId}:${row.number}:${row.headSha}:hand`,
      text: failureNote({
        number: row.number,
        url: row.url,
        title: row.title,
        headRef: row.headRef,
        failure,
      }),
    });
    yield* launched.pipe(
      Effect.mapError((error) =>
        refuse("remote", operation, `launching a thread for PR #${row.number} failed: ${error}`),
      ),
    );
    yield* store.setOwner(project.projectId, row.number, threadId);
    yield* store.setFailure(project.projectId, row.number, {
      ...failure,
      notifiedThreadId: threadId,
    });
    return { threadId: ThreadId.make(threadId) };
  });

  const revert: HoustonMergeQueueService["Service"]["revert"] = Effect.fn(
    "HoustonMergeQueueService.revert",
  )(function* (input) {
    const operation = "houston.mergeQueue.revert";
    const target = yield* projects.target(operation, input.projectId);
    const merged = (yield* store.logOf(input.projectId, input.number)).some(
      (row) => row.kind === "merge",
    );
    if (!merged) {
      return yield* refuse(
        "not_found",
        operation,
        `PR #${input.number} has no queue merge in the merge queue log of ${target.title}`,
      );
    }
    yield* github
      .revert(target, input.number)
      .pipe(Effect.mapError((error) => refuse("remote", operation, error)));
    return {
      message: `GitHub opened a revert pull request for PR #${input.number}; nothing was pushed to the base`,
    };
  });

  const acknowledge: HoustonMergeQueueService["Service"]["acknowledge"] = Effect.fn(
    "HoustonMergeQueueService.acknowledge",
  )(function* (input) {
    const project = yield* projects.resolve("houston.mergeQueue.acknowledge", input.projectId);
    yield* store.acknowledge(project.projectId);
    return {};
  });

  const mergeHead: HoustonMergeQueueService["Service"]["mergeHead"] = (input) =>
    HEAD_SHA.test(input.expectedHeadSha)
      ? landing.land({
          projectId: input.projectId,
          number: input.number,
          expectedHeadSha: input.expectedHeadSha.toLowerCase(),
          unattended: false,
        })
      : Effect.fail(
          refuse(
            "invalid",
            "houston.mergeQueue.mergeHead",
            `expectedHeadSha ${input.expectedHeadSha} is not a full 40-digit hex commit`,
          ),
        );

  const setSettings: HoustonMergeQueueService["Service"]["setSettings"] = Effect.fn(
    "HoustonMergeQueueService.setSettings",
  )(function* (input) {
    const project = yield* projects.resolve("houston.mergeQueue.settings.set", input.projectId);
    yield* store.saveSettings(
      project.projectId,
      (current) => checkSettings(input, current.revision),
      (value: CheckedSettings | HoustonMergeQueueError): value is HoustonMergeQueueError =>
        Schema.is(HoustonMergeQueueError)(value),
    );
    yield* store.wake;
    return yield* store.settings(project.projectId);
  });

  const pause: HoustonMergeQueueService["Service"]["pause"] = Effect.fn(
    "HoustonMergeQueueService.pause",
  )(function* (input) {
    const word = input.paused ? "paused" : "resumed";
    if (input.projectId === undefined) {
      yield* store.setGlobalPaused(input.paused);
      const refused = input.paused ? yield* takeBackAll(yield* store.projectsWithEntries) : [];
      if (!input.paused) yield* store.wake;
      return { message: pausedAnswer(`every merge queue is ${word}`, refused) };
    }
    const project = yield* projects.resolve(
      "houston.mergeQueue.pause",
      input.projectId as ProjectId,
    );
    yield* store.setPaused(project.projectId, input.paused);
    const refused = input.paused ? yield* takeBackAll([project.projectId]) : [];
    if (!input.paused) yield* store.wake;
    return { message: pausedAnswer(`the merge queue of ${project.title} is ${word}`, refused) };
  });

  return HoustonMergeQueueService.of({
    get,
    subscribe,
    subscribeSummary,
    enqueue,
    logOf,
    dequeue,
    mergeHead,
    setSettings,
    pause,
    retry,
    handToThread,
    revert,
    acknowledge,
  });
});

export const layer = Layer.effect(HoustonMergeQueueService, make);
