import type { HoustonWorkflowApprovalResult } from "@houston-app/contracts";
import * as Effect from "effect/Effect";

import * as WorkflowRuntime from "../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../workflows/Workflows.ts";

/**
 * Approves a workflow file and, when the request came from an agent with a run to start, starts
 * that run from the agent's thread. A run that cannot start does not undo the approval: the
 * result says it is approved and why the run did not start. The thread that asked is told which.
 */
export const approveAndStart = Effect.fn("WorkflowApprovals.approveAndStart")(function* (
  definitions: WorkflowRuntime.WorkflowDefinitions["Service"],
  workflows: Workflows.Workflows["Service"],
  input: { readonly name: string; readonly hash: string; readonly code?: string | undefined },
  tell: (threadId: string, text: string) => Effect.Effect<void> = () => Effect.void,
) {
  const { spent, ...approved } = yield* definitions.approve(input.name, input.hash, input.code);
  if (spent === null) return approved satisfies HoustonWorkflowApprovalResult;
  if (spent.thenStart == null) {
    if (spent.requestedBy !== null) {
      yield* tell(
        spent.requestedBy,
        `Houston: the person approved ${input.name}. Run it with action \`start\`.`,
      );
    }
    return approved satisfies HoustonWorkflowApprovalResult;
  }
  const { thenStart } = spent;
  const started = yield* workflows
    .start(thenStart.workflow, thenStart.input ?? {}, {
      idempotencyKey: thenStart.idempotencyKey,
      ...(spent.requestedBy === null ? {} : { originThreadId: spent.requestedBy }),
    })
    .pipe(Effect.result);
  if (started._tag === "Success") {
    if (spent.requestedBy !== null) {
      yield* tell(
        spent.requestedBy,
        `Houston: the person approved ${input.name}, and ${thenStart.workflow} started as run ${started.success.runId}, a child of this thread. Follow it with action \`read\` and \`runId\`.`,
      );
    }
    return { ...approved, started: { runId: started.success.runId } };
  }
  const startProblem = `${input.name} is approved, but ${thenStart.workflow} did not start: ${started.failure.message}`;
  if (spent.requestedBy !== null) yield* tell(spent.requestedBy, `Houston: ${startProblem}`);
  return { ...approved, startProblem };
});
