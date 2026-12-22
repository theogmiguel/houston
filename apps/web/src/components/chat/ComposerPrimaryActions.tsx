import { memo, type MouseEventHandler, type PointerEventHandler } from "react";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, SquareIcon } from "lucide-react";
import { CornerUpRight, ListPlus } from "lucide";
import { MorphIcon } from "~/components/MorphIcon";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { formatDuration } from "@houston-app/shared/orchestrationTiming";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn, isMacPlatform } from "~/lib/utils";
import { useT } from "~/i18n/useT";
import { useShortcutModifierSelector } from "../../shortcutModifierState";
import { ComposerActionPill } from "../ui/composer-action-pill";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  alternateComposerDispatchAction,
  resolveComposerDispatchMode,
  type ActiveTurnComposerAction,
} from "@houston-app/client-runtime/state/composer-dispatch";

interface PendingActionState {
  questionIndex: number;
  isLastQuestion: boolean;
  canAdvance: boolean;
  isResponding: boolean;
  isComplete: boolean;
}

interface ComposerPrimaryActionsProps {
  compact: boolean;
  canOperateThread: boolean;
  pendingAction: PendingActionState | null;
  isRunning: boolean;
  /** When the running turn started; the stop button rings and names the elapsed time. */
  runningStartedAt?: string | null;
  /** The running thread's status word, such as "Waiting" while it is blocked on the user. */
  runningStateLabel?: string | null;
  canInterrupt: boolean;
  /** A Stop request or the server's own stopping state keeps the Stop control pending. */
  interruptPending?: boolean;
  followUpBehavior?: "queue" | "steer";
  canSteer?: boolean;
  alternateShortcutLabel?: string | null;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  /** Dictation is running; Send finishes it and submits once the transcript lands. */
  voiceInputActive?: boolean;
  /** Set while the microphone is listening; the corner ends the recording. */
  onFinishVoice?: (() => void) | undefined;
  isSendBusy: boolean;
  sendDisabledReason: string | null;
  isEnvironmentUnavailable: boolean;
  isPreparingWorktree: boolean;
  hasSendableContent: boolean;
  canResume?: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  isEditingQueuedMessage?: boolean;
  onSubmitMessage?: MouseEventHandler<HTMLButtonElement>;
  onResume?: () => void;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
  onSubmitWithMode?: ((mode: ActiveTurnComposerAction) => void) | undefined;
  compactBeforeSendTokens?: number | null;
  keepFullHistory?: boolean;
}

const formatPendingPrimaryActionLabel = (input: {
  compact: boolean;
  isLastQuestion: boolean;
  isResponding: boolean;
  questionIndex: number;
}) => {
  if (input.isResponding) {
    return "Submitting…";
  }
  if (input.compact) {
    return input.isLastQuestion ? "Submit" : "Next";
  }
  if (!input.isLastQuestion) {
    return "Next question";
  }
  return input.questionIndex > 0 ? "Submit answers" : "Submit answer";
};

const roundSendClassName = (busy: boolean) =>
  cn(
    "relative isolate flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-(--accent) text-(--primary-foreground) outline-none transition-colors duration-(--motion-feedback) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring enabled:cursor-pointer enabled:hover:bg-(--accent-hover) disabled:pointer-events-none [&_svg]:size-4 [&_svg]:pointer-events-none",
    // Idle-disabled reads as inert (neutral fill, muted glyph at full opacity); a busy send
    // keeps the accent so the spinner still reads as work in progress.
    busy ? "disabled:opacity-60" : "disabled:bg-(--sel) disabled:text-(--houston)",
  );

const preventPointerFocus: PointerEventHandler<HTMLElement> = (event) => {
  event.preventDefault();
};

