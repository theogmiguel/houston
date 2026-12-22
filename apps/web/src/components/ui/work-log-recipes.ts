/** 12px body type for the rows nested under a work group's header: the group's tokens retarget. */
export const NESTED_WORK_TYPE_CLASS = "[--text-body--line-height:1rem] [--text-body:0.75rem]";

/** The rows of an expanded work group: flush with the header, in the nested type step. */
export const NESTED_WORK_BLOCK_CLASS = NESTED_WORK_TYPE_CLASS;

/** Ink for a run that is in progress: the running status hue, never the accent. */
export const RUNNING_INK_CLS = "text-status-running-ink";

/** The running ring when it stands for a thread status: the bright glyph step of the hue. */
export const RUNNING_GLYPH_CLS = "text-status-running";

/** The note a turn carries after a restart, and the tooltip listing each restart's time. */
export const RESTART_NOTE_TRIGGER_CLS = "min-w-0 truncate";
export const RESTART_NOTE_TITLE_CLS = "block font-medium";
export const RESTART_NOTE_LIST_CLS = "mt-0.5 flex flex-col gap-0.5";
export const RESTART_NOTE_TIME_CLS = "tabular-nums";
/** Ink of the note on a finished turn's fold line and on the running turn's working row. */
export const RESTART_NOTE_FOLD_CLS = "text-callout text-(--houston)";
export const RESTART_NOTE_WORKING_CLS = "text-(--t2)";

/** A work row read as a phrase and its value: the action in body type, the value in mono. */
export const WORK_PHRASE_CLS = "text-body text-(--t2)";
export const WORK_VALUE_CLS = "font-mono text-mono text-(--houston)";

/** The rail an open turn fold's rows hang from. */
export const TURN_FOLD_RAIL_CLS = "border-s border-(--line-strong)";
/** The line inside an open fold that marks where a steer landed. */
export const STEER_NOTE_CLS = "text-body text-muted-foreground";

/** The card that ends a failed run. */
export const RUN_FAILURE_CARD_CLS = "rounded-xl border border-(--card-edge) bg-(--raised)";
export const RUN_FAILURE_TITLE_CLS = "text-sm font-medium text-foreground";
export const RUN_FAILURE_REASON_CLS =
  "whitespace-pre-wrap wrap-anywhere text-body text-muted-foreground";
export const RUN_FAILURE_WARNING_INK_CLS = "text-warning";
export const RUN_FAILURE_ERROR_INK_CLS = "text-(--stop-ink)";

/** Marks the code block or table whose hover or focus reveals its floating actions. */
export const CODE_BLOCK_GROUP_CLS = "group/code";
/** Actions floating over a code block or table, shown while it is hovered or focused. */
export const CODE_BLOCK_FLOATING_ACTIONS_CLS =
  "rounded-md bg-secondary opacity-0 group-hover/code:opacity-100 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100";
