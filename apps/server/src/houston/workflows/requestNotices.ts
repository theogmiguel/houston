// An agent that asked for an approval is not waiting on a call: the person decides in the app,
// later. So the thread is told how its request ended, as a queued message it reads on its next turn.
import { CommandId, MessageId, ThreadId } from "@houston-app/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as WorkflowRuntime from "../../workflows/WorkflowRuntime.ts";
import { APPROVAL_REQUEST_TTL_MINUTES, type EndedRequest } from "./approvals.ts";

/** What a thread reads when its request ended without a person confirming it with its code. */
export const noticeFor = (ended: Pick<EndedRequest, "name" | "outcome">) => {
  switch (ended.outcome) {
    case "denied":
      return `Houston: the person denied your approval request for ${ended.name}. Nothing of it runs. Do not ask again unless they ask you to.`;
    case "expired":
      return `Houston: your approval request for ${ended.name} expired after ${APPROVAL_REQUEST_TTL_MINUTES} minutes without an answer. Nothing of it runs. Ask again with request_approval if the person still wants it.`;
    case "withdrawn":
      return `Houston: your approval request for ${ended.name} was withdrawn after too many wrong confirmation codes. Ask again with request_approval if the person still wants it.`;
    case "revoked":
      return `Houston: your approval request for ${ended.name} was dropped because its approval was revoked. Ask again with request_approval if the person still wants it.`;
    case "approved_in_settings":
      return `Houston: the person approved ${ended.name} in Settings, without your request, so the run you asked to start with it did not start. Start it with action \`start\` if it is still wanted.`;
  }
};

/**
 * Queues `text` in thread `threadId`. A thread that is gone, archived or that cannot take the
 * message is left: the notice is a courtesy, and the decision it reports stands without it.
 */
export const tellThread = Effect.fn("WorkflowApprovals.tellThread")(function* (
  threadId: string,
  text: string,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
  if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return;
  const id = yield* random.uuidV4();
  yield* threads.sendToThread({
    projectId: shell.projectId,
    commandId: CommandId.make(id),
    threadId: shell.id,
    messageId: MessageId.make(id),
    text,
    attachments: [],
    mode: "queue",
    createdBy: "system",
    creationSource: "server",
  });
});

/** Tells each thread whose request ended; runs for the life of the server. */
export const followEndedRequests = Effect.fn("WorkflowApprovals.followEndedRequests")(function* () {
  const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  yield* definitions.requestsEnded.pipe(
    Stream.filter((ended) => ended.requestedBy !== null),
    Stream.runForEach((ended) =>
      tellThread(ended.requestedBy!, noticeFor(ended)).pipe(
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
        Effect.provideService(SecureRandom.SecureRandom, random),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `Could not tell thread ${ended.requestedBy} that ${ended.name} ended`,
            cause,
          ),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});
