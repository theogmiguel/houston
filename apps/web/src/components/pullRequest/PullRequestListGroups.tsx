import type { EnvironmentId, PullRequestAction } from "@houston-app/contracts";
import { Fragment, useDeferredValue, type RefCallback } from "react";

import { cn } from "~/lib/utils";
import { ListGroup } from "../ui/list-page";
import {
  clusterPullRequestStacks,
  isAuthoredByViewer,
  pullRequestEntryKey,
  scorePullRequestMatch,
  type EnvironmentPullRequestEntry,
  type PullRequestGroup,
  type PullRequestViewers,
} from "./pullRequestList.logic";
import { pullRequestQueueKey } from "./usePullRequestListView";
import { PullRequestStackGroup } from "./PullRequestStackGroup";
import { PullRequestRow, type PullRequestRowTarget } from "./PullRequestRow";
import {
  PullRequestSpeedModeProvider,
  type PullRequestSpeedActionResult,
} from "./PullRequestSpeedActions";

const MATCHED_ELSEWHERE_SCORE = 10;
const FIRST_PAINT_ROWS = 24;

function firstPaintGroups<Group extends { entries: ReadonlyArray<unknown> }>(
  groups: ReadonlyArray<Group>,
): ReadonlyArray<Group> {
  let left = FIRST_PAINT_ROWS;
  return groups.flatMap((group) => {
    const entries = group.entries.slice(0, left);
    left -= entries.length;
    return entries.length === 0 ? [] : [{ ...group, entries }];
  });
}

export function PullRequestListGroups({
  groups,
  queuePositions,
  viewers,
  compact,
  environmentLabels,
  query,
  selected,
  showProvider,
  statsRef,
  onSelect,
  onIntent,
  hostActionsOf,
  onActed,
  closingKeys,
  sweepingKeys,
  onCloseSweepStart,
}: {
  groups: ReadonlyArray<PullRequestGroup<EnvironmentPullRequestEntry>>;
  queuePositions: ReadonlyMap<string, number>;
  viewers: PullRequestViewers;
  /** An open panel shares the page. */
  compact: boolean;
  /** Only when rows come from more than one server, so each says which. */
  environmentLabels: ReadonlyMap<EnvironmentId, string> | null;
  query: string;
  selected: {
    readonly environmentId: string | undefined;
    readonly repository: string;
    readonly host: string | undefined;
    readonly number: number;
  } | null;
  showProvider: boolean;
  statsRef: RefCallback<HTMLDivElement>;
  onSelect: (entry: PullRequestRowTarget) => void;
  onIntent: (entry: PullRequestRowTarget | null) => void;
  hostActionsOf: (entry: EnvironmentPullRequestEntry) => ReadonlySet<PullRequestAction>;
  onActed: (result: PullRequestSpeedActionResult) => void;
  closingKeys: ReadonlySet<string>;
  sweepingKeys: ReadonlySet<string>;
  onCloseSweepStart: (entry: EnvironmentPullRequestEntry, event: PointerEvent) => void;
}) {
  const isSelectedEntry = (entry: EnvironmentPullRequestEntry) =>
    selected?.environmentId === entry.environmentId &&
    selected.repository === entry.repository &&
    selected.host?.toLowerCase() === entry.host.toLowerCase() &&
    selected.number === entry.number;
  const rowPropsFor = (entry: EnvironmentPullRequestEntry) => {
    const entryKey = pullRequestEntryKey(entry);
    const environmentLabel = environmentLabels?.get(entry.environmentId);
    return {
      statsKey: entryKey,
      statsRef,
      mine: isAuthoredByViewer(entry, viewers),
      compact,
      showProvider,
      ...(environmentLabel !== undefined ? { environmentLabel } : {}),
      matchedElsewhere:
        query.length > 0 && scorePullRequestMatch(entry, query) <= MATCHED_ELSEWHERE_SCORE,
      queuePosition: queuePositions.get(pullRequestQueueKey(entry)) ?? null,
      onSelect,
      onIntent,
      hostActions: hostActionsOf(entry),
      onActed,
      closing: closingKeys.has(entryKey),
      sweeping: sweepingKeys.has(entryKey),
      onCloseSweepStart,
    };
  };
  // Every row mounts tooltips and actions; painting a first screenful before the rest keeps
  // opening the page from blocking on the whole list.
  const shownGroups = useDeferredValue(groups, firstPaintGroups(groups));
  const counts = new Map(groups.map((group) => [group.key, group.entries.length]));
  return (
    <PullRequestSpeedModeProvider>
      <div className={cn(sweepingKeys.size > 0 && "**:pointer-events-none")}>
        {shownGroups.map((group) => (
          <ListGroup
            key={group.key}
            label={group.label}
            count={counts.get(group.key) ?? group.entries.length}
          >
            {clusterPullRequestStacks(group.entries).map((item) => (
              <Fragment key={item.kind === "row" ? pullRequestEntryKey(item.entry) : item.key}>
                {item.kind === "row" ? (
                  <PullRequestRow
                    {...rowPropsFor(item.entry)}
                    entry={item.entry}
                    selected={isSelectedEntry(item.entry)}
                  />
                ) : (
                  <PullRequestStackGroup
                    entries={item.entries}
                    isSelected={isSelectedEntry}
                    rowProps={rowPropsFor}
                  />
                )}
              </Fragment>
            ))}
          </ListGroup>
        ))}
      </div>
    </PullRequestSpeedModeProvider>
  );
}
