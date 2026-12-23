import {
  canEditPullRequestChangeRequest,
  canEditPullRequestComment,
  descriptionDraftInForce,
  settleDescriptionSave,
  startDescriptionSave,
  type DescriptionDraft,
} from "@houston-app/client-runtime/pull-request-editing";
import {
  capitalizeTerm,
  sourceControlClients,
} from "@houston-app/client-runtime/source-control-clients";
import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  PullRequestComment,
  PullRequestDetailView,
  PullRequestRef,
  PullRequestReviewThread,
  ScopedThreadRef,
} from "@houston-app/contracts";
import { setMarkdownTaskChecked } from "@houston-app/shared/markdownTaskList";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitCommitHorizontalIcon,
  MessageSquarePlusIcon,
  UserPlusIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  PR_ACTIVITY_ROW_LAYOUT,
  PullRequestActivityRowButton,
  PullRequestAuthorButton,
} from "../ui/pull-request-page-buttons";
import { Button } from "../ui/button";
import {
  PR_ACTIVITY_LINE_CLS,
  PR_ACTIVITY_META_CLS,
  PR_ACTIVITY_STRONG_CLS,
  PR_APPROVED_CLS,
  PR_BODY_CLS,
  PR_CHANGES_CLS,
  PR_HAIRLINE_CLS,
  PR_MUTED_CLS,
  PR_ROW_ACTIONS_CLS,
  PR_THREAD_PATH_CLS,
  PR_WARNING_CLS,
  PR_GROUP_CLS,
  PR_WHO_CLS,
  PR_META_MONO_CLS,
} from "../ui/pull-request-page-recipes";
import { ReadOnlyNotice } from "../ui/read-only-notice";
import { ThreadDetailsRowDiffCount } from "../ui/thread-details-row";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  pullRequestActivity,
  type PullRequestActivityRow,
  type PullRequestConversationFilter,
} from "./pullRequestConversation.logic";
import {
  isPullRequestVerdictStale,
  newestPullRequestCommitAt,
  pullRequestFindingKey,
  pullRequestReviewOutcome,
  visibleBody,
  type PullRequestChatSubject,
  type PullRequestFinding,
  type PullRequestTimelineEvent,
} from "./pullRequestDetail.logic";
import { PullRequestActivityUnavailableState } from "./PullRequestActivityUnavailableState";
import { PullRequestCommentBody } from "./PullRequestCommentBody";
import { PullRequestEditButton } from "./PullRequestEditButton";
import { PullRequestConversationGhost } from "./PullRequestGhosts";
import { PullRequestChecksGlyph, PullRequestGlyph } from "./pullRequestIcons";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestMarkdownEditor } from "./PullRequestMarkdownEditor";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import { PullRequestMoreReplies } from "./PullRequestMoreReplies";
import { PullRequestActorAvatar } from "./pullRequestPresentation";
import { PullRequestReactionBar } from "./PullRequestReactions";
import { useReviewThreadCard } from "./useReviewThreadCard";

// Enough to read back a busy day without mounting a long-lived pull request's whole history.
export const PULL_REQUEST_ACTIVITY_PAGE = 50;

