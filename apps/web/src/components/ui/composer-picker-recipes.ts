/** The model trigger's group marker, so its effort suffix can react to hover and open state. */
export const MODEL_TRIGGER_GROUP_CLASS = "group/model-trigger";
/** The composer's model name reads in full ink; its effort follows muted. */
export const MODEL_TRIGGER_NAME_CLASS = "text-foreground";

/**
 * The frame shared by the model list and the controls under it: 352px with the popup's border. A phone-width viewport keeps
 * the same two-part stack, so it only narrows.
 */
export const DOCKED_PICKER_FRAME_CLASS =
  "flex max-h-(--available-height) w-87.5 max-w-[calc(100vw-2rem)] flex-col overflow-hidden bg-(--surface-raised)";

/**
 * Effort, then speed and access, under one rule. A model with none of them leaves no band behind.
 */
export const DOCKED_CONTROLS_CLASS =
  "flex shrink-0 flex-col gap-1.5 border-t border-(--card-edge) p-2 not-has-[button,[data-effort-note]]:hidden";

/** The levels and other options; they scroll when a model has many. */
export const DOCKED_EFFORT_PANEL_CLASS =
  "flex max-h-40 shrink-0 flex-col overflow-y-auto overscroll-contain empty:hidden";

/** The search row under the provider tabs. */
export const MODEL_PICKER_SEARCH_CLS =
  "flex shrink-0 items-center gap-2 border-b border-(--card-edge) text-(--houston)";
export const MODEL_PICKER_LIMIT_CLS =
  "m-0 flex shrink-0 items-center gap-2 px-3.5 pt-2.5 text-(--warn-ink) text-xs";
/** The count and send button while several models are picked. */
export const MODEL_PICKER_SELECTION_CLS =
  "flex shrink-0 items-center gap-2 border-t border-(--card-edge) p-2 ps-3.5 text-(--houston) text-xs";

/** Hides a rail row's label from sight but keeps it as the row's accessible name. */
export const COMPACT_RAIL_LABEL_CLASS = "sr-only";

/** The provider name beside the search text when the rail shows icons only. */
export const PICKER_PROVIDER_NAME_CLASS = "max-w-24 shrink-0 truncate text-2xs text-(--houston)";

/** One segment of the permission modes' toggle; width and hover are the caller's. */
export const PERMISSION_SEGMENT_CLS =
  "flex h-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none data-disabled:cursor-not-allowed data-disabled:opacity-40 data-checked:bg-input/72 data-checked:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * A segmented control inside the docked picker. A segment keeps its label whole (`min-w-fit`), so
 * a narrow popup scrolls the track sideways instead of clipping text.
 */
export const PICKER_SEGMENT_TRACK_CLS =
  "flex min-w-0 overflow-x-auto rounded-(--r-ctl) bg-(--pane) p-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
export const PICKER_SEGMENT_CLS =
  "flex h-6.5 min-w-fit flex-auto cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[calc(var(--r-ctl)-2px)] px-1.5 text-(--houston) text-xs outline-none transition-colors hover:text-(--t1) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-checked:bg-(--sel) data-checked:font-medium data-checked:text-(--t1) data-disabled:cursor-not-allowed data-disabled:opacity-40 disabled:cursor-not-allowed disabled:opacity-64";
/** A footer control: a track around one or more segments, sized to its content. */
export const PICKER_CHIP_TRACK_CLS = "flex shrink-0 rounded-(--r-ctl) bg-(--pane) p-0.5";
export const PICKER_CHIP_SEGMENT_CLS = "flex-1";
/** With Ultracode beside it the speed track takes its own width, so the three stay on one row. */
export const PICKER_SPEED_TRACK_CLS = "min-w-36";
export const PICKER_FOOTER_CLS =
  "flex flex-wrap items-center gap-1.5 empty:hidden has-data-ultracode:*:[[role=radiogroup]]:min-w-0";
/** The access control: its current mode and a chevron, at the end of the row. */
export const PICKER_ACCESS_TRIGGER_CLS =
  "ms-auto flex h-7.5 cursor-pointer items-center gap-1.5 rounded-(--r-ctl) px-2 text-(--t2) text-xs outline-none hover:bg-(--hover) hover:text-(--t1) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-(--hover) [&>svg]:text-(--houston)";

/** The repository choice a multi-repository worktree starts from, sized like the branch picker. */
export const REPOSITORY_PICKER_POPUP_CLASS = "flex flex-col w-[min(22rem,calc(100vw-2rem))]";
export const REPOSITORY_PICKER_HEADER_CLASS =
  "flex min-w-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2";
export const REPOSITORY_PICKER_TITLE_CLASS = "text-xs font-medium text-foreground";
export const REPOSITORY_PICKER_LIST_CLASS =
  "min-h-0 max-h-56 overflow-y-auto overscroll-y-contain p-1";
export const REPOSITORY_PICKER_MESSAGE_CLASS = "px-2 py-3 text-xs text-muted-foreground";
export const REPOSITORY_PICKER_ROW_CLASS =
  "flex min-h-8 w-full min-w-0 cursor-pointer items-start gap-2 rounded-(--r-ctl) px-2 py-1.5 font-normal hover:bg-hover";
export const REPOSITORY_PICKER_ROW_DISABLED_CLASS = "cursor-not-allowed text-muted-foreground";
export const REPOSITORY_PICKER_NAME_CLASS =
  "min-w-0 max-w-[65%] shrink-0 text-xs font-medium text-foreground";
export const REPOSITORY_PICKER_BRANCH_CLASS =
  "min-w-0 flex-1 font-mono text-2xs text-muted-foreground";
export const REPOSITORY_PICKER_REASON_CLASS = "whitespace-normal text-2xs text-muted-foreground";
export const REPOSITORY_PICKER_BASE_SECTION_CLASS = "border-t border-border/60 px-3 py-2.5";
export const REPOSITORY_PICKER_BASE_LABEL_CLASS =
  "mb-1 flex text-2xs font-medium text-muted-foreground";
export const REPOSITORY_PICKER_ICON_CLASS = "size-3 shrink-0 text-icon-muted";

/**
 * The `@ / $ #` list: the composer growing upward. It ends where the composer's card starts (the
 * layer overlaps the card by 1rem and a pixel) and sits 14px inside its edges.
 */
export const COMPOSER_MENU_CLS =
  "flex min-h-0 flex-col overflow-hidden rounded-t-xl border border-b-0 border-(--card-edge) bg-(--surface-raised) shadow-(--shadow-1)";
export const COMPOSER_MENU_ROW_CLS =
  "flex h-8 min-h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-(--r-ctl) px-2 py-0 text-body sm:text-body hover:bg-(--hover)! data-[active=true]:bg-(--sel)! data-[active=true]:text-(--t1)!";
export const COMPOSER_MENU_ICON_SLOT_CLS =
  "grid size-4 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5";
export const COMPOSER_MENU_NAME_CLS = "max-w-[70%] shrink-0 truncate";
export const COMPOSER_MENU_NOTE_CLS = "min-w-0 truncate text-muted-foreground text-xs";
export const COMPOSER_MENU_END_CLS = "ms-auto shrink-0 ps-2 text-muted-foreground text-xs";
/** The one-line empty and loading states, as tall as a row so the list does not jump. */
export const COMPOSER_MENU_STATUS_CLS =
  "m-1.5 flex h-8 items-center truncate px-2 text-body text-muted-foreground";
