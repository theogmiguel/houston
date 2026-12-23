import type { ComponentProps } from "react";
import { ArrowRightIcon, ChevronDownIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";

import { ListBranch, ListItem } from "../ui/list-page";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { EnvironmentPullRequestEntry } from "./pullRequestList.logic";
import { pullRequestStackLayerRank } from "./pullRequestList.logic";
import { PullRequestRow, pullRequestRowNote } from "./PullRequestRow";
import {
  STACK_CHAIN_ARROW,
  STACK_CHEVRON,
  STACK_CHEVRON_OPEN,
  STACK_DOT,
  STACK_LAYER_NUMBER_WORST,
  stackLayerDotClass,
} from "../ui/pull-request-stack-recipes";
import { PullRequestDiffStat, PullRequestStateGlyph } from "./pullRequestPresentation";

const CHAIN_NUMBER = "shrink-0 tabular-nums";

/** The layer's node on the chain: hollow while it is a draft. */
function layerDotClass(entry: EnvironmentPullRequestEntry) {
  if (entry.state === "merged") return stackLayerDotClass("merged");
  if (entry.state === "closed") return stackLayerDotClass("closed");
  if (entry.isDraft) return stackLayerDotClass("draft");
  const rank = pullRequestStackLayerRank(entry);
  if (rank <= 2) return stackLayerDotClass("failing");
  if (rank === 3) return stackLayerDotClass("pending");
  return stackLayerDotClass("ready");
}

/**
 * Long stacks keep their ends, and the worst layer, and say how many sit between them.
 */
const CHAIN_LIMIT = 4;

function chainLinks(
  entries: ReadonlyArray<EnvironmentPullRequestEntry>,
  worst: EnvironmentPullRequestEntry,
) {
  if (entries.length <= CHAIN_LIMIT) return entries.map((entry) => ({ entry, hidden: 0 }));
  const kept = new Set([0, entries.length - 1]);
  if (pullRequestStackLayerRank(worst) <= 2) kept.add(entries.indexOf(worst));
  const links: Array<{ entry: EnvironmentPullRequestEntry | null; hidden: number }> = [];
  let hidden = 0;
  entries.forEach((entry, index) => {
    if (!kept.has(index)) {
      hidden += 1;
      return;
    }
    if (hidden > 0) links.push({ entry: null, hidden });
    hidden = 0;
    links.push({ entry, hidden: 0 });
  });
  return links;
}

function StackChain({
  entries,
  worst,
}: {
  entries: ReadonlyArray<EnvironmentPullRequestEntry>;
  worst: EnvironmentPullRequestEntry;
}) {
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden">
      {chainLinks(entries, worst).map(({ entry, hidden }, index) => (
        <Fragment key={entry?.number ?? `more-${index}`}>
          {index > 0 ? (
            <ArrowRightIcon aria-hidden className={cn("size-2.5 shrink-0", STACK_CHAIN_ARROW)} />
          ) : null}
          {entry === null ? (
            <span className={CHAIN_NUMBER}>+{hidden}</span>
          ) : (
            <span className="flex shrink-0 items-center gap-1">
              <span aria-hidden className={cn("size-1.5", STACK_DOT, layerDotClass(entry))} />
              <span
                className={cn(
                  "shrink-0",
                  CHAIN_NUMBER,
                  entry === worst &&
                    pullRequestStackLayerRank(entry) <= 2 &&
                    STACK_LAYER_NUMBER_WORST,
                )}
              >
                #{entry.number}
              </span>
            </span>
          )}
        </Fragment>
      ))}
    </span>
  );
}

type RowProps = Omit<ComponentProps<typeof PullRequestRow>, "entry" | "selected">;

/**
 * Two or more layers of one native stack, folded into one row that reads as the stack: the
 * bottom layer's title, the chain of layers, their summed diff and the worst layer's status.
 * Opening it lists every layer, each a full row that opens its review.
 */
export function PullRequestStackGroup({
  entries,
  isSelected,
  rowProps,
}: {
  /** Bottom layer first. */
  entries: ReadonlyArray<EnvironmentPullRequestEntry>;
  isSelected: (entry: EnvironmentPullRequestEntry) => boolean;
  rowProps: (entry: EnvironmentPullRequestEntry) => RowProps;
}) {
  const t = useT();
  const holdsSelection = entries.some(isSelected);
  const [open, setOpen] = useState(holdsSelection);
  const [wasSelected, setWasSelected] = useState(holdsSelection);
  // Opening a layer from somewhere else (its link, the stack menu) shows where it sits.
  if (holdsSelection !== wasSelected) {
    setWasSelected(holdsSelection);
    if (holdsSelection) setOpen(true);
  }

  const bottom = entries[0]!;
  const worst = entries.reduce((a, b) =>
    pullRequestStackLayerRank(b) < pullRequestStackLayerRank(a) ? b : a,
  );
  const additions = entries.reduce((sum, entry) => sum + entry.additions, 0);
  const deletions = entries.reduce((sum, entry) => sum + entry.deletions, 0);
  const updatedAt = entries.reduce<string | null>(
    (latest, entry) =>
      entry.updatedAt && (latest === null || entry.updatedAt > latest) ? entry.updatedAt : latest,
    null,
  );
  const { mine = false, compact = false } = rowProps(bottom);
  const note = pullRequestRowNote(worst, mine);
  const summaryLabel = `Stack of ${entries.length} pull requests from #${bottom.number}`;

  return (
    <div className="flex min-w-0 flex-col">
      <ListItem
        compact={compact}
        buttonProps={{
          "aria-expanded": open,
          "aria-label": summaryLabel,
          onClick: () => setOpen((value) => !value),
        }}
        glyph={<PullRequestStateGlyph state={bottom.state} isDraft={bottom.isDraft} />}
        title={bottom.title}
        note={note === null ? null : t(note.text)}
        noteTone={note?.tone ?? "muted"}
        time={updatedAt}
        action={null}
        meta={
          <>
            <StackChain entries={entries} worst={worst} />
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 shrink-0", STACK_CHEVRON, open && STACK_CHEVRON_OPEN)}
            />
            <span className="shrink-0">
              {bottom.projectTitle}, {entries.length} layers
            </span>
            <Tooltip>
              <TooltipTrigger render={<ListBranch />}>{bottom.headBranch}</TooltipTrigger>
              <TooltipPopup side="top">
                <span className="flex flex-col gap-0.5">
                  <span>{bottom.repository}</span>
                  <span>{bottom.headBranch}</span>
                </span>
              </TooltipPopup>
            </Tooltip>
            {mine || bottom.author === null ? null : (
              <span className="min-w-0 max-w-40 truncate">{bottom.author.login}</span>
            )}
            {additions === 0 && deletions === 0 ? null : (
              <PullRequestDiffStat
                additions={additions}
                deletions={deletions}
                className="shrink-0"
              />
            )}
          </>
        }
      />
      {open ? (
        <div className="flex flex-col ps-7">
          {entries.map((entry) => (
            <PullRequestRow
              key={entry.number}
              {...rowProps(entry)}
              entry={entry}
              selected={isSelected(entry)}
            />
          ))}
        </div>
      ) : (
        // Folded, no layer row is mounted to report it is on screen; these empty markers do, so
        // the summed line count still loads under the date sorts.
        entries.map((entry) => {
          const { statsKey, statsRef } = rowProps(entry);
          return (
            <div
              key={entry.number}
              aria-hidden
              ref={statsRef}
              data-pull-request-stats-key={statsKey}
            />
          );
        })
      )}
    </div>
  );
}
