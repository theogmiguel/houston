import type { HoustonTaskSummary } from "@houston-app/contracts/houston/tasks";
import { useState } from "react";

import { ListEmpty, ListDisclosure, ListGroup } from "../ui/list-page";
import { TaskRow } from "./TaskRow";
import type { QueuedTaskGroups, TaskNextActionKind } from "./tasks.logic";

export function TaskQueueView({
  groups,
  projectTitles,
  query = "",
  selectedKey,
  compact = false,
  onOpen,
  onAction,
}: {
  groups: QueuedTaskGroups;
  projectTitles?: ReadonlyMap<string, string>;
  query?: string;
  selectedKey?: string | undefined;
  compact?: boolean;
  onOpen: (summary: HoustonTaskSummary) => void;
  onAction: (kind: TaskNextActionKind, summary: HoustonTaskSummary) => void;
}) {
  const [foldedOpen, setFoldedOpen] = useState(false);
  if (groups.sections.length === 0 && groups.folded.length === 0) {
    return (
      <ListEmpty
        title={query.trim() ? `Nothing matches “${query.trim()}”` : "No tasks here"}
        body={query.trim() ? "Try fewer words." : "Create a task, or choose another project."}
      />
    );
  }
  const row = (task: HoustonTaskSummary) => (
    <TaskRow
      key={task.id}
      summary={task}
      projectTitle={task.projectId === null ? undefined : projectTitles?.get(task.projectId)}
      selected={task.key === selectedKey}
      compact={compact}
      onOpen={onOpen}
      onAction={onAction}
    />
  );
  return (
    <div className="flex flex-col">
      {groups.sections.map((group) => (
        <ListGroup key={group.section} label={group.label} count={group.tasks.length}>
          {group.tasks.map(row)}
        </ListGroup>
      ))}
      {groups.folded.length === 0 ? null : (
        <section className="flex flex-col">
          <ListDisclosure
            open={foldedOpen}
            label="Done and archived"
            count={groups.folded.length}
            onToggle={() => setFoldedOpen((open) => !open)}
          />
          {foldedOpen ? groups.folded.map(row) : null}
        </section>
      )}
    </div>
  );
}
