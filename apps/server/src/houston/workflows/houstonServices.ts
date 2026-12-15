// What a workflow may reach of Houston itself, beyond the trackers: other threads, the projects
// the user registered, the merge queue. The engine takes it as an optional service, so a server
// without it (and a test that does not need it) still runs workflows; a primitive that needs it
// then fails with a message that says so.
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { AgentUsage } from "../../workflows/WorkflowAgents.ts";
import type { FileState } from "./fileWatch.ts";

export class WorkflowHoustonError extends Schema.TaggedError<WorkflowHoustonError>()(
  "WorkflowHoustonError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/**
 * The conditions a wait on a thread can end on. `idle` is no turn running: the one for "wake A
 * when B is done". `settled` is Houston's settled flag, which a person or the auto-settle rule
 * sets, and a thread whose turn just ended is not necessarily settled. `deleted` and `archived`
 * end every wait on the thread, whatever it asked for, because nothing more will happen to it.
 */
export const ThreadUntil = Schema.Literals(["settled", "idle", "failed", "deleted", "archived"]);
export type ThreadUntil = typeof ThreadUntil.Type;

/**
 * What a thread is at one moment. `holds` lists the conditions that are true now, and `since`
 * says when each began, as far as the thread records it, so a wait for a state held for a
 * while is decided from the thread and not from how long a server has been looking.
 */
export interface ThreadState {
  readonly threadId: string;
  readonly holds: ReadonlyArray<ThreadUntil>;
  readonly since: Readonly<Partial<Record<ThreadUntil, string>>>;
}

/** Where a pull request is as far as the merge queue goes: in line, landed by it, or out of it. */
export type MergeQueuePosition = "queued" | "merged" | "removed";

/** A pull request the merge queue of a project is asked about. */
export interface HoustonPullRequestAddress {
  /** The project's id or its folder, as a workflow gave it. */
  readonly project: string;
  readonly number: number;
  /** `owner/name`; an entry of another repository with the same number is not this pull request. */
  readonly repository: string;
  readonly url: string;
}

/** What the engine and the workflow primitives use of Houston. */
export class WorkflowHouston extends Context.Service<
  WorkflowHouston,
  {
    readonly threads: {
      /** The thread now. A thread that does not exist is `deleted`. */
      readonly read: (threadId: string) => Effect.Effect<ThreadState, WorkflowHoustonError>;
      /**
       * The thread now, then again each time its status, settledness or existence changes. Driven
       * by the orchestration event stream: it reads nothing while nothing happens.
       */
      readonly states: (threadId: string) => Stream.Stream<ThreadState, WorkflowHoustonError>;
      /** One message; the same `key` is the same message however often it is asked for. */
      readonly send: (input: {
        readonly threadId: string;
        readonly key: string;
        readonly text: string;
        readonly mode: "queue" | "steer";
      }) => Effect.Effect<{ readonly runId: string }, WorkflowHoustonError>;
      readonly interrupt: (input: {
        readonly threadId: string;
        readonly key: string;
        readonly reason: string;
      }) => Effect.Effect<"stopped" | "ended", WorkflowHoustonError>;
      /**
       * What the turn `runId` of a thread cost, once it has ended: waits for it to end, and adds up
       * the provider turns of its attempt. `unavailable` when the provider reported none.
       */
      readonly turnUsage: (input: {
        readonly threadId: string;
        readonly runId: string;
      }) => Effect.Effect<AgentUsage, WorkflowHoustonError>;
    };
    /** Folders of the projects the user registered in Houston. */
    readonly projectRoots: Effect.Effect<ReadonlyArray<string>, WorkflowHoustonError>;
    readonly files: {
      /**
       * The path to watch, or a refusal when it is outside every registered project and every
       * worktree Houston made for one.
       */
      readonly resolve: (path: string) => Effect.Effect<string, WorkflowHoustonError>;
      /** The file as the file system has it now: the baseline a wait for a change is measured from. */
      readonly stat: (path: string) => Effect.Effect<FileState>;
      /** The file now, then again after each burst of changes beside it. Reads nothing in between. */
      readonly states: (path: string) => Stream.Stream<FileState, WorkflowHoustonError>;
    };
    readonly mergeQueue: {
      /** Puts the pull request in the project's merge queue; one that is in it already stays. */
      readonly enqueue: (
        pullRequest: HoustonPullRequestAddress,
      ) => Effect.Effect<void, WorkflowHoustonError>;
      /**
       * Where the pull request is now, then again each time that changes. Driven by the queue's
       * own events: it reads nothing while nothing happens. A pull request that is not in line and
       * was not landed is `removed`, and so is one whose project is gone.
       */
      readonly positions: (
        pullRequest: HoustonPullRequestAddress,
      ) => Stream.Stream<MergeQueuePosition, WorkflowHoustonError>;
    };
  }
>()("@houston-app/cli/houston/workflows/houstonServices/WorkflowHouston") {}

/** The reason a primitive gives when the server has no Houston services for workflows. */
export const NOT_HERE = (what: string) =>
  `${what} is not available to workflows on this server: it has no Houston services for workflows.`;