/** Stops the running turn; its tooltip counts how long the turn has run. */
export function ComposerStopButton({
  runningStartedAt,
  runningStateLabel,
  pending,
  disabled,
  onInterrupt,
  onPointerDown,
}: {
  runningStartedAt: string | null;
  runningStateLabel: string | null;
  /** A Stop request is on its way, or the server is already stopping. */
  pending: boolean;
  disabled: boolean;
  onInterrupt: () => void;
  onPointerDown?: PointerEventHandler<HTMLElement>;
}) {
  const t = useT();
  const running = runningStartedAt !== null;
  const runningWord = t(runningStateLabel ?? "Running");
  const runningStartedMs = runningStartedAt === null ? null : Date.parse(runningStartedAt);
  const stopping = t("Stopping…");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-composer-running={running ? "true" : undefined}
            data-composer-stopping={pending ? "true" : undefined}
            className={cn(
              "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-(--sel) text-(--t1) outline-none transition-colors duration-150 hover:bg-(--hover) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:size-3.5",
            )}
            {...(onPointerDown ? { onPointerDown } : {})}
            disabled={disabled || pending}
            onClick={() => {
              if (!disabled && !pending) onInterrupt();
            }}
            aria-label={
              pending
                ? stopping
                : running
                  ? `${t("Stop generation")} · ${runningWord}`
                  : t("Stop generation")
            }
          />
        }
      >
        {pending ? (
          <Spinner size="sm" aria-hidden="true" />
        ) : (
          <SquareIcon aria-hidden="true" fill="currentColor" stroke="none" />
        )}
      </TooltipTrigger>
      <TooltipPopup>
        {pending ? (
          <div>{stopping}</div>
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              <span>{runningWord}</span>
              {running ? (
                <>
                  <span aria-hidden>·</span>
                  <span
                    ref={tickTextContent(
                      (nowMs) =>
                        formatDuration(Math.max(1_000, nowMs - (runningStartedMs ?? nowMs))),
                      true,
                    )}
                  />
                </>
              ) : null}
            </div>
            <div>{t("Esc to interrupt")}</div>
          </>
        )}
      </TooltipPopup>
    </Tooltip>
  );
}

