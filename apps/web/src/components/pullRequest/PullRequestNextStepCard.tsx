import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@houston-app/contracts";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  MessageSquareTextIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";
import { RelativeTime } from "~/components/RelativeTime";

import { checksLine } from "../chat/ThreadDetailsDelivery";
import { ThreadDetailsGroup } from "../chat/ThreadDetailsSection";
import {
  PR_APPROVED_CLS,
  PR_CHANGES_CLS,
  PR_MUTED_CLS,
  PR_TAB_BAD_CLS,
  PR_TAB_OK_CLS,
  PR_TAB_PENDING_CLS,
  PR_META_MONO_CLS,
  PR_WRAP_CLS,
} from "../ui/pull-request-page-recipes";
import {
  DELIVERY_LINE_CLS,
  DELIVERY_TITLE_CLS,
  DETAILS_CARD_INLINE_CLS,
} from "../ui/thread-details-recipes";
import {
  ThreadDetailsRow,
  ThreadDetailsRowButton,
  ThreadDetailsRowContent,
  ThreadDetailsRowDiffCount,
} from "../ui/thread-details-row";
import { PullRequestChangeBreakdownStat } from "./PullRequestChangeBreakdownStat";
import { PullRequestGlyph } from "./pullRequestIcons";
import type { PullRequestNextStepKind } from "./pullRequestNextStep.logic";
import {
  PullRequestActorLabel,
  PullRequestLabelChip,
  PullRequestStateGlyph,
} from "./pullRequestPresentation";
import type { PullRequestReadiness } from "./pullRequestReadiness.logic";
import { PullRequestLabelPicker } from "./PullRequestLabelPicker";
import { PullRequestReviewerPicker } from "./PullRequestReviewerPicker";

