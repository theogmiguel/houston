import { readWorkflowQuestion } from "@houston-app/client-runtime/workflow-thread";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import {
  EnvironmentId,
  ThreadId,
  type WorkflowRunDetail,
  type WorkflowStep,
} from "@houston-app/contracts";
import { ArrowUpRightIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNowMinuteMs } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { workflowEnvironment } from "../../state/workflows";
import { useThreadOpen } from "../../threads/threadOpenContext";
import { WorkLogBlock, WorkLogList, WorkLogRow } from "../chat/WorkLog";
import { RelativeTime } from "../RelativeTime";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Text } from "../ui/text";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  WORKFLOW_CODE_BLOCK,
  WORKFLOW_RUN_SCROLL,
  WORKFLOW_STEP_KIND,
} from "../ui/workflow-recipes";
import { WorkflowQuestionForm, WorkflowStatusGlyph, WorkflowUsageMeter } from "./WorkflowParts";
import {
  describeStepKind,
  failureMessage,
  formatCountdown,
  runIsEnded,
  runStatusWord,
  stepStatusKind,
} from "./workflowPresentation";

const OUTPUT_MAX = 4_000;

const SENTENCE_END = /[.!?]$/;

/** A detail is the workflow's own text, so it may or may not end like a sentence. */
function endSentence(text: string): string {
  return SENTENCE_END.test(text) ? text : `${text}.`;
}

/** A run's output as text, cut where a person would stop reading; the run's record keeps all of it. */
function outputText(result: unknown): string {
  const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
  return text.length <= OUTPUT_MAX
    ? text
    : `${text.slice(0, OUTPUT_MAX)}\n… ${text.length - OUTPUT_MAX} more characters`;
}

function StepRows({
  environmentId,
  steps,
  nowMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly nowMs: number;
}) {
  const openThread = useThreadOpen();
  return (
    <WorkLogList>
      {steps.map((step) => (
        <WorkLogBlock key={step.name} layout="group-content">
          <WorkLogRow
            icon={<WorkflowStatusGlyph kind={stepStatusKind(step)} />}
            label={
              <>
                <Text as="span" variant="body" weight="medium">
                  {step.name}
                </Text>{" "}
                <span className={WORKFLOW_STEP_KIND}>
                  {describeStepKind(step)}
                  {step.attempts > 1 ? ` · ${step.attempts} attempts` : ""}
                </span>
              </>
            }
            trailing={
              <Text as="span" variant="caption" tone="muted" tabular>
                <RelativeTime timestamp={step.startedAt} />
              </Text>
            }
          >
            <div className="ms-7 flex flex-col gap-1 pb-1.5">
              {step.kind === "sleep" && step.status === "running" && step.detail !== null ? (
                <Text variant="callout" tone="muted">
                  Wakes in {formatCountdown(step.detail, nowMs)}
                </Text>
              ) : step.detail === null ? null : step.status === "failed" ? (
                <pre className={WORKFLOW_CODE_BLOCK}>{step.detail}</pre>
              ) : (
                <Text variant="callout" tone="muted" breakWords>
                  {step.detail}
                </Text>
              )}
              {step.said === null ? null : (
                <Text variant="callout" tone="secondary" breakWords>
                  {step.said}
                </Text>
              )}
              {step.threadId === null ? null : (
                <div>
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    inset="start"
                    onClick={() =>
                      openThread(
                        scopeThreadRef(
                          step.environmentId === null
                            ? environmentId
                            : EnvironmentId.make(step.environmentId),
                          ThreadId.make(step.threadId!),
                        ),
                      )
                    }
                  >
                    <ArrowUpRightIcon aria-hidden />
                    Open its thread
                  </Button>
                </div>
              )}
            </div>
          </WorkLogRow>
        </WorkLogBlock>
      ))}
    </WorkLogList>
  );
}

/**
 * A run opened from its thread: the steps as the thread's own work-log rows, what it waits on, its
 * spend against the budget, its output, and the controls for a run that stopped or runs too long.
 */
