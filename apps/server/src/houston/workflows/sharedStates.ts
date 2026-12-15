// One subscription to a thread's events however many waits watch it. A thousand waits on one
// thread are a thousand listeners on one stream, not a thousand event-store subscriptions each
// reading the thread on every change.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import type { ThreadState, WorkflowHouston, WorkflowHoustonError } from "./houstonServices.ts";

/**
 * Events a listener may fall behind by before the oldest is dropped. A thread state is the whole
 * state, not a delta, so a listener that missed one still sees the next and decides from that; 64
 * is far more than a thread changes status between two looks of a fiber that only updates a map.
 */
export const SHARED_STATES_BACKLOG = 64;

interface Entry {
  refs: number;
  readonly stream: Stream.Stream<ThreadState, WorkflowHoustonError>;
  readonly scope: Scope.Closeable;
}

/**
 * `houston.threads.states` with one upstream per thread: the first listener opens it, later ones
 * join it and are given the state as it last was, and the last to leave closes it. Lives in the
 * scope it is made in.
 */
// oxlint-disable-next-line houston/require-traced-definition -- it builds the sharing once per engine; the waits it serves carry the spans
export const shareThreadStates = Effect.fnUntraced(function* (houston: WorkflowHouston["Service"]) {
  const parent = yield* Effect.scope;
  const entries = new Map<string, Entry>();
  const gate = yield* Semaphore.make(1);
  const join = (threadId: string) =>
    gate.withPermits(1)(
      Effect.gen(function* () {
        const kept = entries.get(threadId);
        if (kept !== undefined) {
          kept.refs++;
          return kept;
        }
        const scope = Scope.forkUnsafe(parent);
        const stream = yield* Stream.share(houston.threads.states(threadId), {
          capacity: SHARED_STATES_BACKLOG,
          strategy: "sliding",
          replay: 1,
        }).pipe(Scope.provide(scope));
        const made: Entry = { refs: 1, stream, scope };
        entries.set(threadId, made);
        return made;
      }),
    );
  const leave = (threadId: string, entry: Entry) =>
    gate.withPermits(1)(
      Effect.suspend(() => {
        entry.refs--;
        if (entry.refs > 0) return Effect.void;
        if (entries.get(threadId) === entry) entries.delete(threadId);
        return Scope.close(entry.scope, Exit.void);
      }),
    );
  return {
    // oxlint-disable-next-line houston/require-traced-definition -- it returns a stream of the shared source, which opens the spans
    states: (threadId: string): Stream.Stream<ThreadState, WorkflowHoustonError> =>
      Stream.unwrap(
        Effect.map(
          Effect.acquireRelease(join(threadId), (entry) => leave(threadId, entry)),
          (entry) => entry.stream,
        ),
      ),
  };
});
