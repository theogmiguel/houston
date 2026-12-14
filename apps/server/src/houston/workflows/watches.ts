// Waits the engine ends by itself from what Houston reports, with no polling: a fiber per open
// wait subscribes to the source's events, looks at the state once, and decides again on each
// event. The engine starts one for every open wait it finds after a restart, so a wait survives
// one: it looks at where things stand now and subscribes again.
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { type FileWatch, FILE_UNTIL, fileReached, fileReachedOf } from "./fileWatch.ts";
import { type ThreadState, type WorkflowHouston, WorkflowHoustonError } from "./houstonServices.ts";
import { MergeQueueWatch, mergeQueueReached } from "./mergeQueueWatch.ts";
import { judgeThreads, ThreadWatch } from "./threadWatch.ts";

/** Every kind of wait that is ended by events, and so is not looked at on the sweep's timer. */
export const EVENT_WATCH_KINDS = ["thread", "fs", "mergeQueue"] as const;

export const isEventWatch = (watch: unknown): watch is { readonly kind: string } =>
  typeof watch === "object" &&
  watch !== null &&
  "kind" in watch &&
  typeof watch.kind === "string" &&
  (EVENT_WATCH_KINDS as ReadonlyArray<string>).includes(watch.kind);

const decodeThreadWatch = Schema.decodeUnknownEffect(ThreadWatch);
const decodeMergeQueueWatch = Schema.decodeUnknownEffect(MergeQueueWatch);

const lost = (what: string) => new WorkflowHoustonError({ reason: `${what} ended unexpectedly` });

const watchThreads = Effect.fn("WorkflowWatches.threads")(function* (
  watch: ThreadWatch,
  houston: WorkflowHouston["Service"],
  settle: (value: Schema.Json) => Effect.Effect<void>,
  seen: Effect.Effect<void>,
) {
  const known = new Map<string, ThreadState>();
  const ended = yield* Deferred.make<void, WorkflowHoustonError>();
  // One decision at a time: updates from several threads arrive on fibers of their own.
  const turn = yield* Semaphore.make(1);
  let timer: Fiber.Fiber<unknown, unknown> | undefined;
  const decide: Effect.Effect<void, WorkflowHoustonError, Scope.Scope> = Effect.gen(function* () {
    const verdict = judgeThreads(watch, known, yield* Clock.currentTimeMillis);
    if (timer !== undefined) {
      yield* Fiber.interrupt(timer);
      timer = undefined;
    }
    if (verdict.done !== undefined) {
      yield* settle(verdict.done as unknown as Schema.Json);
      yield* Deferred.succeed(ended, undefined);
      return;
    }
    if (verdict.recheckInMs === undefined) return;
    // A state that has not held long enough yet: look at the threads once more when it has.
    timer = yield* Effect.sleep(Duration.millis(verdict.recheckInMs)).pipe(
      Effect.andThen(
        Effect.forEach(watch.threads, (threadId) => houston.threads.read(threadId), {
          concurrency: "unbounded",
        }),
      ),
      Effect.flatMap((fresh) =>
        turn.withPermits(1)(
          Effect.suspend(() => {
            // This fiber is the timer: `decide` must not interrupt the fiber it runs on.
            timer = undefined;
            for (const state of fresh) known.set(state.threadId, state);
            return decide;
          }),
        ),
      ),
      Effect.catch((error) => Deferred.fail(ended, error)),
      Effect.forkScoped,
    );
  });
  yield* Effect.forEach(
    watch.threads,
    (threadId) =>
      Stream.runForEach(houston.threads.states(threadId), (state) =>
        turn.withPermits(1)(
          Effect.suspend(() => {
            known.set(threadId, state);
            return Effect.andThen(seen, decide);
          }),
        ),
      ).pipe(
        Effect.andThen(Deferred.fail(ended, lost(`The event stream of thread ${threadId}`))),
        Effect.catch((error) => Deferred.fail(ended, error)),
        Effect.forkScoped,
      ),
    { discard: true },
  );
  return yield* Deferred.await(ended);
}, Effect.scoped);