export const ComposerPrimaryActions = memo(function ComposerPrimaryActions({
  compact,
  canOperateThread,
  pendingAction,
  isRunning,
  runningStartedAt = null,
  runningStateLabel = null,
  canInterrupt,
  interruptPending = false,
  followUpBehavior = "steer",
  canSteer = true,
  alternateShortcutLabel = null,
  showPlanFollowUpPrompt,
  promptHasText,
  voiceInputActive = false,
  onFinishVoice,
  isSendBusy,
  sendDisabledReason,
  isEnvironmentUnavailable,
  isPreparingWorktree,
  hasSendableContent,
  canResume = false,
  preserveComposerFocusOnPointerDown = false,
  isEditingQueuedMessage = false,
  onSubmitMessage,
  onResume,
  onPreviousPendingQuestion,
  onInterrupt,
  onImplementPlanInNewThread,
  onSubmitWithMode,
  compactBeforeSendTokens = null,
  keepFullHistory = false,
}: ComposerPrimaryActionsProps) {
  const pointerFocusProps = preserveComposerFocusOnPointerDown
    ? { onPointerDown: preventPointerFocus }
    : undefined;
  const t = useT();
  const isQueuing = useShortcutModifierSelector(
    (shortcutModifiers) =>
      !isEditingQueuedMessage &&
      resolveComposerDispatchMode({
        running: isRunning,
        activeTurnDefault: followUpBehavior,
        canSteer,
        alternateModifier: shortcutModifiers.metaKey || shortcutModifiers.ctrlKey,
      }) === "queue",
  );
  const alternateAction = alternateComposerDispatchAction(followUpBehavior);
  const isSendDisabled = !canOperateThread || sendDisabledReason !== null;

  const renderStopGenerationButton = () => (
    <ComposerStopButton
      key="interrupt"
      runningStartedAt={runningStartedAt}
      runningStateLabel={runningStateLabel}
      pending={interruptPending}
      disabled={!canOperateThread}
      onInterrupt={onInterrupt}
      {...pointerFocusProps}
    />
  );

  if (onFinishVoice) {
    return (
      <ComposerActionPill {...pointerFocusProps} onClick={onFinishVoice}>
        {t("Done")}
      </ComposerActionPill>
    );
  }

  if (pendingAction) {
    return (
      <div className="flex items-center justify-end gap-1">
        {canInterrupt ? renderStopGenerationButton() : null}
        {pendingAction.questionIndex > 0 ? (
          <ComposerActionPill
            tone="quiet"
            {...pointerFocusProps}
            {...(compact ? { className: "w-8 px-0 max-phone:w-11 max-phone:px-0" } : {})}
            onClick={onPreviousPendingQuestion}
            disabled={pendingAction.isResponding}
            aria-label={compact ? t("Previous question") : undefined}
          >
            {compact ? <ChevronLeftIcon aria-hidden="true" /> : t("Previous")}
          </ComposerActionPill>
        ) : null}
        <ComposerActionPill
          type="submit"
          {...pointerFocusProps}
          disabled={
            !canOperateThread ||
            isEnvironmentUnavailable ||
            pendingAction.isResponding ||
            (!voiceInputActive &&
              (pendingAction.isLastQuestion
                ? !pendingAction.isComplete
                : !pendingAction.canAdvance))
          }
        >
          {t(
            formatPendingPrimaryActionLabel({
              compact,
              isLastQuestion: pendingAction.isLastQuestion,
              isResponding: pendingAction.isResponding,
              questionIndex: pendingAction.questionIndex,
            }),
          )}
        </ComposerActionPill>
      </div>
    );
  }

  if (showPlanFollowUpPrompt && (promptHasText || !canResume)) {
    if (promptHasText) {
      return (
        <button
          type="submit"
          className={roundSendClassName(isSendBusy)}
          {...pointerFocusProps}
          disabled={isSendBusy || isSendDisabled || isEnvironmentUnavailable}
          aria-label={isSendBusy ? t("Sending…") : t("Refine")}
        >
          {isSendBusy ? (
            <Spinner size="sm" aria-hidden="true" />
          ) : (
            <ArrowUpIcon aria-hidden="true" strokeWidth="1.8" />
          )}
        </button>
      );
    }

    return (
      <div data-chat-composer-implement-actions="true" className="flex items-center justify-end">
        <ComposerActionPill
          type="submit"
          segment="label"
          {...pointerFocusProps}
          disabled={isSendBusy || isSendDisabled || isEnvironmentUnavailable}
        >
          {isSendBusy ? t("Sending…") : t("Implement")}
        </ComposerActionPill>
        <Menu>
          <MenuTrigger
            render={
              <ComposerActionPill
                segment="chevron"
                aria-label={t("Implementation actions")}
                onMouseDown={
                  preserveComposerFocusOnPointerDown ? (event) => event.preventDefault() : undefined
                }
                disabled={isSendBusy || isSendDisabled || isEnvironmentUnavailable}
              />
            }
          >
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="end" side="top" {...composerFloatingLayerProps}>
            <MenuItem
              disabled={isSendBusy || isSendDisabled || isEnvironmentUnavailable}
              onClick={() => {
                if (canOperateThread) onImplementPlanInNewThread();
              }}
            >
              {t("Implement in a new thread")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    );
  }

  if (canInterrupt && !hasSendableContent && !isEditingQueuedMessage) {
    return renderStopGenerationButton();
  }

  const showResume = canResume && !hasSendableContent && !isEditingQueuedMessage;

  const compactTokens =
    compactBeforeSendTokens !== null && !showResume && !isEditingQueuedMessage
      ? formatContextWindowTokens(compactBeforeSendTokens)
      : null;
  const compactsBeforeSend = compactTokens !== null && !keepFullHistory;

  const submitLabel = showResume
    ? t("Resume thread")
    : isEditingQueuedMessage
      ? t("Update queued message")
      : compactsBeforeSend
        ? t("Compact and send")
        : isQueuing
          ? t("Queue message")
          : isRunning
            ? t("Steer message")
            : t("Submit message");
  const submitStatus = isEnvironmentUnavailable
    ? t("Environment disconnected")
    : (sendDisabledReason ??
      (isPreparingWorktree
        ? t("Preparing worktree")
        : isSendBusy
          ? isEditingQueuedMessage
            ? t("Updating queued message")
            : t("Submitting message")
          : null));
  const modifier = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const submitTooltip =
    submitStatus ??
    (compactsBeforeSend
      ? t("Summarize {tokens} tokens of history, then send", { tokens: compactTokens })
      : isRunning && !isEditingQueuedMessage && canSteer
        ? alternateShortcutLabel
          ? t("Click to {action}, {modifier}-click or {shortcut} to {alternate}", {
              action: t(followUpBehavior),
              modifier,
              shortcut: alternateShortcutLabel,
              alternate: t(alternateAction),
            })
          : t("Click to {action}, {modifier}-click to {alternate}", {
              action: t(followUpBehavior),
              modifier,
              alternate: t(alternateAction),
            })
        : submitLabel);

  const isSendButtonDisabled =
    isSendBusy ||
    isSendDisabled ||
    isEnvironmentUnavailable ||
    (!hasSendableContent && !showResume);

  const showDispatchMenu =
    isRunning && hasSendableContent && !isEditingQueuedMessage && onSubmitWithMode !== undefined;

  // Resume, update and the steer pair say what they do; a plain send is the arrow.
  const namedAction = showResume ? t("Resume") : isEditingQueuedMessage ? t("Update") : null;
  const sendButton = showDispatchMenu ? (
    <ComposerActionPill
      type="submit"
      segment="label"
      {...pointerFocusProps}
      onClick={onSubmitMessage}
      disabled={isSendButtonDisabled}
      aria-label={submitStatus ?? submitLabel}
    >
      {isQueuing ? t("Queue") : t("Steer")}
    </ComposerActionPill>
  ) : namedAction !== null && !isSendBusy ? (
    <ComposerActionPill
      corner
      type={showResume ? "button" : "submit"}
      {...pointerFocusProps}
      onClick={showResume ? onResume : onSubmitMessage}
      disabled={isSendButtonDisabled}
      aria-label={submitStatus ?? submitLabel}
    >
      {namedAction}
    </ComposerActionPill>
  ) : (
    <button
      type={showResume ? "button" : "submit"}
      className={roundSendClassName(isSendBusy)}
      {...pointerFocusProps}
      onClick={showResume ? onResume : onSubmitMessage}
      disabled={isSendButtonDisabled}
      aria-label={submitStatus ?? submitLabel}
    >
      {isSendBusy ? (
        <Spinner size="sm" aria-hidden="true" />
      ) : isRunning ? (
        <MorphIcon className="size-4" icon={isQueuing ? ListPlus : CornerUpRight} />
      ) : (
        <ArrowUpIcon aria-hidden="true" strokeWidth="1.8" />
      )}
    </button>
  );

  const submit = (
    <Tooltip key="submit">
      <TooltipTrigger
        render={
          <span className={cn("inline-flex", isSendButtonDisabled && "cursor-not-allowed")} />
        }
      >
        {sendButton}
      </TooltipTrigger>
      <TooltipPopup>{submitTooltip}</TooltipPopup>
    </Tooltip>
  );

  if (showDispatchMenu) {
    return (
      <div className="flex items-center" data-chat-composer-send-menu="true">
        {submit}
        <Menu>
          <MenuTrigger
            render={
              <ComposerActionPill
                segment="chevron"
                aria-label={t("Send options")}
                onMouseDown={
                  preserveComposerFocusOnPointerDown ? (event) => event.preventDefault() : undefined
                }
              />
            }
          >
            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="end" side="top" {...composerFloatingLayerProps}>
            <MenuItem onClick={() => onSubmitWithMode("queue")}>
              {t("Queue message")}
              {followUpBehavior === "queue" ? <CheckIcon className="ml-auto size-3.5" /> : null}
            </MenuItem>
            <MenuItem disabled={!canSteer} onClick={() => onSubmitWithMode("steer")}>
              {t("Steer message")}
              {followUpBehavior === "steer" ? <CheckIcon className="ml-auto size-3.5" /> : null}
            </MenuItem>
            <MenuItem onClick={() => onSubmitWithMode("restart")}>
              {t("Interrupt and send")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    );
  }
  return submit;
});
