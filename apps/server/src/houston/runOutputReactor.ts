import {
  CommandId,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";

/**
 * Asks the orchestrator to decide what an ended run that was asked for a result owes: one more
 * turn, or an `outputError`. Safe to repeat: it reads the thread under its lock and changes
 * nothing when the run is not the end of an unanswered chain.
 */
export const settleRunOutput = Effect.fn("runOutput.settle")(function* (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  input: { readonly threadId: ThreadId; readonly runId: RunId },
) {
  // A command id per thread state: a repeat on the same state is the same answer, and a repeat
  // after the thread moved on is read again.
  const sequence = yield* orchestrator.getThreadEventSequence(input.threadId);
  yield* orchestrator.dispatch({
    type: "run.output.settle",
    commandId: CommandId.make(`server:run-output-settle:${input.runId}:${sequence}`),
    threadId: input.threadId,
    runId: input.runId,
  });
});

const RUN_ENDED_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

export class RunOutputReactor extends Context.Service<
  RunOutputReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("@houston-app/cli/houston/runOutputReactor") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;

  // Runs for every domain event; only the end of a run that was asked for a result does any work.
  const handle: RunOutputReactor["Service"]["handle"] = (event) => {
    if (
      event.type !== "run.updated" ||
      event.payload.outputSchema === undefined ||
      !RUN_ENDED_STATUSES.has(event.payload.status)
    ) {
      return Effect.void;
    }
    return settleRunOutput(orchestrator, {
      threadId: event.threadId,
      runId: event.payload.id,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("settling the result a run was asked for failed", {
          threadId: event.threadId,
          runId: event.payload.id,
          cause,
        }),
      ),
    );
  };

  const start: RunOutputReactor["Service"]["start"] = () =>
    forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, handle).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("run output event stream failed", { cause }),
        ),
      ),
    );

  return { start, handle } satisfies RunOutputReactor["Service"];
});

export const layer = Layer.effect(RunOutputReactor, make);
