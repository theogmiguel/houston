import type { HoustonWorkflowApprovalResult } from "@houston-app/contracts";
import * as Effect from "effect/Effect";

import * as WorkflowRuntime from "../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../workflows/Workflows.ts";

/**
 * Approves a workflow file and, when the request came from an agent with a run to start, starts
 * that run from the agent's thread. A run that cannot start does not undo the approval: the
 * result says it is approved and why the run did not start.
 */
export const approveAndStart = Effect.fn("WorkflowApprovals.approveAndStart")(function* (
  definitions: WorkflowRuntime.WorkflowDefinitions["Service"],
  workflows: Workflows.Workflows["Service"],
  input: { readonly name: string; readonly hash: string; readonly code?: string | undefined },
) {
  const { spent, ...approved } = yield* definitions.approve(input.name, input.hash, input.code);
  if (spent?.thenStart == null) return approved satisfies HoustonWorkflowApprovalResult;
  const { thenStart } = spent;
  const started = yield* workflows
    .start(thenStart.workflow, thenStart.input ?? {}, {
      idempotencyKey: thenStart.idempotencyKey,
      ...(spent.requestedBy === null ? {} : { originThreadId: spent.requestedBy }),
    })
    .pipe(Effect.result);
  return started._tag === "Success"
    ? { ...approved, started: { runId: started.success.runId } }
    : {
        ...approved,
        startProblem: `${input.name} is approved, but ${thenStart.workflow} did not start: ${started.failure.message}`,
      };
});