function Description({
  environmentId,
  reference,
  detail,
  threadRef,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  threadRef: ScopedThreadRef | null;
  onRefresh: () => void;
}) {
  const terminology = sourceControlClients.get(detail.provider).changeRequest;
  const update = useAtomCommand(pullRequestEnvironment.update, { reportFailure: false });
  const canUpdate = useAtomValue(pullRequestEnvironment.update.permissionAtom(environmentId));
  const canEdit = canUpdate && canEditPullRequestChangeRequest(detail);
  // The editor keeps the body it opened from, so a failed save cannot reset what was typed.
  const [bodyScope, setBodyScope] = useState<{
    readonly url: string;
    readonly body: string;
  } | null>(null);
  const [draft, setDraft] = useState<DescriptionDraft | null>(null);
  const draftKept = descriptionDraftInForce(draft, detail.url, detail.observedAt);
  if (draftKept !== draft) setDraft(draftKept);
  const description = draftKept?.body ?? detail.body;
  const saving = (draftKept?.saves ?? 0) > 0;
  const savesRunning = useRef(0);

  // Checkbox ticks and the editor share one draft, so each starts from the other's latest body.
  const save = async (body: string) => {
    const key = detail.url;
    setDraft((current) => startDescriptionSave(current, detail, body));
    savesRunning.current += 1;
    const result = await update({ environmentId, input: { ...reference, body } });
    savesRunning.current -= 1;
    const saved = result._tag === "Success";
    setDraft((current) => settleDescriptionSave(current, key, saved));
    if (!saved) toastManager.add({ type: "error", title: "Could not save the description" });
    if (savesRunning.current === 0) onRefresh();
    return saved;
  };
  const saveFromEditor = async (body: string) => {
    if (saving) return;
    if (await save(body)) setBodyScope(null);
  };
  const toggleTask = ({ markerOffset, checked }: { markerOffset: number; checked: boolean }) => {
    const body = setMarkdownTaskChecked(description, markerOffset, checked);
    if (body !== description) void save(body);
  };

  if (bodyScope?.url === detail.url) {
    return (
      <PullRequestMarkdownEditor
        allowEmpty
        value={bodyScope.body}
        cwd={detail.workspaceRoot}
        environmentId={environmentId}
        completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
        threadRef={threadRef}
        label={`${capitalizeTerm(terminology.singular)} description`}
        placeholder={`Describe this ${terminology.singular}`}
        saving={saving}
        onSave={(body) => void saveFromEditor(body)}
        onCancel={() => setBodyScope(null)}
      />
    );
  }
  return (
    <section
      aria-label="Description"
      className={cn("flex min-w-0 items-start gap-1", PR_GROUP_CLS)}
    >
      <PullRequestMarkdown
        className="min-w-0 flex-1"
        text={description.trim().length > 0 ? description : "_No description provided._"}
        cwd={detail.workspaceRoot}
        environmentId={environmentId}
        threadRef={threadRef}
        onTaskListChange={canEdit ? toggleTask : undefined}
      />
      {canEdit ? (
        <PullRequestEditButton
          aria-label="Edit description"
          onClick={() => setBodyScope({ url: detail.url, body: description })}
        />
      ) : null}
    </section>
  );
}

function openOnHost(url: string) {
  const api = readLocalApi();
  if (!api) return;
  void api.shell.openExternal(url).catch((error: unknown) => {
    console.error(error);
    toastManager.add({ type: "error", title: "Unable to open the link" });
  });
}

function Age({ at }: { at: string }) {
  return (
    <span className={cn("shrink-0", PR_ACTIVITY_META_CLS)}>
      <RelativeTime timestamp={at} />
    </span>
  );
}

function CommitRow({
  event,
  onOpenCommit,
}: {
  event: PullRequestTimelineEvent;
  onOpenCommit: ((oid: string) => void) | null;
}) {
  const content = (
    <>
      <span className="grid w-5 shrink-0 place-items-center">
        <GitCommitHorizontalIcon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">{event.body ?? event.title}</span>
      <span className={cn("flex shrink-0 items-center gap-3", PR_ACTIVITY_META_CLS)}>
        {event.checks ? (
          <span
            role="img"
            className="flex items-center"
            aria-label={`Checks: ${event.checks.passed} of ${event.checks.total} passed`}
          >
            <PullRequestChecksGlyph state={event.checks.state} />
          </span>
        ) : null}
        {event.additions !== null && event.deletions !== null ? (
          <span className="flex @max-[30rem]/pr-page:hidden">
            <ThreadDetailsRowDiffCount insertions={event.additions} deletions={event.deletions} />
          </span>
        ) : null}
        <span className={PR_META_MONO_CLS}>{event.id.slice(0, 7)}</span>
        <Age at={event.at} />
      </span>
    </>
  );
  return onOpenCommit === null ? (
    <div className={cn(PR_ACTIVITY_ROW_LAYOUT, PR_ACTIVITY_LINE_CLS)}>{content}</div>
  ) : (
    <PullRequestActivityRowButton
      aria-label={`View commit ${event.id}`}
      onClick={() => onOpenCommit(event.id)}
    >
      {content}
    </PullRequestActivityRowButton>
  );
}