const watchFile = Effect.fn("WorkflowWatches.file")(function* (
  watch: FileWatch,
  openedAtMs: number,
  houston: WorkflowHouston["Service"],
  settle: (value: Schema.Json) => Effect.Effect<void>,
  seen: Effect.Effect<void>,
) {
  const reached = yield* houston.files.states(watch.path).pipe(
    Stream.tap(() => seen),
    Stream.filter((state) => fileReached(watch, state, openedAtMs)),
    Stream.runHead,
  );
  if (Option.isNone(reached)) return yield* lost(`The watch of ${watch.path}`);
  return yield* settle(fileReachedOf(watch, reached.value) as unknown as Schema.Json);
});

const watchMergeQueue = Effect.fn("WorkflowWatches.mergeQueue")(function* (
  watch: MergeQueueWatch,
  houston: WorkflowHouston["Service"],
  settle: (value: Schema.Json) => Effect.Effect<void>,
  seen: Effect.Effect<void>,
) {
  const left = yield* houston.mergeQueue.positions(watch.pullRequest).pipe(
    Stream.tap(() => seen),
    Stream.filterMap((position) => {
      const reached = mergeQueueReached(watch, position);
      return reached === undefined ? Result.failVoid : Result.succeed(reached);
    }),
    Stream.runHead,
  );
  if (Option.isNone(left))
    return yield* lost(`The merge queue's events for #${watch.pullRequest.number}`);
  return yield* settle(left.value as unknown as Schema.Json);
});

/**
 * Sees the wait `watch` through: calls `settle` with what it ends with, once, and returns. A
 * failure of the source fails with the reason; the engine starts the watch again on its next
 * sweep, so a source that came back is picked up, and one that fails too many times in a row ends
 * the wait as a failed step.
 */
export const watchByEvents = Effect.fn("WorkflowWatches.watch")(function* (
  watch: unknown,
  houston: WorkflowHouston["Service"] | undefined,
  settle: (value: Schema.Json) => Effect.Effect<void>,
  /** When the wait opened, for a condition that says "after it opened". */
  openedAtMs: number,
  /** Called each time the source reports, so the engine can tell a source that works from one that errors. */
  seen: Effect.Effect<void>,
) {
  if (houston === undefined) {
    return yield* new WorkflowHoustonError({
      reason: "A wait on Houston state needs the Houston services, which this server lacks.",
    });
  }
  const kind = (watch as { readonly kind?: unknown }).kind;
  if (kind === "thread") {
    const decoded = yield* decodeThreadWatch(watch).pipe(
      Effect.mapError(
        (error) =>
          new WorkflowHoustonError({ reason: `A thread wait was stored unreadably: ${error}` }),
      ),
    );
    return yield* watchThreads(decoded, houston, settle, seen);
  }
  if (kind === "fs") {
    const decoded = watch as FileWatch;
    if (typeof decoded.path !== "string" || !FILE_UNTIL.includes(decoded.until)) {
      return yield* new WorkflowHoustonError({
        reason: `A file wait was stored unreadably: it needs a path and an until of ${FILE_UNTIL.join(", ")}.`,
      });
    }
    // The path is held to the registered projects again on every start: a project removed since
    // the wait opened no longer lets it be watched.
    const path = yield* houston.files.resolve(decoded.path);
    return yield* watchFile({ ...decoded, path }, openedAtMs, houston, settle, seen);
  }
  if (kind === "mergeQueue") {
    const decoded = yield* decodeMergeQueueWatch(watch).pipe(
      Effect.mapError(
        (error) =>
          new WorkflowHoustonError({
            reason: `A merge queue wait was stored unreadably: ${error}`,
          }),
      ),
    );
    return yield* watchMergeQueue(decoded, houston, settle, seen);
  }
  return yield* new WorkflowHoustonError({
    reason: `The wait kind ${String(kind)} is not one the engine ends by events.`,
  });
});
