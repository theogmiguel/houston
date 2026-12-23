/** Visual recipes for the model picker's provider column. */

/**
 * The provider tabs above the search field: icons, with the open tab also saying its name. The
 * tabs scroll when they overflow; the add tab stays at the end.
 */
export const MODEL_PICKER_SIDEBAR_CLS = "flex w-full shrink-0 items-center";
export const MODEL_PICKER_SIDEBAR_SCROLL_CLS =
  "min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
export const MODEL_PICKER_TAB_TRACK_CLS = "relative flex items-center gap-1 p-1.5";
export const MODEL_PICKER_ADD_SLOT_CLS = "shrink-0 p-1.5 ps-0";
export const MODEL_PICKER_TAB_CLS =
  "relative isolate flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs text-(--houston) transition-colors hover:bg-(--hover) hover:text-(--t1) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none aria-pressed:bg-(--sel) aria-pressed:ps-2 aria-pressed:pe-2.5 aria-pressed:font-medium aria-pressed:text-(--t1)";
export const MODEL_PICKER_TAB_NAME_CLS = "max-w-28 truncate";
export const MODEL_PICKER_TAB_DISABLED_CLS =
  "cursor-not-allowed opacity-50 hover:bg-transparent hover:text-(--houston)";
export const MODEL_PICKER_TAB_DOT_CLS =
  "pointer-events-none absolute end-0.5 bottom-0.5 z-40 size-1.5 rounded-full bg-(--warn-ink)";

/** The labelled row recipes below serve the phone sheet's provider chips. */
export const MODEL_PICKER_SIDEBAR_FAVORITES_CLS =
  "relative isolate flex h-7 w-full cursor-pointer items-center gap-1.75 rounded-md px-2 text-left text-xs text-(--t2) transition-colors hover:bg-(--hover) hover:text-(--t1) focus-visible:bg-(--hover) focus-visible:text-(--t1) focus-visible:outline-none aria-pressed:bg-(--sel) aria-pressed:text-(--t1)";
export const MODEL_PICKER_SIDEBAR_LABEL_CLS = "min-w-0 flex-1 truncate leading-tight";
export const MODEL_PICKER_SIDEBAR_ROW_CLS =
  "relative isolate flex w-full cursor-pointer items-center gap-1.75 rounded-md px-2 text-left text-xs text-(--t2) transition-colors hover:bg-(--hover) hover:text-(--t1) focus-visible:bg-(--hover) focus-visible:text-(--t1) focus-visible:outline-none aria-pressed:bg-(--sel) aria-pressed:text-(--t1)";
export const MODEL_PICKER_SIDEBAR_ROW_DISABLED_CLS =
  "cursor-not-allowed text-(--houston) hover:bg-transparent";
export const MODEL_PICKER_SIDEBAR_NAME_CLS = "flex min-w-0 flex-1 flex-col leading-tight";
/** A long provider name wraps to two lines instead of truncating. */
export const MODEL_PICKER_SIDEBAR_NAME_TEXT_CLS = "line-clamp-2 break-words";
export const MODEL_PICKER_SIDEBAR_REASON_CLS = "truncate text-(--houston) text-2xs";

/** A phone sheet lays the provider column out as one scrolling row above the model list. */
export const MODEL_PICKER_SIDEBAR_PHONE_CLS =
  "flex w-full shrink-0 items-center overflow-hidden border-b border-border bg-(--pane-head)";
export const MODEL_PICKER_SIDEBAR_PHONE_TRACK_CLS = "relative flex gap-1 px-4 py-1";
export const MODEL_PICKER_SIDEBAR_PHONE_ROW_CLS = "h-11 w-auto shrink-0 px-3 text-sm";
