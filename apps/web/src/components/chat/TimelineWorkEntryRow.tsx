import { useThreadErrorCardShows } from "./ThreadErrorBanner";
import {
  WORK_PHRASE_CLS,
  WORK_VALUE_CLS,
  RUN_FAILURE_CARD_CLS,
  RUN_FAILURE_TITLE_CLS,
  RUN_FAILURE_REASON_CLS,
  RUN_FAILURE_WARNING_INK_CLS,
  RUN_FAILURE_ERROR_INK_CLS,
} from "../ui/work-log-recipes";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import { useT } from "~/i18n/useT";
import {
  getQuestionAnswerPreview,
  getQuestionAnswerText,
  getQuestionTextPreview,
  hasQuestionAnswer,
} from "@houston-app/client-runtime/work-log/user-input";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  ThreadId,
} from "@houston-app/contracts";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { notificationChildThreadId } from "@houston-app/client-runtime/state/thread-execution";
import {
  resolveViewedImageAsset,
  toolGroupAction,
  workEntryViewedImagePath,
} from "@houston-app/client-runtime/work-log/presentation";
import {
  turnItemDetailRevision,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
} from "@houston-app/client-runtime/work-log/item-detail";
import { claudeSkillInvocation } from "@houston-app/shared/toolActivity";
import { memo, use, useState, type KeyboardEvent } from "react";
import type { OrchestrationV2TurnItem } from "@houston-app/contracts";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { CopyButton } from "../ui/copy-button";
import { resolveAssistantModelAttribution } from "./assistantModelAttribution";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
} from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  TriangleAlertIcon,
  XIcon,
  ShieldCheckIcon,
  CheckIcon,
} from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { REVEAL_ON_TIMELINE_ROW_HOVER_CLASS } from "../ui/timeline-row-reveal";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useAssetUrls } from "../../assets/assetUrls";
import { useThreadShell } from "../../state/entities";
import {
  threadReadLabelPrefix,
  threadReadTargetId,
  threadReadTargetTitle,
  approvalDecision,
  commandName,
  workEntryDisplayLabel,
  workEntryReadOutput,
} from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import { FetchedToolOutput, V2ItemInspector } from "./V2ItemInspector";
import { SubagentNotificationLink } from "./V2LifecycleRow";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type TimelineWorkEntry,
} from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  workToneIcon,
  workEntryRawCommand,
  workEntryToolParts,
  buildToolCallExpandedBody,
  workEntryIconName,
  THINKING_PREVIEW_PLUGINS,
  THOUGHT_PREVIEW_PLUGINS,
} from "./TimelineWorkEntryRow.logic";
import { TimelineFileChangeCard } from "./TimelineFileChangeCard";
import { McpServerSignInNotice } from "./McpServerSignInNotice";
import { McpSignInNotice } from "./McpSignInNotice";
import { McpStartupFailureNotice } from "./McpStartupFailureNotice";

export function useThreadReadTarget(entry: TimelineWorkEntry, environmentId: EnvironmentId) {
  const rawThreadId = threadReadTargetId(entry);
  const threadId = rawThreadId === null ? null : ThreadId.make(rawThreadId);
  const shell = useThreadShell(threadId ? scopeThreadRef(environmentId, threadId) : null);
  const title = threadReadTargetTitle(shell);
  return threadId && title ? { threadId, title } : null;
}

export function threadReadLabel(label: string, target: ReturnType<typeof useThreadReadTarget>) {
  const prefix = target && threadReadLabelPrefix(label);
  return prefix ? { ...target, prefix, text: `${prefix} “${target.title}”` } : null;
}

