// A wait on threads: what it keeps for the engine, and how it decides from what the threads are.
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { type ThreadState, ThreadUntil } from "./houstonServices.ts";

export const ThreadWatch = Schema.Struct({
  kind: Schema.Literal("thread"),
  /** `any`: the first of them to get there. `all`: every one, at once. */
  mode: Schema.Literals(["any", "all"]),
  threads: Schema.Array(Schema.String),
  until: Schema.Array(ThreadUntil),
  /** The state must have held this long. */
  forMs: Schema.optional(Schema.Number),
});
export type ThreadWatch = typeof ThreadWatch.Type;

/** One thread that got where the wait wanted it, and when it got there. */
export const ThreadReached = Schema.Struct({
  threadId: Schema.String,
  status: ThreadUntil,
  at: Schema.String,
});
export type ThreadReached = typeof ThreadReached.Type;

export interface Verdict {
  /** What the wait ends with; undefined while it goes on. */
  readonly done: ThreadReached | ReadonlyArray<ThreadReached> | undefined;
  /** When to look again though nothing changes: a state that has not yet held long enough. */
  readonly recheckInMs: number | undefined;
}

const atOf = (state: ThreadState, status: typeof ThreadUntil.Type | undefined, now: number) => {
  const at = status === undefined ? undefined : state.since[status];
  return at !== undefined && Number.isFinite(Date.parse(at))
    ? at
    : DateTime.formatIso(DateTime.makeUnsafe(now));
};

/**
 * How far one thread is: a deleted or archived thread is always there, whatever the wait asked,
 * because nothing else will happen to it and a wait on it would never end. Otherwise the first of
 * `until` that holds, and how much longer it must hold.
 */
const reached = (watch: ThreadWatch, state: ThreadState, now: number) => {
  for (const gone of ["deleted", "archived"] as const) {
    if (!state.holds.includes(gone)) continue;
    return {
      reached: { threadId: state.threadId, status: gone, at: atOf(state, gone, now) },
      waitMs: 0,
    };
  }
  for (const status of watch.until) {
    if (!state.holds.includes(status)) continue;
    const at = atOf(state, status, now);
    const held = Math.max(0, now - Date.parse(at));
    return {
      reached: { threadId: state.threadId, status, at },
      waitMs: Math.max(0, (watch.forMs ?? 0) - held),
    };
  }
  return undefined;
};

/** Decides a wait from the threads as they are, one state each in `watch.threads`' order. */
export const judgeThreads = (
  watch: ThreadWatch,
  states: ReadonlyMap<string, ThreadState>,
  now: number,
): Verdict => {
  const each = watch.threads.map((threadId) => {
    const state = states.get(threadId);
    return state === undefined ? undefined : reached(watch, state, now);
  });
  if (watch.mode === "any") {
    const ready = each.find((one) => one !== undefined && one.waitMs === 0);
    if (ready !== undefined) return { done: ready.reached, recheckInMs: undefined };
    const waits = each.flatMap((one) => (one === undefined ? [] : [one.waitMs]));
    return { done: undefined, recheckInMs: waits.length === 0 ? undefined : Math.min(...waits) };
  }
  if (each.some((one) => one === undefined)) return { done: undefined, recheckInMs: undefined };
  const all = each as ReadonlyArray<NonNullable<(typeof each)[number]>>;
  const longest = Math.max(0, ...all.map((one) => one.waitMs));
  return longest === 0
    ? { done: all.map((one) => one.reached), recheckInMs: undefined }
    : { done: undefined, recheckInMs: longest };
};
