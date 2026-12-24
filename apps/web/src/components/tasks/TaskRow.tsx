import type { HoustonTaskSummary } from "@houston-app/contracts/houston/tasks";
import { taskQueueSection } from "@houston-app/client-runtime/state/tasks";

import { Button } from "../ui/button";
import { ListDot, ListFact, ListItem } from "../ui/list-page";
import { ThreadStatusKindInkGlyph } from "../ui/thread-state-glyph";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  taskNextAction,
  taskPlanBlocker,
  taskStatusLine,
  type TaskNextActionKind,
} from "./tasks.logic";

function rowGlyph(summary: HoustonTaskSummary) {
  if (summary.status === "done") return <ThreadStatusKindInkGlyph kind="ready" />;
  if (summary.status === "canceled") return <ThreadStatusKindInkGlyph kind="closed" />;
  switch (taskQueueSection(summary)) {
    case "your_turn":
      return (
        <ThreadStatusKindInkGlyph
          kind={summary.openRun?.state === "waiting_for_input" ? "input" : "ready"}
        />
      );
    case "working":
      return <ThreadStatusKindInkGlyph kind="running" />;
    case "stopped":
      return <ThreadStatusKindInkGlyph kind="failed" />;
    default:
      return <ListDot />;
  }
}

export function TaskRow({
  summary,
  projectTitle,
  progressLabel,
  selected = false,
  compact = false,
  onOpen,
  onAction,
}: {
  summary: HoustonTaskSummary;
  projectTitle?: string | undefined;
  progressLabel?: string | null;
  selected?: boolean;
  compact?: boolean;
  onOpen: (summary: HoustonTaskSummary) => void;
  onAction: (kind: TaskNextActionKind, summary: HoustonTaskSummary) => void;
}) {
  const action = taskNextAction(summary);
  const planBlocker = action?.kind === "plan" ? taskPlanBlocker(summary) : null;
  const note = taskStatusLine(summary);
  const progress =
    progressLabel ??
    (summary.acceptanceChecked > 0
      ? `${summary.acceptanceChecked} of ${summary.acceptanceTotal}`
      : null);
  const actionButton =
    action === null ? null : (
      <Button
        size="sm"
        variant="outline"
        aria-disabled={planBlocker !== null}
        onClick={() => {
          if (planBlocker === null) onAction(action.kind, summary);
        }}
      >
        {action.kind === "review" ? "Review" : action.label}
      </Button>
    );
  return (
    <ListItem
      data-task-row={summary.key}
      selected={selected}
      compact={compact}
      buttonProps={{
        "aria-label": `${summary.key} ${summary.title}`,
        onClick: () => onOpen(summary),
      }}
      glyph={rowGlyph(summary)}
      title={summary.title}
      note={note?.text}
      noteTone={note?.tone ?? "muted"}
      time={summary.updatedAt}
      meta={
        <>
          <ListFact>{summary.key}</ListFact>
          {projectTitle ? <span className="min-w-0 truncate">{projectTitle}</span> : null}
          {progress === null ? null : <ListFact>{progress}</ListFact>}
          {summary.priority === "high" || summary.priority === "urgent" ? (
            <ListFact warning>{summary.priority === "urgent" ? "Urgent" : "High"}</ListFact>
          ) : null}
        </>
      }
      action={
        compact || actionButton === null ? null : planBlocker === null ? (
          actionButton
        ) : (
          <Tooltip>
            <TooltipTrigger render={actionButton} />
            <TooltipPopup>{planBlocker}</TooltipPopup>
          </Tooltip>
        )
      }
    />
  );
}
