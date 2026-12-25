import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { useAtomCommand } from "~/state/use-atom-command";
import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@houston-app/contracts";
import { useEffect, useState, type ReactNode, type RefObject } from "react";

import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { pullRequestEnvironment } from "~/state/pullRequests";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { PR_BODY_CLS, PR_DOCK_CLS } from "../ui/pull-request-page-recipes";
import { toastManager } from "../ui/toast";
import { PullRequestGlyph } from "./pullRequestIcons";
import {
  PullRequestMarkdownTextarea,
  pullRequestCompletionScope,
} from "./PullRequestMarkdownTextarea";
import { pullRequestReviewKey } from "./pullRequestReviewStore";
import { useInlineActionConfirm } from "./useInlineActionConfirm";

export function PullRequestCommentForm({
  environmentId,
  active,
  reference,
  detail,
  actionPending,
  textareaRef,
  onCommentAction,
  onCommented,
  onAsk,
  review,
}: {
  environmentId: EnvironmentId;
  /** False while the form stays mounted but hidden; dictation is cancelled then. */
  active: boolean;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  actionPending: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onCommentAction: (
    body: string,
    action: "close" | "reopen",
  ) => Promise<{ readonly commentPosted: boolean }>;
  onCommented: () => void;
  /** Hands what was typed to the thread instead of the host. */
  onAsk?: ((text: string) => void) | undefined;
  /** The review control, at the end of the bar. */
  review: ReactNode;
}) {
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState<"comment" | "close" | "reopen" | null>(null);
  const locked = submitting !== null || actionPending;
  const speech = useTextFieldSpeech({
    environmentId,
    projectId: reference.projectId,
    ownerKey: JSON.stringify(["pr-comment", environmentId, reference]),
    text: body,
    textareaRef,
    onTextChange: setBody,
    disabled: !active || locked,
  });
  const { cancel } = speech;
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- discards a recording when the hidden form can no longer be submitted
  useEffect(() => {
    if (!active) cancel();
  }, [active, cancel]);
  const postComment = useAtomCommand(pullRequestEnvironment.comment, {
    reportFailure: false,
  });
  const inlineConfirm = useInlineActionConfirm(pullRequestReviewKey(reference));
  const followUpAction =
    detail.state === "open" &&
    detail.capabilities.actions.includes("close") &&
    detail.viewerPermissions.actions.includes("close")
      ? ("close" as const)
      : detail.state === "closed" &&
          detail.capabilities.actions.includes("reopen") &&
          detail.viewerPermissions.actions.includes("reopen")
        ? ("reopen" as const)
        : null;

  const submit = async (action: "comment" | "close" | "reopen", text: string) => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || submitting !== null || actionPending) return;
    setSubmitting(action);
    if (action !== "comment") {
      const result = await onCommentAction(trimmed, action);
      if (result.commentPosted) setBody("");
      setSubmitting(null);
      return;
    }
    const result = await postComment({
      environmentId,
      input: {
        ...reference,
        body: trimmed,
      },
    });
    if (result._tag === "Failure") {
      setSubmitting(null);
      toastManager.add({ type: "error", title: "Could not post the comment" });
      return;
    }
    setBody("");
    setSubmitting(null);
    onCommented();
  };

  const submitAfterDictation = (action: "comment" | "close" | "reopen") =>
    speech.submitAfterDictation((text) => void submit(action, text));
  const submitDisabled =
    speech.preparing || (body.trim().length === 0 && !speech.blocksSubmission) || locked;

  return (
    <div className={cn("flex min-w-0 flex-wrap items-end gap-2 py-2 pe-2 ps-4", PR_DOCK_CLS)}>
      <div className={cn("min-w-[12rem] flex-1 self-center", PR_BODY_CLS)}>
        <PullRequestMarkdownTextarea
          ref={textareaRef}
          completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
          // Lock while posting because success clears the draft.
          disabled={locked}
          readOnly={speech.freezesEditor}
          value={body}
          rows={1}
          unstyled
          className="flex max-h-40 w-full [&_textarea]:resize-none"
          placeholder="Comment, or ask the thread to change something"
          aria-label={`Comment on this ${sourceControlClients.get(detail.provider).changeRequest.singular}`}
          onValueChange={setBody}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) submitAfterDictation("comment");
            }
          }}
        />
      </div>
      <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        <TextFieldSpeechControls speech={speech} disabled={locked} />
        {followUpAction === null || body.trim().length === 0 ? null : (
          <Button
            size="sm"
            variant={followUpAction === "close" ? "destructive-outline" : "outline"}
            disabled={submitDisabled}
            {...(followUpAction === "close"
              ? inlineConfirm.props("close", () => submitAfterDictation("close"))
              : { onClick: () => submitAfterDictation("reopen") })}
          >
            {followUpAction === "close" ? (
              <PullRequestGlyph.closed className="size-3.5" />
            ) : (
              <PullRequestGlyph.reopen className="size-3.5" />
            )}
            {followUpAction === "close" ? (
              // The longest label holds the width, so the confirming click lands on the button.
              <span className="inline-grid">
                <span aria-hidden className="invisible col-start-1 row-start-1">
                  Close with comment
                </span>
                <span className="col-start-1 row-start-1">
                  {submitting === "close"
                    ? "Closing..."
                    : inlineConfirm.isArmed("close")
                      ? "Confirm close?"
                      : "Close with comment"}
                </span>
              </span>
            ) : submitting === "reopen" ? (
              "Reopening..."
            ) : (
              "Reopen with comment"
            )}
          </Button>
        )}
        {onAsk && body.trim().length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={locked}
            onClick={() => speech.submitAfterDictation((text) => onAsk(text.trim()))}
          >
            Ask the thread
          </Button>
        ) : null}
        {review}
        <Button
          size="sm"
          variant="outline"
          disabled={submitDisabled}
          onClick={() => submitAfterDictation("comment")}
        >
          {submitting === "comment" ? "Posting..." : "Comment"}
        </Button>
      </div>
    </div>
  );
}
