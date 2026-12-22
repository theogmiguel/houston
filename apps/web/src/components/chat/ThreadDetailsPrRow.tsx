import type { EnvironmentProject } from "@houston-app/client-runtime/state/shell";
import type { EnvironmentId, PullRequestRef } from "@houston-app/contracts";
import { ArrowUpRightIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { cn } from "~/lib/utils";

import { PullRequestChecksPopover } from "../pullRequest/PullRequestChecksPopover";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import type { PrStatusIndicator, ThreadPr } from "../ThreadStatusIndicators";
import { ThreadDetailsRow } from "../ui/thread-details-row";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  ThreadDetailsMergeDialog,
  ThreadDetailsPrTooltip,
  ThreadDetailsPrUnreadable,
  ThreadDetailsPrWatchControl,
} from "./ThreadDetailsPrParts";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";
import { useThreadDetailsPr } from "./useThreadDetailsPr";

export function ThreadDetailsPrRow({
  environmentId,
  pr,
  number,
  reference: linkedReference,
  status,
  project,
  label,
  openAriaLabel,
  onOpen,
  onActed,
  onStopWatching,
}: {
  environmentId: EnvironmentId;
  pr: ThreadPr;
  number: number;
  reference?: Pick<PullRequestRef, "host" | "repository" | "number"> | null;
  status: PrStatusIndicator | null;
  project: EnvironmentProject | null;
  label: string;
  openAriaLabel: string;
  onOpen: (event: ReactMouseEvent<HTMLElement>) => void;
  onActed?: () => void;
  onStopWatching?: (() => void) | undefined;
}) {
  const model = useThreadDetailsPr({
    environmentId,
    pr,
    number,
    reference: linkedReference,
    project,
    onActed,
  });
  const {
    detail,
    terminology,
    rowAction,
    handoff,
    actionPending,
    perform,
    mergeMethod,
    setConfirmingMerge,
    checksRollup,
    conflicting,
    startResolveConflicts,
    startFixChecks,
    unreadableRequirement,
  } = model;

  const trailingAction =
    rowAction === "resolve"
      ? {
          label: "Resolve",
          pendingLabel: "Preparing...",
          pending: handoff === "conflicts",
          destructive: true,
          suffix: <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />,
          tooltip: "Check the branch out and resolve the conflicts in a new thread",
          onClick: startResolveConflicts,
        }
      : rowAction === "ready"
        ? {
            label: "Ready",
            pendingLabel: "Marking...",
            pending: actionPending,
            destructive: false,
            suffix: null,
            tooltip: `Mark this ${terminology.singular} as ready for review`,
            onClick: () => void perform("ready"),
          }
        : rowAction === "fix"
          ? {
              label: "Fix",
              pendingLabel: "Preparing...",
              pending: handoff === "findings",
              destructive: true,
              suffix: <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />,
              tooltip: "Fix the failing checks in a new thread",
              onClick: startFixChecks,
            }
          : rowAction === "merge"
            ? {
                label: "Merge",
                pendingLabel: "Merging...",
                pending: actionPending,
                destructive: false,
                suffix: null,
                tooltip: `Merge this ${terminology.singular} (${mergeMethod})`,
                onClick: () => setConfirmingMerge(true),
              }
            : null;

  const watching =
    onStopWatching !== undefined && (detail?.state ?? pr?.state ?? "open") === "open";

  const showChecks = detail !== null && checksRollup !== null && !conflicting && !detail.isDraft;

  const rowLabel = detail === null ? label : `#${number} ${detail.title}`;
  return (
    <>
      <ThreadDetailsRow>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="min-w-0 cursor-pointer truncate text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                aria-label={openAriaLabel}
                onClick={onOpen}
                onAuxClick={onOpen}
              />
            }
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <PullRequestGlyph.pullRequest
                aria-hidden
                className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "me-0.5")}
              />
              <span className="block truncate">{rowLabel}</span>
            </span>
          </TooltipTrigger>
          <ThreadDetailsPrTooltip
            environmentId={environmentId}
            model={model}
            number={number}
            status={status}
          />
        </Tooltip>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {showChecks && checksRollup !== null ? (
            <PullRequestChecksPopover
              checksState={checksRollup}
              checks={detail.checks}
              variant="count"
              render={<ThreadDetailsControl part="meta" />}
            />
          ) : null}
          {watching ? (
            <ThreadDetailsPrWatchControl
              number={number}
              onStopWatching={onStopWatching}
              part="icon"
            />
          ) : null}
          {trailingAction ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    type="button"
                    variant="ghost"
                    size="sm"
                    part="meta"
                    tone={trailingAction.destructive ? "destructive" : "primary"}
                    disabled={actionPending || handoff !== null}
                    onClick={trailingAction.onClick}
                  />
                }
              >
                {trailingAction.pending ? trailingAction.pendingLabel : trailingAction.label}
                {trailingAction.suffix}
              </TooltipTrigger>
              <TooltipPopup side="top">{trailingAction.tooltip}</TooltipPopup>
            </Tooltip>
          ) : null}
        </span>
      </ThreadDetailsRow>
      {unreadableRequirement === null ? null : (
        <ThreadDetailsPrUnreadable requirement={unreadableRequirement} />
      )}
      <ThreadDetailsMergeDialog model={model} number={number} />
    </>
  );
}
