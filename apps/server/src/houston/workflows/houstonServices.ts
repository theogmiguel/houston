// What a workflow may reach of Houston itself, beyond the trackers: other threads, the projects
// the user registered, the merge queue. The engine takes it as an optional service, so a server
// without it (and a test that does not need it) still runs workflows; a primitive that needs it
// then fails with a message that says so.
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { FileState } from "./fileWatch.ts";

export class WorkflowHoustonError extends Schema.TaggedError<WorkflowHoustonError>()(
  "WorkflowHoustonError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** The conditions a wait on a thread can end on. */
export const ThreadUntil = Schema.Literals(["settled", "idle", "failed", "deleted"]);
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

export type MergeQueuePosition = "queued" | "merged" | "removed" | "absent";

export interface HoustonPullRequestAddress {
  readonly projectId: string;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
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
    };
    /** Folders of the projects the user registered in Houston. */
    readonly projectRoots: Effect.Effect<ReadonlyArray<string>, WorkflowHoustonError>;
    readonly files: {
      /** The path to watch, or a refusal when it is outside every registered project. */
      readonly resolve: (path: string) => Effect.Effect<string, WorkflowHoustonError>;
      /** The file now, then again after each burst of changes beside it. Reads nothing in between. */
      readonly states: (path: string) => Stream.Stream<FileState, WorkflowHoustonError>;
    };
    readonly mergeQueue: {
      readonly enqueue: (
        pullRequest: HoustonPullRequestAddress,
      ) => Effect.Effect<MergeQueuePosition, WorkflowHoustonError>;
      /** Where the pull request is in the queue now. */
      readonly position: (
        pullRequest: HoustonPullRequestAddress,
      ) => Effect.Effect<MergeQueuePosition, WorkflowHoustonError>;
      /** Each change to the queue; a reader asks `position` again on each. */
      readonly changes: Stream.Stream<void, WorkflowHoustonError>;
    };
  }
>()("@houston-app/cli/houston/workflows/houstonServices/WorkflowHouston") {}

/** The reason a primitive gives when the server has no Houston services for workflows. */
export const NOT_HERE = (what: string) =>
  `${what} is not available to workflows on this server: it has no Houston services for workflows.`;
