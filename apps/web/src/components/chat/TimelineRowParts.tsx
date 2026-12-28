import { type ReactNode, use } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { useT } from "~/i18n/useT";
import {
  RESTART_NOTE_LIST_CLS,
  RESTART_NOTE_TIME_CLS,
  RESTART_NOTE_TITLE_CLS,
  RESTART_NOTE_TRIGGER_CLS,
  RUNNING_GLYPH_CLS,
  RUNNING_INK_CLS,
} from "../ui/work-log-recipes";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { GLYPH_BOX_CLASS, GLYPH_BOX_SPIN_CLASS, splitGlyphSize } from "../ui/spinner";
import { type TimestampFormat } from "@houston-app/contracts/settings";
import {
  formatChatTimestampTooltip,
  formatDayAwareTimestamp,
  formatShortTimestamp,
} from "../../timestampFormat";
import type { TimelineRestartNote } from "./MessagesTimeline.logic";
import { TimelineRowCtx } from "./timelineRowContext";

export const MESSAGE_HEADING_LEVEL = 3;

export function MessageAuthorHeading({ children }: { children: string }) {
  return <h3 className="sr-only select-none">{children}</h3>;
}

export function TimelineRowTimestamp({
  createdAt,
  timestampFormat,
  className,
  alwaysVisible = false,
  slidesOverActions = false,
}: {
  createdAt: string;
  timestampFormat: TimestampFormat;
  className?: string;
  alwaysVisible?: boolean;
  /** Sits at the line's end until the buttons beside it appear (index.css, `data-actions-time`). */
  slidesOverActions?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            {...(slidesOverActions ? { "data-actions-time": "" } : {})}
            className={cn(
              "pointer-events-none absolute me-1 shrink-0 whitespace-nowrap rounded-md text-muted-foreground text-xs tabular-nums opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:static group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:static group-focus-within/timeline-row:opacity-100",
              alwaysVisible && "pointer-events-auto static opacity-100",
              className,
            )}
          />
        }
      >
        {formatDayAwareTimestamp(createdAt, timestampFormat)}
      </TooltipTrigger>
      <TooltipPopup>{formatChatTimestampTooltip(createdAt, timestampFormat)}</TooltipPopup>
    </Tooltip>
  );
}

export function ActivityShimmerOverlay({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className="live-activity-focus pointer-events-none absolute inset-y-0 select-none"
    >
      <span className="live-activity-focus-counter block">
        <span className={cn("live-activity-focus-aligned block text-foreground", className)}>
          {children}
        </span>
      </span>
    </span>
  );
}

const STREAMING_DOT_COUNT = 8;
const STREAMING_DOT_ORBIT = 4.8;
const STREAMING_DOT_RADIUS = 0.62;
const STREAMING_DOTS = Array.from({ length: STREAMING_DOT_COUNT }, (_, index) => {
  const angle = (index / STREAMING_DOT_COUNT) * Math.PI * 2;
  return {
    cx: 7 + STREAMING_DOT_ORBIT * Math.cos(angle),
    cy: 7 + STREAMING_DOT_ORBIT * Math.sin(angle),
  };
});

/**
 * The working arc: a ring of dots that turns while the agent is running. The dots
 * are geometry rather than a dashed stroke so the gap survives every webview and
 * the paint comes from CSS, not an SVG presentation attribute.
 */
export function StreamingGlyph({
  className,
  statusKind,
}: {
  className?: string | undefined;
  /** Set where the ring stands for a thread's status, so the mark names its kind. */
  statusKind?: string | undefined;
}) {
  const [boxClassName, glyphSize] = splitGlyphSize(className);
  return (
    <span
      aria-hidden="true"
      data-slot="glyph-box"
      data-streaming-glyph=""
      {...(statusKind === undefined ? {} : { "data-status-kind": statusKind })}
      ref={observeVisibleAnimation}
      className={cn(
        GLYPH_BOX_CLASS,
        GLYPH_BOX_SPIN_CLASS,
        "motion-safe:[animation-duration:1.1s]",
        statusKind === undefined ? RUNNING_INK_CLS : RUNNING_GLYPH_CLS,
        boxClassName,
      )}
    >
      <svg viewBox="0 0 14 14" className={cn("size-3.5", glyphSize)}>
        {STREAMING_DOTS.map((dot, index) => (
          <circle
            key={index}
            data-streaming-dot=""
            cx={dot.cx}
            cy={dot.cy}
            r={STREAMING_DOT_RADIUS}
            style={{ fill: "currentColor" }}
          />
        ))}
      </svg>
    </span>
  );
}

/**
 * The note a turn carries when it resumed after a restart. The thread's other restarts are not
 * repeated on their turns; the tooltip lists each one with its time.
 */
export function RestartNoteTrigger({
  note,
  className,
  prefix = "· ",
}: {
  note: TimelineRestartNote;
  className?: string;
  prefix?: string;
}) {
  const t = useT();
  const timestampFormat = (use(TimelineRowCtx) as { timestampFormat?: TimestampFormat } | null)
    ?.timestampFormat;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            data-restart-note=""
            className={cn(RESTART_NOTE_TRIGGER_CLS, className)}
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        {prefix}
        {note.label}
      </TooltipTrigger>
      <TooltipPopup>
        <span className={RESTART_NOTE_TITLE_CLS}>
          {note.restarts.length === 1
            ? t("Restarted once")
            : t("Restarted {count} times", { count: note.restarts.length })}
        </span>
        <ul className={RESTART_NOTE_LIST_CLS}>
          {note.restarts.map((restart) => (
            <li key={restart.at} className={RESTART_NOTE_TIME_CLS} data-restart-time="">
              {formatShortTimestamp(restart.at, timestampFormat ?? "locale")}
            </li>
          ))}
        </ul>
      </TooltipPopup>
    </Tooltip>
  );
}
