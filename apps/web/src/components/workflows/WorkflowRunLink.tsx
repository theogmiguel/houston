import { WorkflowIcon, ChevronRightIcon } from "lucide-react";
import { workflowRunAgentsSummary } from "@houston-app/client-runtime/workflow-thread";
import type { EnvironmentId, WorkflowRun } from "@houston-app/contracts";

import { useEnvironmentQuery } from "../../state/query";
import { workflowEnvironment } from "../../state/workflows";
import { AgentElapsed } from "../chat/AgentElapsed";
import { Text } from "../ui/text";
import {
  WORKFLOW_RUN_LINK,
  WORKFLOW_RUN_LINK_CHEVRON,
  WORKFLOW_RUN_LINK_TITLE,
  workflowRunStatusInkCls,
} from "../ui/workflow-recipes";
import { openWorkflowRun } from "./workflowRunOpen";
import { runIsEnded, runStatusWord } from "./workflowPresentation";

/**
 * A run its agent started, as a child of the thread: the line a Claude workflow draws, with how its
 * agents stand. It reads the run's steps only to count them; opening it shows them.
 */
export function WorkflowRunLink({
  environmentId,
  threadKey,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly run: WorkflowRun;
}) {
  const detail = useEnvironmentQuery(
    workflowEnvironment.run({ environmentId, input: { runId: run.runId } }),
  );
  const agents = detail.data === null ? null : workflowRunAgentsSummary(detail.data.steps);
  const ended = runIsEnded(run);
  const word = runStatusWord(run);
  return (
    <button
      type="button"
      data-workflow-run-link=""
      aria-label={`Open ${run.title}`}
      aria-description={word}
      onClick={() => openWorkflowRun(threadKey, run.runId)}
      className={WORKFLOW_RUN_LINK}
    >
      <span
        aria-hidden
        className="relative inline-flex size-4 shrink-0 items-center justify-center text-(--houston)"
      >
        <WorkflowIcon className="size-3.5" />
      </span>
      <span className={WORKFLOW_RUN_LINK_TITLE}>{run.title}</span>
      {agents === null ? null : (
        <Text variant="caption" tone="muted" tabular className="shrink-0">
          {agents}
        </Text>
      )}
      <span className={workflowRunStatusInkCls(run.status)}>
        <span>{word}</span>
        <AgentElapsed
          agent={{
            status: ended ? "completed" : "running",
            startedAt: run.startedAt,
            completedAt: run.endedAt,
          }}
        />
      </span>
      <ChevronRightIcon aria-hidden className={WORKFLOW_RUN_LINK_CHEVRON} />
    </button>
  );
}