export function PullRequestNextStepStatus({
  compact = false,
  kind,
  detail,
  readiness,
  approvalsRequired,
}: {
  /** Icon and headline only, for a row that has no room for the reason. */
  compact?: boolean;
  kind: PullRequestNextStepKind;
  detail: PullRequestDetailView;
  readiness: PullRequestReadiness;
  approvalsRequired: number;
}) {
  const t = useT();
  const checks = checksLine(detail.checks, t);
  const failed = detail.checks.filter(
    (check) => check.status === "failure" || check.status === "cancelled",
  );
  const running = detail.checks.filter((check) => check.status === "pending");
  const approvers = readiness.reviewerEntries.flatMap((entry) =>
    entry.outcome === "approved" && !entry.stale ? [entry.actor?.login ?? "ghost"] : [],
  );
  const requesters = readiness.reviewerEntries.flatMap((entry) =>
    entry.outcome === "changes-requested" && !entry.stale ? [entry.actor?.login ?? "ghost"] : [],
  );
  const facts = [
    detail.checks.length > 0 ? checks.text : null,
    approvers.length > 0 ? `approved by ${approvers.join(", ")}` : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  const finishedAt = detail.state === "merged" ? detail.mergedAt : detail.closedAt;

  let icon: ReactNode = <CircleCheckIcon aria-hidden className={PR_TAB_OK_CLS} />;
  let title: string;
  let line: ReactNode = facts;
  switch (kind) {
    case "merged":
    case "closed":
      icon = <PullRequestStateGlyph state={detail.state} isDraft={false} />;
      title = kind === "merged" ? "Merged" : "Closed";
      line = (
        <span>
          {kind === "merged" ? `Merged into ${detail.baseBranch}` : "Closed without merging"}
          {finishedAt ? (
            <>
              {" "}
              <RelativeTime timestamp={finishedAt} />
            </>
          ) : null}
        </span>
      );
      break;
    case "conflicts":
      icon = <PullRequestGlyph.conflicting aria-hidden className={PR_TAB_BAD_CLS} />;
      title = `Conflicts with ${detail.baseBranch}`;
      break;
    case "stale-checks":
      icon = <CircleDashedIcon aria-hidden className={PR_TAB_PENDING_CLS} />;
      title = "Check details are out of date";
      line = null;
      break;
    case "approval-needed":
      icon = <CircleDashedIcon aria-hidden className={PR_TAB_PENDING_CLS} />;
      title = "Workflows await approval";
      line = `${approvalsRequired} workflow ${approvalsRequired === 1 ? "run" : "runs"} to approve`;
      break;
    case "failing":
      icon = <CircleXIcon aria-hidden className={PR_TAB_BAD_CLS} />;
      title = `${failed.length} of ${detail.checks.length} ${detail.checks.length === 1 ? "check" : "checks"} ${failed.length === 1 ? "fails" : "fail"}`;
      line = failed[0]?.name ?? null;
      break;
    case "changes-requested":
      icon = <CircleXIcon aria-hidden className={PR_TAB_BAD_CLS} />;
      title = "Changes requested";
      line = `by ${requesters.join(", ")}`;
      break;
    case "draft":
      icon = <PullRequestGlyph.draft aria-hidden />;
      title = "Draft";
      break;
    case "queued":
      icon = <PullRequestGlyph.merged aria-hidden />;
      title = "In the merge queue";
      break;
    case "running":
      icon = <CircleDashedIcon aria-hidden className={PR_TAB_PENDING_CLS} />;
      title = `${running.length} of ${detail.checks.length} checks running`;
      line = approvers.length > 0 ? `approved by ${approvers.join(", ")}` : null;
      break;
    case "ready":
      title = "Ready to merge";
      break;
    case "open":
      icon = <CircleDashedIcon aria-hidden />;
      title =
        detail.mergeability === "unknown"
          ? "Checking for conflicts"
          : approvers.length === 0 && readiness.reviewerEntries.length > 0
            ? "Waiting on reviews"
            : "Open";
      break;
  }

  return (
    <div className="flex items-start gap-2" data-pull-request-next-step={kind}>
      <span className="mt-0.5 flex shrink-0 [&_svg]:size-4">{icon}</span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className={cn("min-w-0", PR_WRAP_CLS, DELIVERY_TITLE_CLS)}>{title}</span>
        {line && !compact ? <span className={DELIVERY_LINE_CLS}>{line}</span> : null}
      </div>
    </div>
  );
}

/** The reviewers, linked thread, checkout, labels and stack: the card's rows past its first two. */
export function PullRequestNextStepRows({
  environmentId,
  reference,
  detail,
  readiness,
  linkedThread,
  checkout,
  stack,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  readiness: PullRequestReadiness;
  linkedThread: ReactNode;
  checkout: ReactNode;
  stack: ReactNode;
}) {
  const canPickReviewer =
    detail.capabilities.reviewers.request && detail.capabilities.reviewers.listCandidates;
  const showsReviewers = readiness.reviewerEntries.length > 0 || canPickReviewer;
  const showsLabels = detail.labels.length > 0 || detail.capabilities.labels === true;
  return (
    <>
      {showsReviewers ? (
        <ThreadDetailsGroup>
          {readiness.reviewerEntries.map((entry) => {
            const verdict =
              entry.outcome === "approved"
                ? "Approved"
                : entry.outcome === "changes-requested"
                  ? "Requested changes"
                  : "Waiting";
            const verdictTone = entry.stale
              ? PR_MUTED_CLS
              : entry.outcome === "approved"
                ? PR_APPROVED_CLS
                : PR_CHANGES_CLS;
            return (
              <ThreadDetailsRow key={entry.key}>
                <ThreadDetailsRowContent
                  icon={
                    <PullRequestActorLabel actor={entry.actor} tooltip={false} variant="avatar" />
                  }
                  label={entry.actor?.login ?? "ghost"}
                  right={
                    entry.outcome === null ? (
                      verdict
                    ) : (
                      <span
                        role="img"
                        aria-label={entry.stale ? `${verdict} before the latest commits` : verdict}
                        className={cn("flex", verdictTone)}
                      >
                        {entry.outcome === "approved" ? (
                          <CheckIcon aria-hidden className="size-3.5" />
                        ) : (
                          <XIcon aria-hidden className="size-3.5" />
                        )}
                      </span>
                    )
                  }
                />
              </ThreadDetailsRow>
            );
          })}
          {canPickReviewer ? (
            <PullRequestReviewerPicker
              row="Add reviewer"
              searchable={detail.capabilities.reviewers.searchCandidates === true}
              environmentId={environmentId}
              reference={reference}
              allowed={detail.viewerPermissions.requestReviewers}
            />
          ) : null}
          {detail.commentsTruncated ? (
            <p className={cn("px-2 py-1", PR_MUTED_CLS)}>
              Only the recent conversation was read, so older reviews may be missing here.
            </p>
          ) : null}
        </ThreadDetailsGroup>
      ) : null}
      {linkedThread || checkout || showsLabels || stack ? (
        <ThreadDetailsGroup>
          {linkedThread}
          {checkout}
          {stack ? <div className="flex flex-wrap items-center gap-1.5 px-2">{stack}</div> : null}
          {showsLabels && detail.labels.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1 px-2 py-1">
              {detail.labels.map((label) => (
                <PullRequestLabelChip
                  key={label.name}
                  label={label}
                  size="default"
                  className="max-w-48"
                />
              ))}
            </div>
          ) : null}
          {detail.capabilities.labels === true ? (
            <PullRequestLabelPicker
              row="Add label"
              environmentId={environmentId}
              reference={reference}
              allowed={detail.viewerPermissions.labels !== false}
            />
          ) : null}
        </ThreadDetailsGroup>
      ) : null}
    </>
  );
}

