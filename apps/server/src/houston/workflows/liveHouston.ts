// @effect-diagnostics nodeBuiltinImport:off - a worktree is found by walking up a path, folder by folder.
// Houston's own services behind `WorkflowHouston`: thread state from the orchestration projection
// and its event stream, messages and interrupts through thread management, the registered
// projects' folders.
import {
  CommandId,
  MessageId,
  type OrchestrationV2ThreadShell,
  type RunId,
  ThreadId,
} from "@houston-app/contracts";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { MergeQueueLink, makeMergeQueue } from "./liveMergeQueue.ts";
import * as NodePath from "node:path";

import { usageOfAttempt } from "../../workflows/WorkflowAgentThreads.ts";
import { fileStates, readFileState, resolveWatchable } from "./fileWatch.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { makeIsManagedWorktreePath } from "../../worktreesDirectory.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import {
  type ThreadState,
  type ThreadUntil,
  WorkflowHouston,
  WorkflowHoustonError,
} from "./houstonServices.ts";

// A turn that has not ended: the shell reports it as the thread's status.
const LIVE_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

// What changes whether a thread is idle, failed, settled or deleted; the rest of its traffic
// (messages, tool calls, titles) changes none of them.
const STATE_EVENTS = [
  "run.created",
  "run.updated",
  "thread.settled",
  "thread.unsettled",
  "thread.deleted",
  "thread.archived",
  "thread.unarchived",
] as const;

type ShellFields = Pick<
  OrchestrationV2ThreadShell,
  | "status"
  | "settledOverride"
  | "settledAt"
  | "updatedAt"
  | "createdAt"
  | "latestRunCompletedAt"
  | "archivedAt"
  | "deletedAt"
>;

const iso = (at: DateTime.Utc) => DateTime.formatIso(at);

/**
 * A thread's state from its shell. `idle` is no turn running, which a failed thread is too, since
 * the latest turn ended (a thread that never ran, since it was made); `failed` is its last turn
 * having failed, since that turn ended; `settled` is Houston's settled flag. A thread without a
 * shell, or marked deleted, is `deleted` and nothing else, and an archived one `archived` and
 * nothing else. A snoozed thread is judged like any other: snoozing hides it and changes none of
 * these.
 */
export const threadStateOf = (threadId: string, shell: ShellFields | null): ThreadState => {
  if (shell === null || shell.deletedAt !== null) {
    return {
      threadId,
      holds: ["deleted"],
      since: shell?.deletedAt == null ? {} : { deleted: iso(shell.deletedAt) },
    };
  }
  if (shell.archivedAt !== null) {
    return { threadId, holds: ["archived"], since: { archived: iso(shell.archivedAt) } };
  }
  const holds: Array<ThreadUntil> = [];
  const since: Partial<Record<ThreadUntil, string>> = {};
  const hold = (what: ThreadUntil, at: DateTime.Utc) => {
    holds.push(what);
    since[what] = iso(at);
  };
  const turnEnded = shell.latestRunCompletedAt ?? shell.createdAt;
  if (shell.settledOverride === "settled") hold("settled", shell.settledAt ?? shell.updatedAt);
  if (!LIVE_STATUSES.has(shell.status)) hold("idle", turnEnded);
  if (shell.status === "failed") hold("failed", turnEnded);
  return { threadId, holds, since };
};

/** Whether the event store dropped a subscriber that fell behind, as its bounded streams do under load. */
export const isLiveStreamDrop = (error: unknown): boolean => {
  for (let cause: unknown = error, depth = 0; depth < 5; depth++) {
    if (typeof cause !== "object" || cause === null) return false;
    if ((cause as { readonly _tag?: unknown })._tag === "LiveStreamBufferError") return true;
    cause = (cause as { readonly cause?: unknown }).cause;
  }
  return false;
};

/**
 * Re-subscribes to `source` at once when the event store drops the subscriber, instead of leaving
 * the wait to the next sweep: subscribing again reads the thread from the store, so nothing is
 * missed. A stream dropped `limit` times without delivering anything in between fails with its
 * last error, which is load that is not a burst.
 */
