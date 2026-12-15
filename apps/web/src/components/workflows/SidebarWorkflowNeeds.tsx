import { readWorkflowQuestion } from "@houston-app/client-runtime/workflow-thread";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { WorkflowIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { type EnvironmentWorkflowNeed, workflowEnvironment } from "../../state/workflows";
import { useAtomCommand } from "../../state/use-atom-command";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { ROW_TITLE_TEXT_CLS } from "../ui/sidebar-rail-recipes";
import {
  SIDEBAR_PROJECT_ICON_BOX_CLS,
  SIDEBAR_TABULAR_CLS,
  SIDEBAR_THREAD_PROJECT_CLS,
} from "../ui/sidebar-sections";
import type { ThreadStatusKind } from "../ui/thread-state-glyph";
import { SIDEBAR_THREAD_META_TEXT_CLASS } from "../ui/thread-tag-recipes";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Text } from "../ui/text";
import { workflowRailRowCls } from "../ui/workflow-recipes";
import { WorkflowQuestionForm, WorkflowStatusGlyph } from "./WorkflowParts";
import { failureMessage, workflowNeedRowKey } from "./workflowPresentation";

/** One workflow item on the Needs-you shelf, drawn as a thread card: its key, title and what it waits on. */
function WorkflowNeedRow({
  keyLabel,
  title,
  line,
  status,
  timestamp,
  expanded,
  onToggle,
}: {
  readonly keyLabel: string;
  readonly title: string;
  readonly line: string;
  readonly status: ThreadStatusKind;
  readonly timestamp: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      data-workflow-need=""
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggle();
        }
      }}
      className={workflowRailRowCls()}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className={cn("flex h-4 min-w-0 items-center gap-2", SIDEBAR_THREAD_META_TEXT_CLASS)}>
          <span aria-hidden className={SIDEBAR_PROJECT_ICON_BOX_CLS}>
            <WorkflowIcon className="size-3.5" />
          </span>
          <span className={SIDEBAR_THREAD_PROJECT_CLS}>{keyLabel}</span>
          <span className={cn("ms-auto shrink-0", SIDEBAR_TABULAR_CLS)}>
            <RelativeTime timestamp={timestamp} />
          </span>
        </div>
        <div className="flex h-5 min-w-0 items-center gap-1.5">
          <span className="inline-grid size-4 shrink-0 place-items-center">
            <WorkflowStatusGlyph kind={status} />
          </span>
          <span className={cn("min-w-0 truncate", ROW_TITLE_TEXT_CLS)}>{title}</span>
        </div>
        <div className={cn("flex h-4 min-w-0 items-center", SIDEBAR_THREAD_META_TEXT_CLASS)}>
          <span className="min-w-0 truncate">{line}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * What workflows wait on a person for, as rows of the Needs-you shelf. A question is answered on
 * the row; an approval is read where the agent asked (its thread) and a paused run is resumed here.
 */
export function SidebarWorkflowNeeds({
  needs,
  onOpenThread,
  onOpenRun,
  onReviewApproval,
}: {
  readonly needs: ReadonlyArray<EnvironmentWorkflowNeed>;
  readonly onOpenThread: (
    environmentId: EnvironmentWorkflowNeed["environmentId"],
    threadId: string,
  ) => void;
  readonly onOpenRun: (
    environmentId: EnvironmentWorkflowNeed["environmentId"],
    runId: string,
    threadId: string | null,
  ) => void;
  /** An approval nobody asked for from a thread (the command line) is read in the settings. */
  readonly onReviewApproval: (
    environmentId: EnvironmentWorkflowNeed["environmentId"],
    file: string,
  ) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = useAtomCommand(workflowEnvironment.answer, {
    label: "workflow answer",
    reportFailure: false,
  });
  const resume = useAtomCommand(workflowEnvironment.resume, {
    label: "workflow resume",
    reportFailure: false,
  });
  const run = async (title: string, send: () => Promise<AtomCommandResult<unknown, unknown>>) => {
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
  return (
    <>
      {needs.map(({ environmentId, need }) => {
        // Two machines can wait on the same file and hash: a row is one per machine.
        const rowKey = workflowNeedRowKey(environmentId, need.key);
        const toggle = () => setOpen((current) => (current === rowKey ? null : rowKey));
        const expanded = open === rowKey;
        if (need.kind === "approval") {
          return (
            <div key={rowKey} className="flex flex-col">
              <WorkflowNeedRow
                keyLabel="Approval"
                title={need.approval.name}
                line={
                  need.request.stale
                    ? "The file changed since it asked"
                    : need.request.thenStart === null
                      ? "Wants to run"
                      : `Wants to run ${need.request.thenStart.workflow}`
                }
                status="approval"
                timestamp={need.request.requestedAt}
                expanded={expanded}
                onToggle={toggle}
              />
              {expanded ? (
                <div className="flex flex-col gap-1.5 ps-3 pe-2 pb-2">
                  <Text variant="callout" tone="muted">
                    {need.request.stale
                      ? "It cannot be approved as it stands: the agent asks again, or you dismiss it."
                      : "Read what it may do before it runs."}
                  </Text>
                  <div>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        need.threadId === null
                          ? onReviewApproval(environmentId, need.approval.name)
                          : onOpenThread(environmentId, need.threadId)
                      }
                    >
                      {need.threadId === null ? "Review in settings" : "Review in thread"}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        }
        if (need.kind === "question") {
          const view = readWorkflowQuestion(need.question);
          return (
            <div key={rowKey} className="flex flex-col">
              <WorkflowNeedRow
                keyLabel={
                  need.run === null
                    ? need.question.runId
                    : `${need.run.workflow}@${need.run.version}`
                }
                title={view.title}
                line={need.run?.title ?? "Asks you"}
                status="input"
                timestamp={need.question.askedAt}
                expanded={expanded}
                onToggle={toggle}
              />
              {expanded ? (
                <div className="ps-3 pe-2 pb-2">
                  <WorkflowQuestionForm
                    view={view}
                    showTitle={false}
                    busy={busy}
                    onAnswer={(choice, reason) =>
                      void run("Could not send the answer", () =>
                        answer({
                          environmentId,
                          input: {
                            runId: need.question.runId,
                            name: need.question.name,
                            choice,
                            ...(reason === null ? {} : { reason }),
                          },
                        }),
                      )
                    }
                  />
                </div>
              ) : null}
            </div>
          );
        }
        return (
          <div key={rowKey} className="flex flex-col">
            <WorkflowNeedRow
              keyLabel={`${need.run.workflow}@${need.run.version}`}
              title={need.run.title}
              line={need.run.detail ?? "Paused"}
              status="failed"
              timestamp={need.run.updatedAt}
              expanded={expanded}
              onToggle={toggle}
            />
            {expanded ? (
              <div className="flex flex-col gap-1.5 ps-3 pe-2 pb-2">
                <Text variant="callout" tone="muted" breakWords>
                  {need.run.detail ?? "A step failed."}
                </Text>
                <div className="flex items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run("Could not resume the run", () =>
                        resume({ environmentId, input: { runId: need.run.runId } }),
                      )
                    }
                  >
                    Resume now
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onOpenRun(environmentId, need.run.runId, need.threadId)}
                  >
                    Open run
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