/** What is left before this merges, and the one button for the next step. */
export function PullRequestNextStepCard({
  environmentId,
  reference,
  detail,
  readiness,
  kind,
  approvalsRequired,
  primary,
  menu,
  onOpenComments,
  onOpenFiles,
  rows,
  className,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  readiness: PullRequestReadiness;
  kind: PullRequestNextStepKind;
  approvalsRequired: number;
  /** Null when nothing is left to do; the menu then sits beside the headline. */
  primary: ReactNode;
  menu: ReactNode;
  onOpenComments: () => void;
  onOpenFiles: () => void;
  /** Absent where the pane is too narrow for more than the next step. */
  rows: ReactNode;
  className?: string;
}) {
  const openComments = readiness.unresolvedThreads.length;
  return (
    <aside
      aria-label="What's left"
      className={cn(
        DETAILS_CARD_INLINE_CLS,
        "flex h-fit flex-col gap-2.5 px-1.5 py-2.5",
        className,
      )}
    >
      <div className="flex flex-col gap-2.5 px-2">
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <PullRequestNextStepStatus
              kind={kind}
              detail={detail}
              readiness={readiness}
              approvalsRequired={approvalsRequired}
            />
          </div>
          {primary === null ? menu : null}
        </div>
        {primary === null ? null : (
          <div className="flex items-center gap-1.5">
            <div className="flex min-w-0 flex-1 gap-1.5">{primary}</div>
            {menu}
          </div>
        )}
      </div>
      <ThreadDetailsGroup>
        {openComments > 0 ? (
          <ThreadDetailsRowButton onClick={onOpenComments}>
            <ThreadDetailsRowContent
              icon={<MessageSquareTextIcon aria-hidden className={PR_TAB_PENDING_CLS} />}
              label={`${openComments.toLocaleString()} open ${openComments === 1 ? "comment" : "comments"}`}
              right={<ChevronRightIcon aria-hidden className="size-3.5" />}
            />
          </ThreadDetailsRowButton>
        ) : null}
        {detail.capabilities.diff ? (
          <ThreadDetailsRowButton onClick={onOpenFiles}>
            <ThreadDetailsRowContent
              icon={<PullRequestGlyph.pullRequest aria-hidden />}
              label={`${detail.changedFiles.toLocaleString()} ${detail.changedFiles === 1 ? "file" : "files"}`}
              right={
                <PullRequestChangeBreakdownStat
                  environmentId={environmentId}
                  reference={reference}
                  additions={detail.additions}
                  deletions={detail.deletions}
                  className={cn("shrink-0", PR_META_MONO_CLS)}
                  eager
                />
              }
            />
          </ThreadDetailsRowButton>
        ) : (
          <ThreadDetailsRow>
            <ThreadDetailsRowContent
              icon={<PullRequestGlyph.pullRequest aria-hidden />}
              label={`${detail.changedFiles.toLocaleString()} ${detail.changedFiles === 1 ? "file" : "files"}`}
              right={
                <ThreadDetailsRowDiffCount
                  insertions={detail.additions}
                  deletions={detail.deletions}
                />
              }
            />
          </ThreadDetailsRow>
        )}
      </ThreadDetailsGroup>
      {rows}
    </aside>
  );
}