export function WorkflowRunPane({
  environmentId,
  runId,
  bottomInset,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  /** What the composer covers at the bottom, so the last row scrolls clear of it. */
  readonly bottomInset: number;
}) {
  const query = useEnvironmentQuery(workflowEnvironment.run({ environmentId, input: { runId } }));
  const nowMs = useNowMinuteMs();
  if (query.data === null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <Text variant="callout" tone={query.error === null ? "muted" : "danger"}>
          {query.error === null ? "Loading the run…" : `Could not load this run: ${query.error}`}
        </Text>
        {query.error === null ? null : (
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  return (
    <RunBody
      environmentId={environmentId}
      detail={query.data}
      nowMs={nowMs}
      bottomInset={bottomInset}
    />
  );
}

function RunBody({
  environmentId,
  detail,
  nowMs,
  bottomInset,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: WorkflowRunDetail;
  readonly nowMs: number;
  readonly bottomInset: number;
}) {
  const { run, steps, usage } = detail;
  const resume = useAtomCommand(workflowEnvironment.resume, {
    label: "workflow resume",
    reportFailure: false,
  });
  const cancel = useAtomCommand(workflowEnvironment.cancel, {
    label: "workflow cancel",
    reportFailure: false,
  });
  const answer = useAtomCommand(workflowEnvironment.answer, {
    label: "workflow answer",
    reportFailure: false,
  });
  const openThread = useThreadOpen();
  const [busy, setBusy] = useState(false);
  const act = async (title: string, send: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    setBusy(true);
    const result = await send();
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: failureMessage(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  // Cancelling cannot be undone: the run ends and is not resumed.
  const onCancel = async () => {
    const confirmed =
      (await requestConfirmDialog(`Cancel ${run.title}?\nThe run ends now and cannot be resumed.`, {
        variant: "destructive",
        confirmLabel: "Cancel run",
      })) ?? window.confirm(`Cancel ${run.title}?`);
    if (!confirmed) return;
    await act("Could not cancel the run", () =>
      cancel({ environmentId, input: { runId: run.runId } }),
    );
  };
  const ended = runIsEnded(run);
  const questions = detail.questions ?? [];
  return (
    <div
      data-workflow-run-pane=""
      className={WORKFLOW_RUN_SCROLL}
      style={{ paddingBottom: bottomInset }}
    >
      <div className="mx-auto flex w-full max-w-(--chat-width,48rem) flex-col gap-4 px-4 py-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <Text as="h2" variant="headline" weight="semibold" breakWords>
              {run.title}
            </Text>
            <Text variant="callout" tone="muted">
              {run.workflow}@{run.version} · {runStatusWord(run)} · started{" "}
              <RelativeTime timestamp={run.startedAt} />
            </Text>
          </div>
          {ended ? null : (
            <div className="flex shrink-0 items-center gap-1">
              {run.status === "paused" ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void act("Could not resume the run", () =>
                      resume({ environmentId, input: { runId: run.runId } }),
                    )
                  }
                >
                  <PlayIcon className="size-3.25" />
                  Resume now
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost-destructive"
                disabled={busy}
                onClick={() => void onCancel()}
              >
                <SquareIcon className="size-3.25" />
                Cancel
              </Button>
            </div>
          )}
        </div>
        {run.status === "paused" ? (
          <Alert variant="warning">
            <AlertDescription>
              {run.detail === null ? "A step failed." : endSentence(run.detail)}{" "}
              {run.resumesAt === null
                ? "It waits for you to resume it."
                : `Paused ${run.pauses} ${run.pauses === 1 ? "time" : "times"} in a row. Resumes by itself in ${formatCountdown(run.resumesAt, nowMs)}.`}
            </AlertDescription>
          </Alert>
        ) : run.status === "stopped" && run.detail !== null ? (
          <Alert variant="error">
            <AlertDescription>{run.detail}</AlertDescription>
          </Alert>
        ) : null}
        <StepRows environmentId={environmentId} steps={steps} nowMs={nowMs} />
        {questions.map((question) => (
          <WorkflowQuestionForm
            key={question.name}
            view={readWorkflowQuestion(question)}
            busy={busy}
            {...(question.thread === null
              ? {}
              : {
                  onTalkItThrough: () =>
                    openThread(
                      scopeThreadRef(
                        question.thread?.environmentId == null
                          ? environmentId
                          : EnvironmentId.make(question.thread.environmentId),
                        ThreadId.make(question.thread!.threadId),
                      ),
                    ),
                })}
            onAnswer={(choice, reason) =>
              void act("Could not send the answer", () =>
                answer({
                  environmentId,
                  input: {
                    runId: run.runId,
                    name: question.name,
                    choice,
                    ...(reason === null ? {} : { reason }),
                  },
                }),
              )
            }
          />
        ))}
        <WorkflowUsageMeter usage={usage} />
        {run.result === null ? null : (
          <div className="flex min-w-0 flex-col gap-1.5">
            <Text variant="caption" tone="muted" weight="medium">
              Output
            </Text>
            <pre className={WORKFLOW_CODE_BLOCK}>{outputText(run.result)}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
