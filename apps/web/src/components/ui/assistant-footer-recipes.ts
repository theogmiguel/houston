/** Visual recipes for the line under an answer: its actions, its time and its model. */

/** The first button's glyph, not its box, lines up with the text above. */
export const ASSISTANT_FOOTER_CLS =
  "-ms-1.25 flex items-center text-xs tabular-nums opacity-0 transition-opacity duration-(--motion-overlay-in) group-hover/assistant:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 max-phone:-ms-1.5";
/**
 * The latest answer's footer stays visible in a wide single thread. A layout pane, whatever its
 * width, and a narrow timeline keep it to hover and focus.
 */
export const ASSISTANT_FOOTER_LATEST_CLS =
  "@min-[560px]/timeline:not-in-data-[layout-pane-id]:opacity-100";
export const ASSISTANT_STATUS_CLS =
  "ms-1.25 me-1 rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground";
export const ASSISTANT_TIME_CLS = "ms-1.5 text-xs tabular-nums text-muted-foreground";
/** The model joins the time only while the answer is in use. */
export const ASSISTANT_MODEL_CLS =
  "ms-1.5 min-w-0 truncate text-callout text-muted-foreground opacity-0 transition-opacity duration-(--motion-overlay-in) group-focus-within/assistant:opacity-100 group-hover/assistant:opacity-100 pointer-coarse:opacity-100";
