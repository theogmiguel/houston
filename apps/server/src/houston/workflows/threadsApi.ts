// `threads`: what a workflow file does with other threads. Waiting costs no model tokens and
// needs no permission: it only reads. Sending and interrupting touch threads the workflow did
// not start, so they need the permission declared in the workflow's options.
import { WorkflowReferenceKind } from "@houston-app/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";

import { noteFor } from "../../workflows/runReferences.ts";
import { checkOptions, durationOf } from "../../workflows/options.ts";
import { type InRun, RunContext, step, waitAs } from "../../workflows/workflow.ts";
import { HoustonStep } from "./houstonStep.ts";
import { ThreadUntil } from "./houstonServices.ts";
import { ThreadReached, type ThreadWatch } from "./threadWatch.ts";

/** A thread as a workflow names it: its id, or what an agent step gave (`{ threadId }`). */
export type ThreadAddress = string | { readonly threadId: string };

export interface ThreadWaitOptions {
  /**
   * What to wait for; a list ends on whichever comes first. `idle` (no turn running) is the one
   * for "when it is done"; `settled` is Houston's settled flag. A deleted or archived thread always
   * ends the wait, as `deleted` or `archived`.
   */
  readonly until: ThreadUntil | ReadonlyArray<ThreadUntil>;
  /** The state must have held this long, as for a thread that has stalled. */
  readonly for?: Duration.Input;
  readonly timeout?: Duration.Input;
}

const addressOf = (what: string, thread: unknown): string => {
  const id =
    typeof thread === "string"
      ? thread
      : typeof thread === "object" && thread !== null && "threadId" in thread
        ? (thread as { readonly threadId?: unknown }).threadId
        : undefined;
  if (typeof id !== "string" || id.trim() === "") {
    throw new Error(
      `${what} names a thread by its id or as { threadId }, not ${typeof thread === "object" ? "an object without a threadId" : String(thread)}.`,
    );
  }
  if (typeof thread === "object" && thread !== null && "environment" in thread) {
    const environment = (thread as { readonly environment?: unknown }).environment;
    if (environment !== undefined) {
      throw new Error(
        `${what} names thread ${id} in linked environment ${String(environment)}. A wait or message reaches only threads in this environment.`,
      );
    }
  }
  return id;
};

const untilOf = (what: string, until: unknown): ReadonlyArray<ThreadUntil> => {
  const listed = Array.isArray(until) ? until : [until];
  const valid = ThreadUntil.literals as ReadonlyArray<unknown>;
  const bad = listed.find((one) => !valid.includes(one));
  if (listed.length === 0 || bad !== undefined || until === undefined) {
    throw new Error(
      `${what} waits until ${ThreadUntil.literals.map((one) => `"${one}"`).join(", ")}, or a list of them, not ${bad === undefined ? String(until) : String(bad)}.`,
    );
  }
  return listed as ReadonlyArray<ThreadUntil>;
};

const watchOf = (
  what: string,
  mode: "any" | "all",
  threads: ReadonlyArray<ThreadAddress>,
  options: ThreadWaitOptions,
): ThreadWatch => {
  checkOptions(what, options, ["until", "for", "timeout"]);
  const ids = [...new Set(threads.map((thread) => addressOf(what, thread)))];
  if (ids.length === 0) throw new Error(`${what} needs at least one thread to wait on.`);
  const held = options.for === undefined ? undefined : durationOf(`${what}'s for`, options.for);
  if (held !== undefined && !Duration.isFinite(held)) {
    throw new Error(`${what}'s for needs a finite duration.`);
  }
  return {
    kind: "thread",
    mode,
    threads: ids,
    until: untilOf(what, options.until),
    ...(held === undefined ? {} : { forMs: Duration.toMillis(held) }),
  };
};

/** Keep on the run which threads it watched, so they are there for a person who reads the run. */
const noteWatched = (name: string, watch: ThreadWatch) =>
  Effect.flatMap(RunContext, (run) =>
    Activity.make({
      name: `threads/${name}/watched`,
      execute: Effect.forEach(
        watch.threads,
        (threadId) =>
          noteFor(run.store, run.runId, name, {
            kind: WorkflowReferenceKind.thread,
            key: threadId,
            address: { threadId },
            title: "",
          }),
        { discard: true },
      ),
    }),
  );

