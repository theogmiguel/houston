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

/** Marks the code block or table whose hover or focus reveals its floating actions. */
export const CODE_BLOCK_GROUP_CLS = "group/code";
/** Actions floating over a code block or table, shown while it is hovered or focused. */
export const CODE_BLOCK_FLOATING_ACTIONS_CLS =
  "rounded-md bg-secondary opacity-0 group-hover/code:opacity-100 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100";