export function ThreadReadLabel({
  label,
  environmentId,
  linked,
}: {
  label: NonNullable<ReturnType<typeof threadReadLabel>>;
  environmentId: EnvironmentId;
  linked: boolean;
}) {
  return (
    <span className="flex min-w-0">
      <span className="shrink-0">{label.prefix} “</span>
      {linked ? (
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId: label.threadId }}
          className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={stopRowToggle}
          onKeyDown={stopRowToggle}
        >
          {label.title}
        </Link>
      ) : (
        <span className="min-w-0 truncate">{label.title}</span>
      )}
      <span className="shrink-0">”</span>
    </span>
  );
}

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text";

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function ReasoningTraceContent({ entries }: { entries: ReadonlyArray<TimelineWorkEntry> }) {
  const ctx = use(TimelineRowCtx);
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const isStreaming = (entry: TimelineWorkEntry) =>
    isWorking && entry.runId === latestRunId && entry.toolLifecycleStatus === "inProgress";
  return (
    <WorkLogDetails followLive={entries.some(isStreaming)}>
      {entries.map((entry) => (
        <ChatMarkdown
          key={entry.id}
          className="text-foreground"
          text={entry.detail ?? ""}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          skills={ctx.skills}
          isStreaming={isStreaming(entry)}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onImageExpand={ctx.onImageExpand}
          lineBreaks
        />
      ))}
    </WorkLogDetails>
  );
}

type WorkEntryRowProps = {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
  displayLabel?: string | undefined;
  /** The time on the header above a row that is not inside a work group. */
  headerCreatedAt?: string | undefined;
  onToggleEntry?: ((collapsed: boolean) => void) | undefined;
};

export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {
  const ctx = use(TimelineRowCtx);
  const item = props.workEntry.projectedItem?.item;
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  if (item?.type !== "notification" || childThreadId === undefined) {
    return <WorkEntryLogRow {...props} />;
  }
  return (
    <SubagentNotificationLink
      parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
      childThreadId={childThreadId}
      taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
      outcome={item.outcome}
      createdAt={props.workEntry.createdAt}
      timestampFormat={ctx.timestampFormat}
      onOpenThread={ctx.onOpenThread}
      fallback={<WorkEntryLogRow {...props} />}
    />
  );
});