const waiting = <A, I>(
  name: string,
  watch: ThreadWatch,
  returns: Schema.Codec<A, I>,
  timeout: Duration.Input | undefined,
): Effect.Effect<Option.Option<A>, never, InRun> =>
  Effect.orDie(
    Effect.andThen(
      noteWatched(name, watch),
      waitAs("wait", name, { returns, timeout, watch: watch as never }),
    ),
  );

const SentMessage = Schema.Struct({ runId: Schema.String });
const Interrupted = Schema.Struct({ status: Schema.Literals(["stopped", "ended"]) });

export const threads = {
  /**
   * Wait until a thread gets where `until` says, on the thread's own events and no model tokens.
   * A thread already there ends it at once; a deleted one ends it as `deleted` and an archived one
   * as `archived`. `idle` is no turn running (also after a failure) and is what "when it is done"
   * means; `settled` is Houston's settled flag, which a person or the auto-settle rule sets. A
   * snoozed thread is judged like any other. Gives the state reached, or nothing after `timeout`.
   */
  wait: (name: string, thread: ThreadAddress, options: ThreadWaitOptions) =>
    waiting(
      name,
      watchOf(`threads.wait("${name}")`, "any", [thread], options),
      ThreadReached,
      options.timeout,
    ),
  /** Wait for the first of several threads to get there. Gives that thread's `threadId` too. */
  any: (name: string, threads: ReadonlyArray<ThreadAddress>, options: ThreadWaitOptions) =>
    waiting(
      name,
      watchOf(`threads.any("${name}")`, "any", threads, options),
      ThreadReached,
      options.timeout,
    ),
  /** Wait until every one of several threads is there at once. */
  all: (name: string, threads: ReadonlyArray<ThreadAddress>, options: ThreadWaitOptions) =>
    waiting(
      name,
      watchOf(`threads.all("${name}")`, "all", threads, options),
      Schema.Array(ThreadReached),
      options.timeout,
    ),
  /**
   * Send a message to a thread, as a step: it happens once. The text reaches the thread marked as
   * from this workflow, with its name and run. A thread that no step of this run started needs
   * `permissions: { threads: "send" }` in the workflow's options. `queue` (the default) waits for
   * the thread's turn to end; `steer` joins a turn in progress.
   */
  // oxlint-disable-next-line houston/require-traced-definition -- an authoring call: it checks its arguments when called and returns a journaled step, which opens its own spans
  send: (
    name: string,
    thread: ThreadAddress,
    text: string,
    options?: { readonly mode?: "queue" | "steer" },
  ): Effect.Effect<{ readonly runId: string }, never, InRun> => {
    const what = `threads.send("${name}")`;
    checkOptions(what, options, ["mode"]);
    const id = addressOf(what, thread);
    if (typeof text !== "string" || text.trim() === "") {
      throw new Error(`${what} sends text, which cannot be empty; got ${JSON.stringify(text)}.`);
    }
    const mode = options?.mode ?? "queue";
    if (mode !== "queue" && mode !== "steer") {
      throw new Error(`${what}'s mode is "queue" or "steer", not ${JSON.stringify(mode)}.`);
    }
    return step(
      name,
      { returns: SentMessage },
      Effect.flatMap(HoustonStep, (houston) => houston.sendToThread(id, text, mode)),
    );
  },
  /**
   * Stop whatever turn a thread has running, as a step. A thread that no step of this run started
   * needs `permissions: { threads: "interrupt" }`. Gives `stopped`, or `ended` when it was idle.
   */
  // oxlint-disable-next-line houston/require-traced-definition -- an authoring call: it checks its arguments when called and returns a journaled step, which opens its own spans
  interrupt: (
    name: string,
    thread: ThreadAddress,
  ): Effect.Effect<{ readonly status: "stopped" | "ended" }, never, InRun> => {
    const id = addressOf(`threads.interrupt("${name}")`, thread);
    return step(
      name,
      { returns: Interrupted },
      Effect.flatMap(HoustonStep, (houston) =>
        Effect.map(houston.interruptThread(id), (status) => ({ status })),
      ),
    );
  },
};
