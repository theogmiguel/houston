/** Visual recipes for the thread details card and the blocks inside it. */

/** The card's own surface: docked beside the conversation, or floating as a popover. */
export const DETAILS_CARD_CLS =
  "isolate contain-paint grid max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden";
export const DETAILS_CARD_INLINE_CLS = "rounded-xl border border-(--card-edge) bg-(--composer)";
export const DETAILS_CARD_POPOVER_CLS =
  "max-h-[min(calc(100dvh-6.5rem),calc(var(--available-height,100dvh)-1rem))] rounded-xl bg-(--surface-raised) shadow-(--shadow-1)";

/** The delivery block: what the branch holds, one line of facts, then the next step. */
export const DELIVERY_TITLE_CLS = "text-body font-medium text-foreground";
export const DELIVERY_GLYPH_CLS = "text-muted-foreground";
export const DELIVERY_LINE_CLS =
  "flex min-h-4 min-w-0 items-start gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0";
export const DELIVERY_FACTS_CLS = "min-w-0 wrap-break-word";
export const DELIVERY_BAD_CLS = "text-destructive-foreground";
export const DELIVERY_BAD_FACTS_CLS = `${DELIVERY_FACTS_CLS} ${DELIVERY_BAD_CLS}`;
export const DELIVERY_ERROR_CLS = "text-xs text-destructive-foreground";
/** Stands in for the buttons while a git action runs or has just succeeded. */
export const DELIVERY_ACTIVITY_CLS = "flex min-h-7 items-center gap-2 rounded-md bg-hover px-2";
export const DELIVERY_ELAPSED_CLS = "shrink-0 text-2xs tabular-nums text-muted-foreground";

/** Loading bars: the title, the line of facts, the button. */
export const DELIVERY_SKELETON_TITLE_CLS = "h-2.5 w-40 rounded-full bg-muted";
export const DELIVERY_SKELETON_LINE_CLS = "h-2 w-28 rounded-full bg-muted";
export const DELIVERY_SKELETON_BUTTON_CLS = "h-7 rounded-md bg-muted";

/** The pull request's tooltip card. */
export const PR_TOOLTIP_CARD_CLS =
  "flex min-w-0 max-w-80 flex-col gap-2 px-1 py-2 text-left whitespace-normal";
export const PR_TOOLTIP_HEAD_CLS = "flex min-w-0 items-baseline gap-1.5 text-xs leading-none";
export const PR_TOOLTIP_TITLE_CLS = "min-w-0 truncate font-medium text-foreground";
export const PR_TOOLTIP_NUMBER_CLS = "shrink-0 text-muted-foreground";
export const PR_TOOLTIP_FACTS_CLS = "grid gap-1.5 pl-0.5 text-xs text-muted-foreground";
export const PR_TOOLTIP_FACT_CLS = "min-w-0 truncate text-foreground/75";
export const PR_TOOLTIP_ICON_CLS = "size-3 shrink-0 stroke-muted-foreground";
export const PR_TOOLTIP_CONFLICT_CLS = "flex min-w-0 items-start gap-2 text-destructive";

/** The watch button's eye closes on hover. */
export const PR_WATCH_REST_ICON_CLS = "in-[button:hover]:hidden";
export const PR_WATCH_HOVER_ICON_CLS = "hidden in-[button:hover]:block";

/** A list of rows that scrolls inside the card. */
export const DETAILS_SCROLL_LIST_CLS =
  "m-0 max-h-[13.5rem] list-none overflow-y-auto overscroll-contain p-0";
/** A step the agent is not on. */
export const DETAILS_TASK_REST_CLS = "text-muted-foreground";

/** A label the row's glyph already gives by sight. */
export const DETAILS_GLYPH_NAMED_CLS = "sr-only";

/** A row's quiet value at its end: a machine, a port, the next run. */
export const DETAILS_ROW_END_CLS = "ms-auto min-w-0 truncate ps-2 text-xs text-muted-foreground";
export const DETAILS_PORT_CLS =
  "col-start-2 flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground";

/** The next run gives its place to the row's controls. The row's gap to them stays out of the edge. */
export const AUTOMATION_NEXT_RUN_CLS =
  "-me-2 shrink-0 text-xs text-muted-foreground group-focus-within:hidden group-hover:hidden pointer-coarse:hidden";
export const AUTOMATION_ACTIONS_CLS =
  "flex w-0 shrink-0 items-center gap-0.5 overflow-hidden opacity-0 group-focus-within:w-auto group-focus-within:overflow-visible group-focus-within:opacity-100 group-hover:w-auto group-hover:overflow-visible group-hover:opacity-100 pointer-coarse:w-auto pointer-coarse:overflow-visible pointer-coarse:opacity-100";

/** Project scripts: the menu button floats over the first row's end until the rows are in use. */
export const SCRIPT_ROWS_CLS = "group/scripts relative flex flex-col";
export const SCRIPT_ROWS_MENU_CLS =
  "absolute end-1 top-0.5 opacity-0 group-focus-within/scripts:opacity-100 group-hover/scripts:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:top-2.5 pointer-coarse:opacity-100";
