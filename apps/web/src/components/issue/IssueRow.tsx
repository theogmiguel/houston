import type { EnvironmentId, IssueListEntry } from "@houston-app/contracts";
import { MessageSquareIcon } from "lucide-react";
import { memo } from "react";

import { ListItem } from "../ui/list-page";
import {
  PullRequestLabelChip,
  PullRequestActorAvatar,
} from "../pullRequest/pullRequestPresentation";
import { IssueStateGlyph, issueTrackerPresentation } from "./issuePresentation";

export interface EnvironmentIssueEntry extends IssueListEntry {
  readonly environmentId: EnvironmentId;
}

export type IssueRowTarget = Pick<
  EnvironmentIssueEntry,
  "environmentId" | "projectId" | "tracker" | "host" | "scope" | "key" | "url"
>;

/** The page row in the pull-request list's shape: state glyph, then title over key and facts. */
function IssueRowImpl({
  entry,
  selected,
  compact = false,
  showScope,
  showTracker,
  environmentLabel,
  onSelect,
}: {
  entry: EnvironmentIssueEntry;
  selected: boolean;
  compact?: boolean;
  /** Only when the list spans more than one scope, where the key alone is ambiguous. */
  showScope: boolean;
  /** Only when the list spans more than one tracker or host. */
  showTracker: boolean;
  /** Names the server this row was read from, where the list spans more than one. */
  environmentLabel?: string | undefined;
  onSelect: (entry: IssueRowTarget) => void;
}) {
  const tracker = issueTrackerPresentation(entry.tracker);
  return (
    <ListItem
      selected={selected}
      compact={compact}
      buttonProps={{ onClick: () => onSelect(entry) }}
      glyph={<IssueStateGlyph state={entry.state} />}
      title={entry.title}
      time={entry.updatedAt}
      meta={
        <>
          <span className="shrink-0 tabular-nums">{entry.displayKey}</span>
          {entry.author ? <span className="min-w-0 truncate">{entry.author.login}</span> : null}
          {showTracker ? (
            <span className="inline-flex shrink-0 items-center gap-1">
              <tracker.Icon aria-hidden className="size-3" />
              <span className="sr-only">{tracker.providerName}</span>
            </span>
          ) : null}
          {showScope ? <span className="min-w-0 truncate">{entry.scope}</span> : null}
          {environmentLabel ? <span className="min-w-0 truncate">{environmentLabel}</span> : null}
          {entry.assignees.length > 0 ? (
            <span className="flex shrink-0 items-center -space-x-1">
              {entry.assignees.slice(0, 3).map((assignee) => (
                <PullRequestActorAvatar
                  key={assignee.login}
                  actor={assignee}
                  className="ring-1 ring-background"
                />
              ))}
            </span>
          ) : null}
          {entry.commentCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums">
              <MessageSquareIcon aria-hidden className="size-3" />
              {entry.commentCount}
            </span>
          ) : null}
          {entry.labels.length > 0 ? (
            <span className="hidden min-w-0 items-center gap-1 @2xl/list:flex">
              {entry.labels.slice(0, 3).map((label, index) => (
                <PullRequestLabelChip key={label.name} label={label}>
                  {index === 2 && entry.labels.length > 3 ? (
                    <span className="shrink-0">+{entry.labels.length - 3}</span>
                  ) : null}
                </PullRequestLabelChip>
              ))}
            </span>
          ) : null}
        </>
      }
    />
  );
}

export const IssueRow = memo(IssueRowImpl);
