/** Focus ring of every line of the work log that can be pressed. */
export const WORK_LOG_FOCUS_RING_CLS =
  "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** One line: icon, label and what trails it. */
export const WORK_LOG_LINE_CLS =
  "flex min-h-6 min-w-0 gap-1.5 text-sm leading-relaxed select-none [&_*]:select-none";

/** The icon box lines up with the capitals of the label, on the first line of a wrapped one too. */
export const WORK_LOG_ICON_CLS = "relative min-w-6 shrink-0 leading-0";
export const WORK_LOG_ICON_BOX_CLS =
  "inline-block h-6 min-w-6 overflow-hidden align-[calc(0.5cap_-_0.75rem)]";
export const WORK_LOG_LABEL_CLS = "min-w-0 flex-1 text-secondary-label";

/** A wrapped label with no spaces still has to break, or the lane clips it unmarked. */
export const WORK_LOG_LABEL_WRAP_CLS = "wrap-anywhere";
export const WORK_LOG_LABEL_CLIP_CLS = "truncate [&_*]:whitespace-nowrap";
export const WORK_LOG_BESIDE_CLS =
  "mr-auto flex max-w-1/2 shrink-0 flex-wrap items-baseline gap-x-1.5";
export const WORK_LOG_ROW_CLS =
  "group/timeline-row relative w-full min-w-0 rounded-md px-0.5 text-left transition-colors";

/** Space after a block of the work log. A group header leaves none before its content. */
export const WORK_LOG_BLOCK_CLS = {
  standalone: "pb-2",
  "group-header": "pb-0",
  "group-content": "pb-1",
} as const;

/** What a row opens to show. */
export const WORK_LOG_DETAILS_CLS = {
  text: "ms-7 flex max-h-96 cursor-auto flex-col gap-3 overflow-auto px-0.5 py-1 select-text",
  panel: "ms-1 mt-0.5 mb-1.5 cursor-auto pb-2",
  "compact-panel": "ms-1 my-0.5 cursor-auto",
  media: "ms-1 mt-1 cursor-auto",
} as const;

/** Reveals the subagent lines past the first few. */
export const SHOW_MORE_CLS =
  "ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** The glyph of a tool, thought or lifecycle row. */
export const WORK_GLYPH_CLS = "block size-4 shrink-0 stroke-2";
export const WORK_GLYPH_MUTED_CLS = "size-4 shrink-0 stroke-2 text-icon-muted";
export const WORK_GLYPH_BOX_MUTED_CLS = "flex size-4 items-center justify-center text-icon-muted";
export const WORKING_TIMER_CLS = "tabular-nums";

/** A long group scrolls inside its own box. */
export const WORK_GROUP_SCROLLER_CLS =
  "scrollbar-gutter-stable scroll-py-6 overflow-x-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** The "Working for" and "Worked for" lines when they open something. */
export const WORK_DISCLOSURE_CLS =
  "flex min-w-0 cursor-pointer select-none items-center gap-1 rounded-md px-1 max-phone:px-0 text-sm leading-relaxed text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** The line at the end of a running turn. */
export const WORKING_ROW_CLS = "border-b border-border/60 pb-2 pt-1 select-none";
export const WORKING_LINE_CLS =
  "flex min-w-0 gap-2 text-sm leading-relaxed text-muted-foreground tabular-nums";
export const WORKING_LABEL_CLS = "relative shrink-0 overflow-hidden whitespace-nowrap";

/** What the agent is doing now; pressing it opens the group. */
export const LIVE_WORK_TOGGLE_CLS =
  "group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";
export const LIVE_THOUGHT_TOGGLE_CLS =
  "group/live-work flex w-full max-w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";
export const LIVE_ACTIVITY_CLS =
  "relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed";
export const LIVE_ACTIVITY_INK_CLS = "text-foreground";
export const LIVE_ACTIVITY_GLYPH_CLS = "text-icon-muted";
export const LIVE_ACTIVITY_SHINE_CLS = "live-tool-shine relative";
export const LIVE_THOUGHT_CLS = "line-clamp-4 w-fit text-start";
export const WORK_ENTRY_LINE_CLS =
  "flex w-full min-w-0 items-baseline gap-1.5 text-sm leading-relaxed";
export const WORK_ENTRY_INK_CLS = "text-foreground";
export const WORK_ENTRY_MUTED_CLS = "text-muted-foreground";

/** The chevron of a closed step shows while the row is hovered or focused. */
export const WORK_ENTRY_CHEVRON_HIDDEN_CLS =
  "opacity-0 transition-opacity group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100 pointer-coarse:opacity-100";
export const WORK_ENTRY_CHEVRON_CLS =
  "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200";
export const WORK_ENTRY_CHEVRON_OPEN_CLS = "rotate-90";
export const WORK_ENTRY_TIME_CLS = "leading-6";

/** A run that failed, or that hit a usage limit. */
export const RUN_FAILURE_MESSAGE_CLS =
  "ms-7.5 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80";
export const RUN_FAILURE_TITLE_CLS = "text-sm font-medium";
export const RUN_FAILURE_TONE_CLS = {
  warning: { glyph: "text-warning", title: "text-warning-foreground" },
  error: { glyph: "text-destructive", title: "text-destructive-foreground" },
} as const;
export const LIFECYCLE_LABEL_CLS = "wrap-anywhere";
export const LIFECYCLE_DETAIL_CLS = "whitespace-pre-wrap opacity-70";

/** One line per subagent: title, machine, last step, status. */
export const SUBAGENT_TITLE_CLS = "min-w-0 truncate font-medium text-foreground";
export const SUBAGENT_MACHINE_CLS = "max-w-1/3 truncate text-muted-foreground";
export const SUBAGENT_ATTENTION_CLS = "shrink-0 text-xs text-warning-foreground";
export const SUBAGENT_STATUS_CLS =
  "flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums";
export const SUBAGENT_FAILED_CLS = "text-destructive-foreground";
export const SUBAGENT_FAILED_GLYPH_CLS = "size-3.5 text-destructive";
export const SUBAGENT_DONE_GLYPH_CLS = "size-3.5 text-success";
export const SUBAGENT_GLYPH_CLS = {
  plain: "size-4 text-icon-muted",
  avatar: "size-3.5 text-muted-foreground",
} as const;
