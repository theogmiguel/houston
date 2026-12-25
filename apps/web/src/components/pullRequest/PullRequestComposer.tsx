import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@houston-app/contracts";
import { ChevronDownIcon, Trash2Icon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { PR_DOCK_CLS } from "../ui/pull-request-page-recipes";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { PullRequestCommentForm } from "./PullRequestCommentForm";
import { PullRequestReviewForm } from "./PullRequestReviewForm";
import {
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

export function PullRequestComposer({
  environmentId,
  reference,
  detail,
  actionPending,
  onCommentAction,
  onCommented,
  onReviewSubmitted,
  openReviewRequest,
  onAsk,
  active,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  actionPending: boolean;
  onCommentAction: (
    body: string,
    action: "close" | "reopen",
  ) => Promise<{ readonly commentPosted: boolean }>;
  onCommented: () => void;
  onReviewSubmitted: () => void;
  openReviewRequest?: number | undefined;
  onAsk?: ((text: string) => void) | undefined;
  /** False while another tab hides the bar; dictation is cancelled then. */
  active: boolean;
}) {
  const term = sourceControlClients.get(detail.provider).changeRequest.singular;
  const [open, setOpen] = useState(false);
  const [reviewPending, setReviewPending] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const reviewRef = useRef<HTMLTextAreaElement>(null);
  const pendingComments = usePendingReviewComments(reference);
  const clearComments = usePullRequestReviewStore((store) => store.clear);
  const reviewKey = pullRequestReviewKey(reference);
  const [answeredOpenRequest, setAnsweredOpenRequest] = useState(openReviewRequest);
  if (openReviewRequest !== answeredOpenRequest) {
    setAnsweredOpenRequest(openReviewRequest);
    setOpen(true);
  }

  const canComment = detail.capabilities.comment && detail.viewerPermissions.comment;
  const verdicts = detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewerPermissions.verdicts.includes(verdict),
  );
  if (!canComment && verdicts.length === 0) return null;

  const review =
    verdicts.length === 0 ? null : (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
          {pendingComments.length > 0 ? `Review (${pendingComments.length})` : "Review"}
          <ChevronDownIcon aria-hidden />
        </PopoverTrigger>
        {/* Kept mounted to preserve the draft and the submit guard across dismissal. */}
        <PopoverPopup
          keepMounted
          side="top"
          align="end"
          sideOffset={8}
          width="lg"
          initialFocus={reviewRef}
          aria-label={`Review ${term}`}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <PopoverTitle>{`Review ${term}`}</PopoverTitle>
            <div className="flex items-center gap-1">
              {pendingComments.length > 0 ? (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Discard pending line comments"
                  title="Discard pending line comments"
                  disabled={reviewPending}
                  onClick={() => clearComments(reviewKey)}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              ) : null}
              <PopoverClose
                render={<Button size="icon-xs" variant="ghost" />}
                aria-label="Close review"
              >
                <XIcon className="size-3.5" />
              </PopoverClose>
            </div>
          </div>
          <PullRequestReviewForm
            active={open}
            environmentId={environmentId}
            reference={reference}
            completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
            term={term}
            verdicts={verdicts}
            requestChangesSummaryRequired={sourceControlClients
              .get(detail.provider)
              .reviewSummaryRequired("request-changes")}
            textareaRef={reviewRef}
            pending={reviewPending}
            onPendingChange={setReviewPending}
            onSubmitted={() => {
              setOpen(false);
              onReviewSubmitted();
            }}
          />
        </PopoverPopup>
      </Popover>
    );

  if (!canComment) {
    return <div className={cn("flex items-center justify-end p-2", PR_DOCK_CLS)}>{review}</div>;
  }
  return (
    <PullRequestCommentForm
      environmentId={environmentId}
      active={active}
      reference={reference}
      detail={detail}
      actionPending={actionPending}
      textareaRef={commentRef}
      onCommentAction={onCommentAction}
      onCommented={onCommented}
      onAsk={onAsk}
      review={review}
    />
  );
}
