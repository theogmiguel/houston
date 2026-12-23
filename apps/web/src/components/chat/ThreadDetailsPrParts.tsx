import { capitalizeTerm } from "@houston-app/client-runtime/source-control-clients";
import { EyeIcon, EyeOffIcon, FileDiffIcon, GitBranchIcon, TriangleAlertIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import type { EnvironmentId } from "@houston-app/contracts";

import { cn } from "~/lib/utils";

import { describePullRequestChecks } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestChangeBreakdownRows } from "../pullRequest/PullRequestChangeBreakdownStat";
import {
  PullRequestCheckStatusIcon,
  PullRequestDiffStat,
  resolvePullRequestState,
} from "../pullRequest/pullRequestPresentation";
import type { PrStatusIndicator } from "../ThreadStatusIndicators";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { READINESS_MUTED, READINESS_UNREADABLE_LINK } from "../ui/pull-request-readiness-recipes";
import {
  DELIVERY_FACTS_CLS,
  PR_TOOLTIP_CONFLICT_CLS,
  PR_TOOLTIP_FACT_CLS,
  PR_TOOLTIP_FACTS_CLS,
  PR_TOOLTIP_HEAD_CLS,
  PR_TOOLTIP_ICON_CLS,
  PR_TOOLTIP_NUMBER_CLS,
  PR_TOOLTIP_CARD_CLS,
  PR_TOOLTIP_TITLE_CLS,
  PR_WATCH_HOVER_ICON_CLS,
  PR_WATCH_REST_ICON_CLS,
} from "../ui/thread-details-recipes";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import type { useThreadDetailsPr } from "./useThreadDetailsPr";

type PrModel = ReturnType<typeof useThreadDetailsPr>;

export function ThreadDetailsPrTooltip({
  environmentId,
  model,
  number,
  status,
}: {
  environmentId: EnvironmentId;
  model: PrModel;
  number: number;
  status: PrStatusIndicator | null;
}) {
  const { detail, terminology, checksState, conflicting, reference } = model;
  const statePresentation =
    detail === null
      ? null
      : resolvePullRequestState({ state: detail.state, isDraft: detail.isDraft });
  return detail === null || statePresentation === null ? (
    <TooltipPopup side="top">
      {status?.tooltip ?? `${capitalizeTerm(terminology.singular)} #${number}`}
    </TooltipPopup>
  ) : (
    <TooltipPopup side="top" align="start" sideOffset={4} variant="glass" className="max-w-80">
      <div className={PR_TOOLTIP_CARD_CLS}>
        <div className={PR_TOOLTIP_HEAD_CLS}>
          <span className={PR_TOOLTIP_TITLE_CLS}>{detail.title}</span>
          <span className={PR_TOOLTIP_NUMBER_CLS}>#{detail.number}</span>
        </div>
        <div className={PR_TOOLTIP_FACTS_CLS}>
          <div className="flex min-w-0 items-center gap-2">
            <statePresentation.Icon
              aria-hidden
              className={cn("size-3 shrink-0", statePresentation.toneClassName)}
            />
            <div className={PR_TOOLTIP_FACT_CLS}>{statePresentation.label}</div>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <GitBranchIcon className={PR_TOOLTIP_ICON_CLS} />
            <div className={PR_TOOLTIP_FACT_CLS}>
              {detail.baseBranch} ← {detail.headBranch}
            </div>
          </div>
          {detail.state === "open" && checksState !== "none" ? (
            <div className="flex min-w-0 items-center gap-2">
              <PullRequestCheckStatusIcon
                status={
                  checksState === "failing"
                    ? "failure"
                    : checksState === "pending"
                      ? "pending"
                      : "success"
                }
              />
              <div className={PR_TOOLTIP_FACT_CLS}>{describePullRequestChecks(detail.checks)}</div>
            </div>
          ) : null}
          {detail.isDraft && conflicting ? (
            <div className={PR_TOOLTIP_CONFLICT_CLS}>
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
              <div className={cn("flex-1", DELIVERY_FACTS_CLS)}>
                Merge conflicts with {detail.baseBranch}
              </div>
            </div>
          ) : null}
          <div className="flex min-w-0 items-center gap-2">
            <FileDiffIcon className={PR_TOOLTIP_ICON_CLS} />
            <div className={cn("flex items-baseline gap-1", PR_TOOLTIP_FACT_CLS)}>
              {detail.changedFiles.toLocaleString()} {detail.changedFiles === 1 ? "file" : "files"}
              <PullRequestDiffStat additions={detail.additions} deletions={detail.deletions} />
            </div>
          </div>
          {reference !== null && (detail.additions > 0 || detail.deletions > 0) ? (
            <PullRequestChangeBreakdownRows
              environmentId={environmentId}
              reference={reference}
              className={cn("pl-5", PR_TOOLTIP_FACT_CLS)}
            />
          ) : null}
        </div>
      </div>
    </TooltipPopup>
  );
}

export function ThreadDetailsPrWatchControl({
  number,
  onStopWatching,
  part,
}: {
  number: number;
  onStopWatching: () => void;
  part: "secondary" | "icon";
}) {
  const size = part === "icon" ? "size-3.5" : "size-4";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ThreadDetailsControl
            type="button"
            variant="ghost"
            size="sm"
            part={part}
            aria-label={`Stop watching #${number}`}
            onClick={onStopWatching}
          />
        }
      >
        <EyeIcon aria-hidden className={cn(size, PR_WATCH_REST_ICON_CLS)} />
        <EyeOffIcon aria-hidden className={cn(size, PR_WATCH_HOVER_ICON_CLS)} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        Watching: the agent wakes when checks finish, someone comments, or the branch conflicts.
        Click to stop.
      </TooltipPopup>
    </Tooltip>
  );
}

export function ThreadDetailsPrUnreadable({
  requirement,
  className = "px-2 pb-0.5",
}: {
  requirement: string;
  className?: string;
}) {
  return (
    <p
      data-thread-details-pr-unreadable=""
      className={`flex min-w-0 items-start gap-1.5 ${className} ${READINESS_MUTED}`}
    >
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 flex-1">{requirement}</span>
      <Link to="/settings/source-control" className={`shrink-0 ${READINESS_UNREADABLE_LINK}`}>
        Settings
      </Link>
    </p>
  );
}

export function ThreadDetailsMergeDialog({ model, number }: { model: PrModel; number: number }) {
  const { confirmingMerge, setConfirmingMerge, terminology, mergeMethod, actionPending, perform } =
    model;
  if (model.rowAction !== "merge") return null;
  return (
    <AlertDialog open={confirmingMerge} onOpenChange={(open) => setConfirmingMerge(open)}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Merge {terminology.singular}?</AlertDialogTitle>
          <AlertDialogDescription>
            This merges #{number} using {mergeMethod}.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
            Cancel
          </AlertDialogClose>
          <Button
            size="sm"
            disabled={actionPending}
            onClick={() => {
              setConfirmingMerge(false);
              void perform("merge", mergeMethod);
            }}
          >
            Merge
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