export const resubscribingOnDrop = <A, E, R>(
  source: Stream.Stream<A, E, R>,
  limit: number,
): Stream.Stream<A, E, R> =>
  Stream.suspend(() => {
    let drops = 0;
    const run = (): Stream.Stream<A, E, R> =>
      source.pipe(
        Stream.tap(() =>
          Effect.sync(() => {
            drops = 0;
          }),
        ),
        Stream.catch((error) => (isLiveStreamDrop(error) && ++drops <= limit ? run() : Stream.fail(error))),
      );
    return run();
  });

/** Drops in a row that are put right by subscribing again; past it the load is not a burst the wait should outlast. */
const RESUBSCRIBES = 3;

/**
 * Whether `target` is inside a worktree Houston made for a registered project. Only a folder in
 * the shape Houston gives its worktrees (`<worktrees folder>/<repository>/<name>`) counts, whatever
 * a thread records as its worktree: a thread whose recorded folder is a home directory or a
 * filesystem root must not open that folder to watching. The worktree folders are not listed: each
 * folder above the target is asked for, an indexed look-up that never reads every project's threads.
 */
export const inCheckoutOf = Effect.fn("WorkflowHouston.inCheckoutOf")(function* <E>(
  target: string,
  ask: {
    readonly isManaged: (folder: string) => Effect.Effect<boolean>;
    readonly belongsToProject: (folder: string) => Effect.Effect<boolean, E>;
  },
) {
  for (let folder = target; ; folder = NodePath.dirname(folder)) {
    if ((yield* ask.isManaged(folder)) && (yield* ask.belongsToProject(folder))) return true;
    if (NodePath.dirname(folder) === folder) return false;
  }
});

// How long one wait for a turn lasts before it asks again; the wait itself ends with the turn.
const TURN_WAIT_SLICE_MS = 30_000;

