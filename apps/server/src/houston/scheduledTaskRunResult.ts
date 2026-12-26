import { MessageId, type OrchestrationV2Run, type ThreadId } from "@houston-app/contracts";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@houston-app/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { failedRunLimitWait } from "../orchestration-v2/usageLimitRecovery.ts";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";

/** The stored columns that identify the run a scheduled task started. */
export interface ScheduledTaskRunRef {
  readonly task_id: string;
  readonly last_run_at: string | null;
  readonly last_run_webhook_delivery_id: string | null;
}

export type ScheduledTaskRunResult =
  | { readonly status: "running" }
  | { readonly status: "succeeded" }
  | { readonly status: "failed"; readonly error: string };

const failed = (error: string): ScheduledTaskRunResult => ({ status: "failed", error });

/** The message ids a run can have been sent with; the trigger itself is not stored. */
function dispatchedMessageIds(ref: ScheduledTaskRunRef): ReadonlyArray<string> {
  if (ref.last_run_webhook_delivery_id !== null) {
    return [`scheduled-task-message:${ref.task_id}:webhook:${ref.last_run_webhook_delivery_id}`];
  }
  const startedAt = DateTime.make(ref.last_run_at ?? "");
  if (startedAt._tag === "None") return [];
  const key = `scheduled-task-message:${ref.task_id}:${DateTime.toEpochMillis(startedAt.value)}`;
  return [`${key}:scheduled`, `${key}:manual`];
}

/** Where the prompt of this run landed, or null if it was never delivered or has been removed. */
export const findScheduledTaskMessage = Effect.fn("scheduledTaskRunResult.findMessage")(function* (
  ref: ScheduledTaskRunRef,
) {
  const sql = yield* SqlClient.SqlClient;
  const ids = dispatchedMessageIds(ref);
  if (ids.length === 0) return null;
  const [row] = yield* sql<{ message_id: string; thread_id: string; run_id: string | null }>`
    SELECT message_id, thread_id, run_id FROM orchestration_v2_projection_messages
    WHERE message_id IN ${sql.in(ids)}
  `.pipe(NodeSqliteClient.readOnly);
  return row === undefined
    ? null
    : {
        messageId: MessageId.make(row.message_id),
        threadId: row.thread_id as ThreadId,
        runId: row.run_id,
      };
});

/**
 * The state of the run a scheduled task started, following the runs that continued it after a
 * restart or a usage limit. A run stopped by a limit Houston will resume is still running.
 */
export const scheduledTaskRunResult = Effect.fn("scheduledTaskRunResult")(function* (
  ref: ScheduledTaskRunRef,
  threads: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadShell" | "getThreadRecords"
  >,
  autoResumeLimitedThreads: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const message = yield* findScheduledTaskMessage(ref);
  if (message === null) return failed("The run was removed before it finished.");
  const shell = yield* threads.getThreadShell(message.threadId);
  if (shell === null || shell.deletedAt != null) {
    return failed("The thread was deleted before the run finished.");
  }
  // Read before the runs: a continuation is dispatched before its effect settles.
  const continuing = yield* sql`
    SELECT 1 FROM orchestration_v2_effect_outbox
    WHERE thread_id = ${message.threadId} AND effect_type = 'provider-runtime.continue'
      AND status IN ('pending', 'running')
  `.pipe(NodeSqliteClient.readOnly);
  const { runs } = yield* threads.getThreadRecords(message.threadId, ["runs"]);
  let run: OrchestrationV2Run | undefined = runs.find(
    (candidate) => candidate.id === message.runId,
  );
  if (run === undefined) return failed("The run was removed before it finished.");
  for (;;) {
    const sourceId: OrchestrationV2Run["id"] = run.id;
    const next: OrchestrationV2Run | undefined = runs.find(
      (candidate) =>
        candidate.restartContinuationOfRunId === sourceId ||
        candidate.usageLimitContinuationOfRunId === sourceId,
    );
    if (next === undefined) break;
    run = next;
  }
  if (run.status === "completed") return { status: "succeeded" } as const;
  if (run.status !== "failed" && run.status !== "interrupted" && run.status !== "cancelled") {
    return run.status === "rolled_back"
      ? failed("The run was rolled back.")
      : ({ status: "running" } as const);
  }
  if (continuing.length > 0) return { status: "running" } as const;
  const { turnItems } = yield* threads.getThreadRecords(message.threadId, ["turnItems"], {
    turnItemRunIds: [run.id],
    turnItemTypes: ["error", "run_interrupt_request"],
  });
  if (turnItems.some((item) => item.type === "run_interrupt_request")) {
    return failed("The run was stopped before it finished.");
  }
  if (run.status !== "failed") return failed("The run was interrupted before it finished.");
  if (
    latestExecutedRun(runs)?.id === run.id &&
    failedRunLimitWait(
      shell,
      run,
      turnItems,
      autoResumeLimitedThreads,
      DateTime.toEpochMillis(yield* DateTime.now),
    ) !== null
  ) {
    return { status: "running" } as const;
  }
  return failed(latestRootProviderFailure(run, turnItems)?.message ?? "The run failed.");
});
