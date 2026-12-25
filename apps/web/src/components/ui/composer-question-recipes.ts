/** Visual recipes for the question card that takes the composer's text area. */

/** The question on one line, while its options are folded away. */
export const QUESTION_FOLDED_LINE_CLS =
  "flex min-w-0 flex-1 items-center gap-1.5 self-center text-sm text-muted-foreground";
export const QUESTION_FOLDED_HEADING_CLS = "max-w-1/2 shrink-0 truncate";
export const QUESTION_FOLDED_TEXT_CLS = "min-w-0 flex-1 truncate text-foreground";

/** The whole question; a long one scrolls and leaves room for its options. */
export const QUESTION_TEXT_FRAME_CLS = "max-h-40 min-w-0 flex-1 overflow-y-auto py-1 wrap-anywhere";
export const QUESTION_TEXT_CLS = "text-sm font-medium text-foreground";

/** "2/3" beside the question. */
export const QUESTION_POSITION_CLS =
  "shrink-0 self-center px-1 text-muted-foreground text-xs tabular-nums";

/** The fold control, out of the way until the card is hovered or focused. */
export const QUESTION_CARD_CLS = "group/question flex min-w-0 flex-col";
export const QUESTION_FOLD_ON_DEMAND_CLS =
  "opacity-0 focus-within:opacity-100 group-hover/question:opacity-100 pointer-coarse:opacity-100";

export const QUESTION_OPTION_CLS =
  "group flex w-full cursor-pointer items-start gap-3 rounded-lg bg-transparent px-2.5 py-2 outline-none transition-colors duration-(--motion-feedback) hover:bg-(--hover) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-(--sel) disabled:cursor-not-allowed disabled:opacity-50 max-phone:min-h-11 max-phone:items-center";
export const QUESTION_OPTION_LABEL_CLS = "text-sm text-foreground";
export const QUESTION_OPTION_DETAIL_CLS = "text-muted-foreground text-xs";