function WorkEntryLogRow(props: WorkEntryRowProps) {
  const t = useT();
  const { workEntry, workspaceRoot, displayLabel, headerCreatedAt } = props;
  const ctx = use(TimelineRowCtx);
  const { threadRef, onImageExpand, timestampFormat } = ctx;
  const threadTarget = useThreadReadTarget(workEntry, ctx.activeThreadEnvironmentId);
  const createdThread =
    workEntry.projectedItem?.item.type === "thread_created"
      ? workEntry.projectedItem.item
      : undefined;
  const notifiedSubagentThreadId =
    workEntry.projectedItem?.item.type === "notification"
      ? notificationChildThreadId(workEntry.projectedItem.item.source)
      : undefined;
  const groupView = use(WorkGroupViewCtx);
  const [expanded, setExpanded] = useState(
    () => groupView?.state.expandedEntries.has(workEntry.id) ?? false,
  );
  const toggleExpanded = () => {
    const next = !expanded;
    if (groupView) {
      groupView.onToggleEntry(!next);
      if (next) groupView.state.expandedEntries.add(workEntry.id);
      else groupView.state.expandedEntries.delete(workEntry.id);
    } else {
      props.onToggleEntry?.(!next);
    }
    setExpanded(next);
  };
  const failureItem = workEntry.projectedItem?.item;
  const cardShowsFailure = useThreadErrorCardShows(
    failureItem?.type === "error" ? failureItem.failure.message : "",
  );
  const pendingApproval =
    failureItem?.type === "approval_request"
      ? ctx.pendingApprovals.get(failureItem.requestId)
      : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;
  if (failureItem?.type === "system_notice" && failureItem.mcpSignIn !== undefined) {
    const oauth = failureItem.mcpSignIn.oauth;
    if (oauth !== undefined) {
      return (
        <McpServerSignInNotice
          item={failureItem}
          server={failureItem.mcpSignIn.server}
          owner={oauth.owner}
          environmentId={ctx.activeThreadEnvironmentId}
          createdAt={workEntry.createdAt}
          timestampFormat={timestampFormat}
          signedInAt={ctx.mcpSignInTimes.get(failureItem.mcpSignIn.server)}
          onSignedIn={ctx.onMcpSignedIn}
        />
      );
    }
    return (
      <McpSignInNotice
        item={failureItem}
        server={failureItem.mcpSignIn.server}
        environmentId={ctx.activeThreadEnvironmentId}
        createdAt={workEntry.createdAt}
        timestampFormat={timestampFormat}
        signedInAt={ctx.mcpSignInTimes.get(failureItem.mcpSignIn.server)}
        onSignedIn={ctx.onMcpSignedIn}
      />
    );
  }
  if (failureItem?.type === "system_notice" && failureItem.mcpFailure !== undefined) {
    return (
      <McpStartupFailureNotice
        item={failureItem}
        createdAt={workEntry.createdAt}
        timestampFormat={timestampFormat}
      />
    );
  }
  if (failureItem?.type === "file_change") {
    const target = workEntry.projectedItem;
    const onOpenDiff =
      ctx.onOpenToolDiff && target
        ? () =>
            ctx.onOpenToolDiff?.({
              threadId: target.sourceThreadId,
              itemId: target.sourceItemId,
              revision: turnItemDetailRevision(failureItem),
            })
        : undefined;
    return (
      <div className="py-0.5">
        <TimelineFileChangeCard
          item={failureItem}
          workspaceRoot={workspaceRoot}
          threadRef={ctx.threadRef ?? undefined}
          onOpenDiff={onOpenDiff}
        />
      </div>
    );
  }
  if (failureItem?.type === "error" && failureItem.status === "failed") {
    // An error with no turn to sit under stays in the composer slot, so this would repeat it.
    if (cardShowsFailure && failureItem.failure.verificationUrl === undefined) return null;
    return <RunFailureCard workEntry={workEntry} item={failureItem} />;
  }
  const iconConfig = workToneIcon(workEntry.tone);
  const showWarningIndicator = workEntry.sourceActivityKind === "runtime.warning";
  const showFailedIndicator =
    !showWarningIndicator && workEntryDisplayIndicatesToolFailure(workEntry);
  const showDestructiveRowStyle =
    !showWarningIndicator &&
    showFailedIndicator &&
    (workEntrySignalsSevereFailure(workEntry) || !workLogEntryIsToolLike(workEntry));
  const entryIconName =
    showWarningIndicator || showDestructiveRowStyle ? "circle-alert" : workEntryIconName(workEntry);
  const entryToolIcon =
    showWarningIndicator || showDestructiveRowStyle
      ? undefined
      : (workEntry.toolIcon ?? workEntry.toolSource?.icon);
  const isReasoning = workEntry.itemType === "reasoning";
  const questionHeading = workEntry.questionAnswer
    ? getQuestionTextPreview(workEntry.questionAnswer)
    : "";
  const answerPreview =
    workEntry.questionAnswer && hasQuestionAnswer(workEntry.questionAnswer)
      ? getQuestionAnswerPreview(workEntry.questionAnswer)
      : null;
  const decision = approvalDecision(workEntry);
  const decisionText =
    decision === "allowed"
      ? t("You allowed")
      : decision === "not_granted"
        ? t("Not allowed")
        : null;
  const approvalItem = failureItem?.type === "approval_request" ? failureItem : null;
  const previewText =
    isReasoning && expanded
      ? workEntry.toolLifecycleStatus === "inProgress"
        ? t("Thinking")
        : t("Thought")
      : (decisionText ??
        (answerPreview !== null
          ? t("You chose")
          : questionHeading || (displayLabel ?? workEntryDisplayLabel(workEntry, workspaceRoot))));
  const decidedOn =
    decision === null ? null : (approvalItem?.prompt ?? approvalItem?.appName ?? null);
  const viewedImagePath = workEntryViewedImagePath(workEntry);
  const payload = workEntry.structuredPayload;
  const skill =
    payload?.type === "dynamic_tool"
      ? claudeSkillInvocation(payload.toolName, payload.input)
      : undefined;
  const plainOutput =
    toolGroupAction(workEntry) === "read"
      ? workEntryReadOutput(workEntry, workspaceRoot)
      : skill
        ? (skill.args ?? null)
        : undefined;
  const viewedImage =
    viewedImagePath && threadRef
      ? resolveViewedImageAsset(viewedImagePath, {
          threadId: threadRef.threadId,
          workspaceRoot,
        })
      : null;
  const canExpand =
    previewText.trim().length > 0 ||
    (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) ||
    Boolean(
      workEntryRawCommand(workEntry) ||
      workEntry.command?.trim() ||
      workEntry.detail?.trim() ||
      workEntry.changedFiles?.length ||
      viewedImage,
    );
  const expandedBody =
    expanded && !isReasoning
      ? plainOutput !== undefined
        ? plainOutput
        : buildToolCallExpandedBody(
            workEntry,
            workspaceRoot,
            previewText,
            viewedImage ? viewedImagePath : null,
          )
      : null;
  const plainOutputFetches =
    plainOutput !== undefined &&
    workEntry.projectedItem !== undefined &&
    turnItemNeedsDetailFetch(workEntry.projectedItem.item);
  const canExpandProjectedItem =
    plainOutput !== undefined
      ? Boolean(plainOutput || viewedImage || workEntry.questionAnswer || plainOutputFetches)
      : workEntry.projectedItem === undefined
        ? canExpand
        : isReasoning
          ? Boolean(workEntry.detail?.trim())
          : Boolean(
              viewedImage ||
              workEntry.questionAnswer ||
              turnItemHasDetail(workEntry.projectedItem.item),
            );
  const toolParts =
    isReasoning || workEntry.questionAnswer || workEntry.itemType === "system_notice"
      ? null
      : workEntryToolParts(workEntry, workspaceRoot);
  // A row inside a group shows its time only when it differs from the group header's.
  const headerTime = groupView?.createdAt ?? headerCreatedAt;
  const repeatsGroupTime =
    headerTime !== undefined &&
    formatDayAwareTimestamp(workEntry.createdAt, timestampFormat) ===
      formatDayAwareTimestamp(headerTime, timestampFormat);
  const mergedFileChange = workEntry.mergedFileChange;
  const mergedTarget = mergedFileChange?.projectedItem;
  const mergedItem = mergedTarget?.item;
  const onOpenMergedDiff =
    ctx.onOpenToolDiff && mergedTarget && mergedItem?.type === "file_change"
      ? () =>
          ctx.onOpenToolDiff?.({
            threadId: mergedTarget.sourceThreadId,
            itemId: mergedTarget.sourceItemId,
            revision: turnItemDetailRevision(mergedItem),
          })
      : undefined;
  const iconWrapperClass = cn(
    "flex size-3.5 items-center justify-center",
    showWarningIndicator
      ? "text-warning"
      : showDestructiveRowStyle
        ? "text-destructive"
        : showFailedIndicator
          ? failedToolIconClassName
          : workEntry.tone === "tool"
            ? "text-icon-muted"
            : iconConfig.className,
  );
  const headingClass = showWarningIndicator
    ? "font-medium text-warning"
    : showDestructiveRowStyle
      ? "font-medium text-destructive"
      : isReasoning
        ? // Thinking steps sit below the tool calls they surround, so the calls lead the group.
          "text-(--houston)"
        : workLogEntryIsToolLike(workEntry)
          ? "text-secondary-label"
          : "text-foreground/80";
  const threadLabel = isReasoning ? null : threadReadLabel(previewText, threadTarget);
  const name = workEntry.questionAnswer ? null : commandName(workEntry);
  const accessiblePreview = [
    answerPreview === null ? (threadLabel?.text ?? previewText) : questionHeading,
    decidedOn,
    answerPreview,
  ]
    .filter(Boolean)
    .join(": ");
  const accessibleDisplayText = showFailedIndicator
    ? t("{preview}, tool call failed", { preview: accessiblePreview })
    : accessiblePreview;
  const rowToggleProps = canExpandProjectedItem
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": accessibleDisplayText,
        "aria-expanded": expanded,
        onClick: toggleExpanded,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            toggleExpanded();
          }
        },
      }
    : {};

  return (
    <WorkLogRow
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      {...rowToggleProps}
      icon={
        <span
          className={iconWrapperClass}
          role={showFailedIndicator ? "img" : undefined}
          aria-label={showFailedIndicator ? t("Tool call failed") : undefined}
        >
          {decision !== null ? (
            <ShieldCheckIcon className="size-3.5" />
          ) : answerPreview !== null ? (
            <CheckIcon className="size-3.5" />
          ) : (
            <ToolActivityIconView
              icon={entryToolIcon}
              fallbackName={entryIconName}
              className="block size-3.5 shrink-0 stroke-2"
              muted
            />
          )}
        </span>
      }
      label={
        <div className="min-w-0 overflow-hidden">
          <p className="flex min-w-0 items-baseline gap-2 text-body ">
            <span className={cn("min-w-0 truncate", headingClass)}>
              {isReasoning && !expanded ? (
                <ChatMarkdown
                  inline
                  text={workEntry.detail ?? previewText}
                  cwd={ctx.markdownCwd}
                  parseRawHtml={false}
                  extraRemarkPlugins={
                    workEntry.toolLifecycleStatus === "inProgress"
                      ? THINKING_PREVIEW_PLUGINS
                      : THOUGHT_PREVIEW_PLUGINS
                  }
                />
              ) : threadLabel ? (
                <ThreadReadLabel
                  label={threadLabel}
                  environmentId={ctx.activeThreadEnvironmentId}
                  linked
                />
              ) : decisionText !== null ? (
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className={cn("shrink-0", WORK_PHRASE_CLS)}>{decisionText}</span>
                  <span className={cn("min-w-0 truncate", WORK_VALUE_CLS)}>{decidedOn}</span>
                </span>
              ) : name !== null ? (
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className={cn("max-w-3/4 shrink-0 truncate", WORK_PHRASE_CLS)}>{name}</span>
                  <span className={cn("min-w-0 truncate", WORK_VALUE_CLS)}>
                    {workEntry.command}
                  </span>
                </span>
              ) : toolParts ? (
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 text-body text-(--t2)">{toolParts.action}</span>
                  <span className="min-w-0 truncate font-mono text-mono text-(--houston)">
                    {toolParts.value}
                  </span>
                </span>
              ) : (
                previewText
              )}
            </span>
            {answerPreview ? (
              <span className="min-w-0 truncate text-(--houston)">{answerPreview}</span>
            ) : null}
          </p>
        </div>
      }
      meta={
        repeatsGroupTime ? null : (
          <TimelineRowTimestamp createdAt={workEntry.createdAt} timestampFormat={timestampFormat} />
        )
      }
      trailing={
        <>
          {mergedFileChange ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={t("Open diff")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenMergedDiff?.();
                    }}
                    onKeyDown={stopRowToggle}
                  />
                }
              >
                <ExternalLinkIcon aria-hidden />
              </TooltipTrigger>
              <TooltipPopup side="top">{t("Open diff")}</TooltipPopup>
            </Tooltip>
          ) : null}
          {toolParts?.additions !== undefined || toolParts?.deletions !== undefined ? (
            <span className="shrink-0 text-callout text-(--houston) tabular-nums">
              {toolParts.additions ? (
                <span className="text-(--ok-ink)">+{toolParts.additions}</span>
              ) : null}
              {toolParts.additions && toolParts.deletions ? " " : null}
              {toolParts.deletions ? (
                <span className="text-(--stop-ink)">−{toolParts.deletions}</span>
              ) : null}
            </span>
          ) : null}
          {toolParts?.results !== undefined ? (
            <span className="shrink-0 text-callout text-(--houston) tabular-nums">
              {toolParts.results} {toolParts.results === 1 ? "result" : "results"}
            </span>
          ) : null}
          {showFailedIndicator && workEntry.itemType === "command_execution" ? (
            <span className="shrink-0 text-callout text-(--stop-ink)">{t("Failed")}</span>
          ) : null}
          {createdThread ? (
            <button
              type="button"
              className="shrink-0 rounded-sm text-sm text-(--accent-ink) hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={t("Open {title}", {
                title: createdThread.title ?? t("created thread"),
              })}
              onClick={(event) => {
                event.stopPropagation();
                ctx.onOpenThread(createdThread.targetThreadId);
              }}
              onKeyDown={stopRowToggle}
            >
              {t("Open chat")}
            </button>
          ) : null}
          {notifiedSubagentThreadId ? (
            <InlineButton
              aria-label={t("Open subagent thread")}
              onClick={(event) => {
                event.stopPropagation();
                ctx.onOpenThread(notifiedSubagentThreadId);
              }}
              onKeyDown={stopRowToggle}
            >
              {t("Open subagent")}
            </InlineButton>
          ) : null}
          {showFailedIndicator &&
          !showDestructiveRowStyle &&
          !toolIconAcceptsTint(entryToolIcon) &&
          workEntry.itemType !== "command_execution" ? (
            <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
          ) : null}
          <span
            className={cn(
              "flex size-4 shrink-0 items-center justify-center",
              !canExpandProjectedItem && "invisible",
              !expanded && REVEAL_ON_TIMELINE_ROW_HOVER_CLASS,
            )}
            aria-hidden
          >
            <ChevronRightIcon
              className={cn(
                "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",
                expanded && "rotate-90",
              )}
            />
          </span>
        </>
      }
    >
      {expanded && viewedImage && threadRef ? (
        <WorkLogDetails kind="media">
          <ChatMarkdownAssetImage
            environmentId={threadRef.environmentId}
            resource={viewedImage.resource}
            alt={viewedImage.alt}
            srcFragment={viewedImage.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={16}
            onImageExpand={onImageExpand}
          />
        </WorkLogDetails>
      ) : null}
      {expanded && workEntry.questionAnswer ? (
        <QuestionAnswerHistory answer={workEntry.questionAnswer} />
      ) : null}
      {expanded && isReasoning ? <ReasoningTraceContent entries={[workEntry]} /> : null}
      {expanded &&
      !isReasoning &&
      !workEntry.questionAnswer &&
      canExpandProjectedItem &&
      (expandedBody ||
        plainOutputFetches ||
        (workEntry.projectedItem && plainOutput === undefined)) ? (
        <WorkLogDetails kind="panel">
          {workEntry.projectedItem && plainOutput === undefined ? (
            <V2ItemInspector
              projectedItem={workEntry.projectedItem}
              environmentId={ctx.activeThreadEnvironmentId}
              cwd={ctx.markdownCwd}
              workspaceRoot={workspaceRoot}
              onOpenToolDiff={ctx.onOpenToolDiff}
              onImageExpand={ctx.onImageExpand}
              source={ctx.turnItemSource}
            />
          ) : (
            <>
              {expandedBody ? (
                <pre className={toolCallExpandedBodyClassName}>{expandedBody}</pre>
              ) : null}
              {plainOutputFetches && workEntry.projectedItem ? (
                <FetchedToolOutput
                  projectedItem={workEntry.projectedItem}
                  environmentId={ctx.activeThreadEnvironmentId}
                  onImageExpand={onImageExpand}
                  source={ctx.turnItemSource}
                />
              ) : null}
            </>
          )}
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}

function QuestionAnswerHistory({
  answer,
}: {
  answer: import("@houston-app/contracts").UserInputAttachmentAnswerPayload;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const attachments = Object.values(answer.attachmentsByQuestionId).flat();
  const resources = attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(activeThreadEnvironmentId, resources);
  return (
    <div className="ms-5.5 mt-2 space-y-2" onClick={stopRowToggle}>
      {[
        ...new Set([
          ...Object.keys(answer.questionTextById ?? {}),
          ...Object.keys(answer.answers),
          ...Object.keys(answer.attachmentsByQuestionId),
        ]),
      ].map((questionId) => (
        <div key={questionId} className="space-y-1">
          {answer.questionTextById?.[questionId] ? (
            <p className="whitespace-pre-wrap text-sm text-muted-foreground">
              {answer.questionTextById[questionId]}
            </p>
          ) : null}
          {getQuestionAnswerText(answer.answers[questionId]) ? (
            <p className="ms-3 whitespace-pre-wrap text-sm text-muted-foreground">
              {getQuestionAnswerText(answer.answers[questionId])}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {(answer.attachmentsByQuestionId[questionId] ?? []).map((attachment) => {
              const url = urls[attachments.indexOf(attachment)];
              return (
                <a
                  key={attachment.id}
                  href={url ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm underline"
                >
                  {attachment.type === "image" && url ? (
                    <img
                      src={url}
                      alt={attachment.name}
                      className="h-20 max-w-32 rounded object-contain"
                    />
                  ) : (
                    attachment.name
                  )}
                </a>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The one card a failed run ends with: what went wrong, a copy of it, and a way to go on. */
function RunFailureCard({
  workEntry,
  item,
}: {
  workEntry: TimelineWorkEntry;
  item: Extract<OrchestrationV2TurnItem, { type: "error" }>;
}) {
  const t = useT();
  const ctx = use(TimelineRowCtx);
  const providers = useAtomValue(
    serverEnvironment.providersValueAtom(ctx.activeThreadEnvironmentId),
  );
  const warning = item.failure.class === "usage_limit";
  const resetAt = item.failure.resetAt;
  const resetTime = resetAt ? formatUpcomingTimestamp(resetAt, ctx.timestampFormat) : null;
  const provider = resolveAssistantModelAttribution({
    runs: ctx.runs,
    runId: item.runId,
    providers,
  })?.providerDisplayName;
  const workspaceFailure =
    item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE;
  const title = warning
    ? resetTime
      ? t("Usage limit reached. Retry after {time}.", { time: resetTime })
      : t("Usage limit reached.")
    : item.runId === null || workspaceFailure
      ? workEntry.label
      : provider
        ? t("{provider} stopped before finishing", { provider })
        : t("The run stopped before finishing");
  const retryPreparation =
    item.runId !== null &&
    workspaceFailure &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId) &&
    ctx.onRetryWorkspacePreparation
      ? { runId: item.runId, retry: ctx.onRetryWorkspacePreparation }
      : null;
  const retry = retryPreparation
    ? () => retryPreparation.retry(retryPreparation.runId)
    : item.runId !== null && ctx.failedRunRetry?.runId === item.runId
      ? ctx.failedRunRetry.onRetry
      : null;
  const verificationUrl = item.failure.verificationUrl;
  return (
    <div
      role="alert"
      data-v2-item-type="error"
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      className={cn(
        "mx-1 flex flex-wrap items-start gap-2.5 px-3.5 py-3 max-phone:mx-0",
        RUN_FAILURE_CARD_CLS,
      )}
    >
      <TriangleAlertIcon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          warning ? RUN_FAILURE_WARNING_INK_CLS : RUN_FAILURE_ERROR_INK_CLS,
        )}
      />
      <div className="min-w-48 flex-1">
        <p className={cn("m-0", RUN_FAILURE_TITLE_CLS)}>{title}</p>
        {warning ? null : (
          <p className={cn("m-0 mt-0.5", RUN_FAILURE_REASON_CLS)}>{item.failure.message}</p>
        )}
        {verificationUrl !== undefined ? (
          <div className="pt-1">
            <Button
              size="xs"
              variant="outline"
              render={<a href={verificationUrl} target="_blank" rel="noopener noreferrer" />}
            >
              {t("Verify Google account")}
              <ExternalLinkIcon aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1 self-center">
        <CopyButton
          label={t("Copy the error")}
          size="icon-xs"
          variant="ghost-muted"
          value={item.failure.message}
        />
        {retry ? (
          <Button type="button" size="xs" variant="secondary" onClick={retry}>
            {retryPreparation ? t("Retry") : t("Try again")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
