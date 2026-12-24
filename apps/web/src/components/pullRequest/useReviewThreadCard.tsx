import {
  canEditPullRequestComment,
  canResolvePullRequestThread,
} from "@houston-app/client-runtime/pull-request-editing";
import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestRef,
  PullRequestReviewThread,
  PullRequestThreadCommentsResult,
} from "@houston-app/contracts";
import { useState, type ComponentProps } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../ui/toast";
import {
  pullRequestFindingKey,
  type PullRequestChatSubject,
  type PullRequestFinding,
} from "./pullRequestDetail.logic";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import { ReviewThreadCard } from "./PullRequestReviewAnnotation";

/** A review conversation with its reply, resolve, edit and fix commands wired to the host. */
export function useReviewThreadCard({
  environmentId,
  reference,
  detail,
  pendingFinding,
  fixFindingLabel,
  onFixFinding,
  onAddToChat,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  pendingFinding?: string | null | undefined;
  fixFindingLabel?: string | undefined;
  onFixFinding?: ((finding: PullRequestFinding) => void) | undefined;
  onAddToChat?: ((subject: PullRequestChatSubject) => void) | undefined;
  onRefresh: () => void;
}) {
  const [threadPending, setThreadPending] = useState(false);
  const replyToThread = useAtomCommand(pullRequestEnvironment.replyToThread, {
    reportFailure: false,
  });
  const setThreadResolution = useAtomCommand(pullRequestEnvironment.setThreadResolution, {
    reportFailure: false,
  });
  const updateComment = useAtomCommand(pullRequestEnvironment.updateComment, {
    reportFailure: false,
  });
  const loadThreadComments = useAtomCommand(pullRequestEnvironment.threadComments, {
    reportFailure: false,
  });

  const runThreadCommand = async (
    label: string,
    run: () => Promise<{ readonly _tag: string }>,
  ): Promise<boolean> => {
    if (threadPending) return false;
    setThreadPending(true);
    const result = await run();
    setThreadPending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: label });
      return false;
    }
    onRefresh();
    return true;
  };

  return (
    thread: PullRequestReviewThread,
    options?: Pick<
      ComponentProps<typeof ReviewThreadCard>,
      "defaultExpanded" | "rootAuthorShown" | "className"
    >,
  ) => (
    <ReviewThreadCard
      // Host thread ids can collide across pull requests.
      key={`${reference.projectId}#${reference.number}:${thread.id}`}
      {...options}
      thread={thread}
      workspaceRoot={detail.workspaceRoot}
      canReply={detail.capabilities.review.reply}
      canResolve={detail.capabilities.review.resolve && canResolvePullRequestThread(detail, thread)}
      canReact={detail.capabilities.reactions === true}
      environmentId={environmentId}
      reference={reference}
      completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
      pending={threadPending}
      fixPending={pendingFinding === pullRequestFindingKey({ kind: "thread", thread })}
      {...(fixFindingLabel === undefined ? {} : { fixLabel: fixFindingLabel })}
      {...(onFixFinding ? { onFix: () => onFixFinding({ kind: "thread", thread }) } : {})}
      {...(onAddToChat
        ? { onAddToChat: (loaded) => onAddToChat({ kind: "thread", thread: loaded }) }
        : {})}
      onLoadMore={async (cursor): Promise<PullRequestThreadCommentsResult | null> => {
        const result = await loadThreadComments({
          environmentId,
          input: { ...reference, threadId: thread.id, cursor },
        });
        if (result._tag === "Failure") {
          toastManager.add({ type: "error", title: "More comments could not be loaded" });
          return null;
        }
        return result.value;
      }}
      onReply={(body) =>
        runThreadCommand("Reply could not be posted", () =>
          replyToThread({ environmentId, input: { ...reference, threadId: thread.id, body } }),
        )
      }
      canEditComment={(comment) =>
        canEditPullRequestComment(detail, {
          author: comment.author,
          kind: "review-comment",
          canEdit: comment.canEdit,
        })
      }
      onEditComment={(commentId, body) =>
        runThreadCommand("The comment could not be saved", () =>
          updateComment({
            environmentId,
            input: { ...reference, commentId, kind: "review-comment", body },
          }),
        )
      }
      onToggleResolved={() =>
        void runThreadCommand("The conversation could not be updated", () =>
          setThreadResolution({
            environmentId,
            input: { ...reference, threadId: thread.id, resolved: !thread.isResolved },
          }),
        )
      }
      onReacted={onRefresh}
    />
  );
}