function LifecycleRow({ event }: { event: PullRequestTimelineEvent }) {
  const text =
    event.kind === "review-request"
      ? `${event.actor?.login ?? "ghost"} ${event.again ? "asked for another review from" : "requested a review from"} ${(event.reviewers ?? []).map((reviewer) => reviewer.login).join(", ")}`
      : event.title;
  return (
    <div className={cn("flex min-h-7 min-w-0 items-center gap-2.5", PR_ACTIVITY_LINE_CLS)}>
      <span className="grid w-5 shrink-0 place-items-center">
        {event.kind === "merged" ? (
          <PullRequestGlyph.merged aria-hidden className="size-4" />
        ) : event.kind === "closed" ? (
          <PullRequestGlyph.closed aria-hidden className="size-4" />
        ) : (
          <UserPlusIcon aria-hidden className="size-4" />
        )}
      </span>
      <span className="min-w-0 truncate">{text}</span>
      <Age at={event.at} />
    </div>
  );
}

export function PullRequestConversation({
  environmentId,
  threadRef,
  reference,
  detail,
  activityPending,
  activityError,
  filter,
  order,
  onShowHidden,
  pendingFinding,
  fixFindingLabel,
  onFixFinding,
  onAddToChat,
  onOpenCommit,
  onRefresh,
  openCommentsRequest,
  footer,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  activityPending: boolean;
  activityError: string | null;
  filter: PullRequestConversationFilter;
  order: "oldest" | "newest";
  onShowHidden: () => void;
  pendingFinding: string | null;
  fixFindingLabel: string;
  onFixFinding?: ((finding: PullRequestFinding) => void) | undefined;
  /** Absent where there is no composer beside the panel to add a remark to. */
  onAddToChat?: ((subject: PullRequestChatSubject) => void) | undefined;
  onOpenCommit: ((oid: string) => void) | null;
  onRefresh: () => void;
  /** Counts the times the reader asked to see the open comments. */
  openCommentsRequest: number;
  footer?: ReactNode;
}) {
  const terminology = sourceControlClients.get(detail.provider).changeRequest;
  const [shown, setShown] = useState({ url: detail.url, count: PULL_REQUEST_ACTIVITY_PAGE });
  const count = shown.url === detail.url ? shown.count : PULL_REQUEST_ACTIVITY_PAGE;
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{ readonly url: string; readonly id: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const updateComment = useAtomCommand(pullRequestEnvironment.updateComment, {
    reportFailure: false,
  });
  const renderThreadCard = useReviewThreadCard({
    environmentId,
    reference,
    detail,
    pendingFinding,
    fixFindingLabel,
    onFixFinding,
    onAddToChat,
    onRefresh,
  });
  const section = useRef<HTMLDivElement>(null);
  const { rows, hiddenComments } = pullRequestActivity(detail, filter, order);
  const visibleRows = order === "newest" ? rows.slice(0, count) : rows.slice(-count);
  const olderCount = rows.length - visibleRows.length;
  const newestCommitAt = newestPullRequestCommitAt(detail.commits);
  const handledRequest = useRef(openCommentsRequest);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- scrolls the DOM to the first open conversation after it mounts
  useEffect(() => {
    if (handledRequest.current === openCommentsRequest) return;
    handledRequest.current = openCommentsRequest;
    section.current?.querySelector("[data-open-conversation]")?.scrollIntoView({ block: "center" });
  }, [openCommentsRequest]);

  const threadOf = (event: PullRequestTimelineEvent): PullRequestReviewThread | undefined =>
    detail.reviewThreads.find((thread) =>
      thread.comments.some((comment) => comment.id === event.comment?.id),
    );

  const saveComment = async (comment: PullRequestComment, body: string) => {
    if (saving || comment.kind === "review") return;
    setSaving(true);
    const result = await updateComment({
      environmentId,
      input: { ...reference, commentId: comment.id, kind: comment.kind, body },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: "Could not save the comment" });
      return;
    }
    setEditing(null);
    onRefresh();
  };

  const threadBlock = (
    event: PullRequestTimelineEvent,
    rootAuthorShown: boolean,
    defaultExpanded?: boolean,
  ) => {
    const thread = threadOf(event);
    if (thread === undefined || !event.thread) return null;
    return (
      <div
        key={thread.id}
        className="flex min-w-0 flex-col gap-1"
        {...(thread.isResolved ? {} : { "data-open-conversation": "" })}
      >
        {renderThreadCard(thread, {
          rootAuthorShown,
          ...(defaultExpanded === undefined ? {} : { defaultExpanded }),
        })}
        <PullRequestMoreReplies {...event.thread} />
      </div>
    );
  };

  const remark = (row: PullRequestActivityRow) => {
    const { event } = row;
    const comment = event.comment;
    if (comment === undefined) return null;
    const outcome = pullRequestReviewOutcome(event.reviewState);
    const stale = outcome !== null && isPullRequestVerdictStale(event.at, newestCommitAt);
    const thread = event.thread ? threadOf(event) : undefined;
    const body = visibleBody(comment.body);
    const finding: PullRequestFinding | null =
      event.thread || outcome === "approved" || body === null || comment.kind === "issue-comment"
        ? null
        : { kind: "comment", comment };
    const canEdit = canEditPullRequestComment(detail, comment);
    const profileUrl = event.actor
      ? sourceControlClients.get(detail.provider).authorProfileUrl(event.actor.login, detail.url)
      : null;
    const login = event.actor?.login ?? "ghost";
    const verdictTone = stale
      ? PR_MUTED_CLS
      : outcome === "approved"
        ? PR_APPROVED_CLS
        : PR_CHANGES_CLS;
    const reactionBar = (
      <PullRequestReactionBar
        reactions={event.reactions}
        canReact={detail.capabilities.reactions === true}
        subjectId={event.id}
        environmentId={environmentId}
        reference={reference}
        onRefresh={onRefresh}
      />
    );
    return (
      <article className={cn("flex min-w-0 gap-2.5 py-1.5", PR_GROUP_CLS)}>
        <PullRequestActorAvatar actor={event.actor} className={PR_WHO_CLS} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className={cn("flex min-h-5 min-w-0 flex-wrap items-center gap-x-1.5", PR_BODY_CLS)}>
            {profileUrl ? (
              <PullRequestAuthorButton
                aria-label={`Open ${login}'s profile`}
                onClick={() => openOnHost(profileUrl)}
              >
                {login}
              </PullRequestAuthorButton>
            ) : (
              <span className={PR_ACTIVITY_STRONG_CLS}>{login}</span>
            )}
            {outcome === "approved" || outcome === "changes-requested" ? (
              <Tooltip>
                <TooltipTrigger
                  render={<span className={cn("inline-flex items-center gap-1", verdictTone)} />}
                >
                  {outcome === "approved" ? (
                    <CheckIcon aria-hidden className="size-3.5" />
                  ) : (
                    <XIcon aria-hidden className="size-3.5" />
                  )}
                  {outcome === "approved" ? "approved" : "requested changes"}
                </TooltipTrigger>
                <TooltipPopup>
                  {stale
                    ? "Given before the latest commits"
                    : outcome === "approved"
                      ? "Approved"
                      : "Changes requested"}
                </TooltipPopup>
              </Tooltip>
            ) : outcome === "dismissed" ? (
              <span className={PR_MUTED_CLS}>review dismissed</span>
            ) : null}
            <Age at={event.at} />
            <span className={cn("ms-auto flex items-center gap-0.5", PR_ROW_ACTIONS_CLS)}>
              {onFixFinding && finding ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={pendingFinding !== null}
                  onClick={() => onFixFinding(finding)}
                >
                  <WrenchIcon className="size-3" />
                  {pendingFinding === pullRequestFindingKey(finding)
                    ? "Preparing…"
                    : fixFindingLabel}
                </Button>
              ) : null}
              {onAddToChat && !event.thread && body !== null ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Add to chat"
                  onClick={() => onAddToChat({ kind: "comment", comment })}
                >
                  <MessageSquarePlusIcon className="size-3" />
                </Button>
              ) : null}
              {canEdit && !event.thread ? (
                <PullRequestEditButton
                  aria-label="Edit comment"
                  onClick={() => setEditing({ url: detail.url, id: comment.id })}
                />
              ) : null}
              {!event.thread && event.reactions.length === 0 ? reactionBar : null}
              {comment.url ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Open comment on host"
                  onClick={() => openOnHost(comment.url ?? "")}
                >
                  <ExternalLinkIcon className="size-3" />
                </Button>
              ) : null}
            </span>
          </div>
          {event.thread ? (
            threadBlock(event, true, row.folded ? true : undefined)
          ) : editing?.url === detail.url && editing.id === comment.id ? (
            <PullRequestMarkdownEditor
              value={comment.body}
              cwd={detail.workspaceRoot}
              environmentId={environmentId}
              completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
              threadRef={threadRef}
              label="Edit comment"
              saving={saving}
              onSave={(next) => void saveComment(comment, next)}
              onCancel={() => setEditing(null)}
            />
          ) : body !== null ? (
            <PullRequestCommentBody
              className={PR_BODY_CLS}
              text={comment.body}
              cwd={detail.workspaceRoot}
              environmentId={environmentId}
              threadRef={threadRef}
            />
          ) : null}
          {!event.thread && event.reactions.length > 0 ? reactionBar : null}
          {row.threads.map((nested) => threadBlock(nested, true))}
          {thread?.isOutdated && !event.thread ? (
            <span className={PR_MUTED_CLS}>Outdated</span>
          ) : null}
        </div>
      </article>
    );
  };

  const renderRow = (row: PullRequestActivityRow) => {
    const { event } = row;
    if (event.kind === "commit") return <CommitRow event={event} onOpenCommit={onOpenCommit} />;
    if (event.comment === undefined) return <LifecycleRow event={event} />;
    if (!row.folded) return remark(row);
    const open = opened.has(event.id);
    const where = event.thread
      ? `${event.thread.path.slice(event.thread.path.lastIndexOf("/") + 1)}${event.thread.line === null ? "" : `:${event.thread.line}`}`
      : null;
    return (
      <>
        <PullRequestActivityRowButton
          aria-expanded={open}
          onClick={() =>
            setOpened((current) => {
              const next = new Set(current);
              if (!next.delete(event.id)) next.add(event.id);
              return next;
            })
          }
        >
          <PullRequestActorAvatar actor={event.actor} className={PR_WHO_CLS} />
          <span className="min-w-0 truncate">
            <span className={PR_ACTIVITY_STRONG_CLS}>{event.actor?.login ?? "ghost"}</span>
            {where ? (
              <>
                {" "}
                on <span className={PR_THREAD_PATH_CLS}>{where}</span>, resolved
              </>
            ) : (
              ", review dismissed"
            )}
          </span>
          {open ? (
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
          )}
        </PullRequestActivityRowButton>
        {open ? remark(row) : null}
      </>
    );
  };

  const older =
    olderCount > 0 ? (
      <Button
        size="sm"
        variant="ghost-muted"
        className="self-start"
        onClick={() => setShown({ url: detail.url, count: count + PULL_REQUEST_ACTIVITY_PAGE })}
      >
        Show {Math.min(olderCount, PULL_REQUEST_ACTIVITY_PAGE)} older ({olderCount} hidden)
      </Button>
    ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Description
        key={detail.url}
        environmentId={environmentId}
        reference={reference}
        detail={detail}
        threadRef={threadRef}
        onRefresh={onRefresh}
      />
      <div aria-hidden className={cn("shrink-0", PR_HAIRLINE_CLS)} />
      {activityPending ? (
        <PullRequestConversationGhost terminology={terminology} />
      ) : activityError ? (
        <PullRequestActivityUnavailableState
          compact
          error={activityError}
          term={terminology.singular}
          onRetry={onRefresh}
        />
      ) : (
        <div
          ref={section}
          role="list"
          aria-label="Activity"
          className="flex min-w-0 flex-col gap-1"
        >
          {!detail.capabilities.comment ? (
            <ReadOnlyNotice>
              {sourceControlClients.get(detail.provider).label} does not support writing comments
              from Houston. Read the conversation here; open the {terminology.singular} on the host
              to reply.
            </ReadOnlyNotice>
          ) : null}
          {detail.commentsTruncated ? (
            <p className={cn("px-2 py-1.5", PR_WARNING_CLS)}>
              This conversation is only partially loaded. Open it on the host to read the rest.
            </p>
          ) : null}
          {rows.length === 0 && hiddenComments === 0 ? (
            <p className={cn("py-2", PR_MUTED_CLS)}>No activity yet.</p>
          ) : null}
          {hiddenComments > 0 ? (
            <Button size="xs" variant="ghost-muted" className="self-start" onClick={onShowHidden}>
              {hiddenComments} {hiddenComments === 1 ? "comment" : "comments"} hidden
            </Button>
          ) : null}
          {order === "oldest" ? older : null}
          {visibleRows.map((row) => (
            <div key={`${detail.url}:${row.event.kind}:${row.event.id}`} role="listitem">
              {renderRow(row)}
            </div>
          ))}
          {order === "newest" ? older : null}
        </div>
      )}
      {footer}
    </div>
  );
}
