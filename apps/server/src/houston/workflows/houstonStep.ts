// What the code of one step may do to Houston: message and interrupt threads. The step carries the
// run's declared permissions, so a step that was not allowed refuses with what to declare.
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import {
  type HoustonPullRequestAddress,
  WorkflowHoustonError,
  type WorkflowHouston,
} from "./houstonServices.ts";
import type { MergeQueueEntered } from "./mergeQueueWatch.ts";
import { type ThreadPermission, type WorkflowPermissions } from "./permissions.ts";

export class HoustonStep extends Context.Service<
  HoustonStep,
  {
    readonly sendToThread: (
      threadId: string,
      text: string,
      mode: "queue" | "steer",
    ) => Effect.Effect<{ readonly runId: string }, WorkflowHoustonError>;
    readonly interruptThread: (
      threadId: string,
    ) => Effect.Effect<"stopped" | "ended", WorkflowHoustonError>;
    /** The path a file wait may watch with the file as it is now, or why it may not be watched. */
    readonly watchablePath: (path: string) => Effect.Effect<
      {
        readonly path: string;
        readonly exists: boolean;
        readonly modifiedMs: number | null;
      },
      WorkflowHoustonError
    >;
    /** Puts the pull request in its project's merge queue. */
    readonly enqueueInMergeQueue: (
      pullRequest: HoustonPullRequestAddress,
    ) => Effect.Effect<MergeQueueEntered, WorkflowHoustonError>;
  }
>()("@houston-app/cli/houston/workflows/houstonStep") {}

/** Where the words a workflow sends are attributed, so a thread's reader knows whose they are. */
export const attributed = (
  from: { readonly workflow: string; readonly runId: string; readonly step: string },
  text: string,
) => `[Sent by workflow "${from.workflow}", run ${from.runId}, step "${from.step}"]\n\n${text}`;

export const makeHoustonStep = (input: {
  readonly houston: WorkflowHouston["Service"] | undefined;
  readonly permissions: WorkflowPermissions;
  readonly workflow: string;
  readonly runId: string;
  readonly step: string;
  /** Whether a step of this run started the thread, which needs no declared permission. */
  readonly ownsThread: (threadId: string) => Effect.Effect<boolean>;
}): HoustonStep["Service"] => {
  const { houston, permissions, workflow, runId, step } = input;
  // Numbered, so a step that sends twice sends two messages and a retry of it sends the same two.
  const counts = new Map<string, number>();
  const keyFor = (action: string, threadId: string) => {
    const id = `${action}:${threadId}`;
    const before = counts.get(id) ?? 0;
    counts.set(id, before + 1);
    return `${runId}/${step}/${id}/${before}`;
  };
  const allowed = Effect.fnUntraced(function* (
    action: ThreadPermission,
    threadId: string,
    doing: string,
  ) {
    if (houston === undefined) {
      return yield* new WorkflowHoustonError({
        reason: `Step "${step}" of run ${runId} cannot ${doing}: this server has no Houston services for workflows.`,
      });
    }
    if (permissions.threads.includes(action)) return houston;
    if (yield* input.ownsThread(threadId)) return houston;
    return yield* new WorkflowHoustonError({
      reason: `Step "${step}" of run ${runId} cannot ${doing}: workflow "${workflow}" does not declare the permission, and no step of this run started the thread. Declare it in the workflow's options, as in permissions: { threads: "${action}" }; the file's approval then covers it.`,
    });
  });
  return {
    watchablePath: Effect.fn("HoustonStep.watchablePath")(function* (path) {
      if (houston === undefined) {
        return yield* new WorkflowHoustonError({
          reason: `Step "${step}" of run ${runId} cannot watch ${path}: this server has no Houston services for workflows.`,
        });
      }
      const resolved = yield* houston.files.resolve(path);
      const state = yield* houston.files.stat(resolved);
      return { path: resolved, exists: state.exists, modifiedMs: state.modifiedMs };
    }),
    enqueueInMergeQueue: Effect.fn("HoustonStep.enqueueInMergeQueue")(function* (pullRequest) {
      if (houston === undefined) {
        return yield* new WorkflowHoustonError({
          reason: `Step "${step}" of run ${runId} cannot enqueue ${pullRequest.url}: this server has no Houston services for workflows.`,
        });
      }
      if (!permissions.mergeQueue.includes("enqueue")) {
        return yield* new WorkflowHoustonError({
          reason: `Step "${step}" of run ${runId} cannot enqueue ${pullRequest.url}: workflow "${workflow}" does not declare the permission. Declare it in the workflow's options, as in permissions: { mergeQueue: "enqueue" }; the file's approval then covers it, and the approval view lists it.`,
        });
      }
      yield* houston.mergeQueue.enqueue(pullRequest);
      return {
        number: pullRequest.number,
        repository: pullRequest.repository,
        url: pullRequest.url,
      };
    }),
    sendToThread: Effect.fn("HoustonStep.sendToThread")(function* (threadId, text, mode) {
      const target = yield* allowed("send", threadId, `send to thread ${threadId}`);
      const body = attributed({ workflow, runId, step }, text);
      if (body.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
        return yield* new WorkflowHoustonError({
          reason: `Step "${step}" sends ${text.length} characters, which with its attribution is ${body.length}; a message holds at most ${PROVIDER_SEND_TURN_MAX_INPUT_CHARS}. Shorten the text.`,
        });
      }
      return yield* target.threads.send({
        threadId,
        key: keyFor("send", threadId),
        text: body,
        mode,
      });
    }),
    interruptThread: Effect.fn("HoustonStep.interruptThread")(function* (threadId) {
      const target = yield* allowed("interrupt", threadId, `interrupt thread ${threadId}`);
      return yield* target.threads.interrupt({
        threadId,
        key: keyFor("interrupt", threadId),
        reason: `Interrupted by workflow "${workflow}", run ${runId}`,
      });
    }),
  };
};
