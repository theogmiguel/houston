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
  /**
   * The run's token budget, when it has one, and how to count against it: the tokens the run's
   * agent turns have cost, and a way to add one more turn's. A message to a thread the run
   * started makes that thread take a turn the run pays for.
   */
  readonly budget?: {
    readonly tokens: number;
    readonly spent: Effect.Effect<number>;
    readonly note: (turn: string, tokens: number) => Effect.Effect<number>;
  };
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
      const budget = input.budget;
      // A message to a thread this run started wakes an agent the run pays for, so it is held to
      // the run's budget like an agent step: refused once the budget is spent, and counted once
      // the turn it starts ends.
      const counted = budget !== undefined && (yield* input.ownsThread(threadId));
      if (counted) {
        const spent = yield* budget.spent;
        if (spent >= budget.tokens) {
          return yield* new WorkflowHoustonError({
            reason: `Step "${step}" cannot send to thread ${threadId}: run ${runId} of workflow "${workflow}" has used ${spent} tokens, which is its whole budget of ${budget.tokens} (workflow budget: { tokens: ${budget.tokens} }), and the message would start another turn.`,
          });
        }
      }
      const key = keyFor("send", threadId);
      const sent = yield* target.threads.send({ threadId, key, text: body, mode });
      if (counted) {
        const usage = yield* target.threads.turnUsage({ threadId, runId: sent.runId });
        if (usage.status === "unavailable") {
          return yield* new WorkflowHoustonError({
            reason: `Step "${step}" sent to thread ${threadId}, and the turn it started reported no token usage, so the run's budget of ${budget.tokens} tokens could not be counted. Drop the budget or use a provider that reports usage.`,
          });
        }
        const spent = yield* budget.note(key, usage.totalTokens);
        if (spent > budget.tokens) {
          return yield* new WorkflowHoustonError({
            reason: `The run's agent turns have used ${spent} tokens, over the workflow's budget of ${budget.tokens} (workflow("${workflow}", { budget: { tokens: ${budget.tokens} } })); the message to thread ${threadId} in step "${step}" started a turn, and its tokens were spent before the budget could stop it, so it stops what comes next.`,
          });
        }
      }
      return sent;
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