const failure = (what: string) => (cause: unknown) =>
  new WorkflowHoustonError({
    reason: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const make = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = threadManagement;
  const projects = yield* ProjectService.ProjectService;
  const digest = yield* Digest.Digest;
  const mergeQueueLink = yield* MergeQueueLink;

  const read = (threadId: string) =>
    orchestrator.getThreadShell(ThreadId.make(threadId)).pipe(
      Effect.map((shell) => threadStateOf(threadId, shell)),
      Effect.mapError(failure(`Could not read thread ${threadId}`)),
    );

  const idOf = Effect.fn("WorkflowHouston.idOf")(function* (key: string) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(key))
      .pipe(Effect.mapError(failure("Could not derive a message id")));
    return `workflow:${Hex.encode(hash)}`;
  });

  const shellOf = Effect.fn("WorkflowHouston.shellOf")(function* (threadId: string) {
    const shell = yield* orchestrator
      .getThreadShell(ThreadId.make(threadId))
      .pipe(Effect.mapError(failure(`Could not read thread ${threadId}`)));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new WorkflowHoustonError({ reason: `Thread ${threadId} no longer exists.` });
    }
    return shell;
  });

  const listProjects = projects
    .listShells()
    .pipe(Effect.mapError(failure("Could not list the registered projects")));
  const isManagedWorktreePath = yield* makeIsManagedWorktreePath;
  const inManagedCheckout = Effect.fn("WorkflowHouston.inManagedCheckout")(function* (
    target: string,
  ) {
    const registered = new Set((yield* listProjects).map((project) => String(project.id)));
    return yield* inCheckoutOf(target, {
      isManaged: isManagedWorktreePath,
      belongsToProject: (folder) =>
        orchestrator.getShellSnapshot({ worktreePath: folder }).pipe(
          Effect.map((snapshot) =>
            snapshot.threads.some(
              (thread) => thread.deletedAt === null && registered.has(String(thread.projectId)),
            ),
          ),
          Effect.mapError(failure("Could not look up the worktrees of threads")),
        ),
    });
  });
  const resolveFile = Effect.fn("WorkflowHouston.files.resolve")(function* (path: string) {
    const shells = yield* listProjects;
    return yield* resolveWatchable(
      shells.map((project) => project.workspaceRoot),
      path,
      inManagedCheckout,
    );
  });

  return WorkflowHouston.of({
    threads: {
      read,
      // oxlint-disable-next-line houston/require-traced-definition -- it returns a stream of reads whose own services open the spans
      states: (threadId) =>
        resubscribingOnDrop(
          Stream.unwrap(
            Effect.gen(function* () {
              // The sequence is taken before the first read, so a change in between replays.
              const afterSequence = yield* orchestrator.getThreadEventSequence(
                ThreadId.make(threadId),
              );
              const events = Stream.mergeAll(
                STATE_EVENTS.map((eventType) =>
                  orchestrator.streamStoredEventsFrom({
                    threadId: ThreadId.make(threadId),
                    afterSequence,
                    eventType,
                  }),
                ),
                { concurrency: "unbounded" },
              );
              return Stream.concat(
                Stream.fromEffect(read(threadId)),
                Stream.mapEffect(events, () => read(threadId)),
              );
            }),
          ),
          RESUBSCRIBES,
        ).pipe(Stream.mapError(failure(`Could not follow thread ${threadId}`))),
      send: Effect.fn("WorkflowHouston.send")(function* (input) {
        const shell = yield* shellOf(input.threadId);
        const id = yield* idOf(input.key);
        const sent = yield* threadManagement
          .sendToThread({
            projectId: shell.projectId,
            commandId: CommandId.make(id),
            threadId: shell.id,
            messageId: MessageId.make(id),
            text: input.text,
            attachments: [],
            mode: input.mode,
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failure(`Could not send to thread ${input.threadId}`)));
        return { runId: sent.run.id };
      }),
      turnUsage: Effect.fn("WorkflowHouston.turnUsage")(function* (input) {
        const shell = yield* shellOf(input.threadId);
        const threadId = ThreadId.make(input.threadId);
        // The turn may still be running, or queued behind another: wait in slices until it ends.
        while (true) {
          const waited = yield* threadManagement
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              runId: input.runId as RunId,
              timeoutMs: TURN_WAIT_SLICE_MS,
            })
            .pipe(Effect.mapError(failure(`Could not wait for the turn of thread ${input.threadId}`)));
          const run = waited.run;
          if (waited.timedOut || run === null) continue;
          if (run.status !== "completed") {
            return { status: "unavailable" as const, totalTokens: 0 };
          }
          const records = yield* threadManagement
            .getThreadRecords(threadId, ["providerTurns"], {
              providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
            })
            .pipe(Effect.mapError(failure(`Could not read the usage of thread ${input.threadId}`)));
          return usageOfAttempt(records.providerTurns, run.activeAttemptId);
        }
      }),
      interrupt: Effect.fn("WorkflowHouston.interrupt")(function* (input) {
        const shell = yield* shellOf(input.threadId);
        const id = yield* idOf(input.key);
        const stopped = yield* threadManagement
          .interruptThread({
            projectId: shell.projectId,
            commandId: CommandId.make(id),
            threadId: shell.id,
            reason: input.reason,
          })
          .pipe(Effect.mapError(failure(`Could not interrupt thread ${input.threadId}`)));
        return stopped.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
      }),
    },
    projectRoots: Effect.gen(function* () {
      const shells = yield* projects.listShells();
      return shells.map((project) => project.workspaceRoot);
    }).pipe(Effect.mapError(failure("Could not list the registered projects"))),
    files: {
      resolve: resolveFile,
      stat: readFileState,
      // oxlint-disable-next-line houston/require-traced-definition -- it returns a stream fed by the native watcher, whose own service opens the spans
      states: (path) => fileStates(path, { resolve: resolveFile }),
    },
    mergeQueue: makeMergeQueue(mergeQueueLink, projects),
  });
});

export const layer = Layer.effect(WorkflowHouston, make);
