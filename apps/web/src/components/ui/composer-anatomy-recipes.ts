/** Visual recipes for the composer's chrome: trays, the context tab and status cards. */

/** The single workspace chip that replaces the checkout, branch and access controls. */
/**
 * The chip is as wide as its content: icon, 4px, label, 4px, chevron. It never shrinks: when a
 * compact toolbar is too narrow for the label, the composer drops the label (the chip keeps its
 * icon and chevron) instead of cutting it down to a stub.
 */
export const CONTEXT_CHIP_TRIGGER_CLS = "shrink-0 justify-start gap-1!";
/** A choice the thread has already made: the chip's shape without its hover or chevron. */
export const CONTEXT_CHIP_LOCKED_CLS =
  "h-7 max-w-[48%] gap-1 rounded-md border border-transparent px-1.75 text-xs font-normal text-foreground/70 sm:h-6 dark:text-muted-foreground";
export const CONTEXT_CHIP_BRANCH_CLS = "min-w-0 max-w-[28ch] truncate text-xs";
/** A chip label that dropped to its icon: out of sight, still the chip's accessible name. */
export const CHIP_LABEL_ICON_ONLY_CLS = "sr-only";
export const CONTEXT_CHIP_CHEVRON_CLS = "size-3 shrink-0";
/** The one panel the collapsed chip opens: the three controls stacked. */
export const CONTEXT_CHIP_PANEL_CLS = "flex w-72 flex-col gap-2 p-2";

/** A real branch name reads in the mono face; the checkout label stands in as plain text. */
export const CONTEXT_CHIP_BRANCH_MONO_CLS = `${CONTEXT_CHIP_BRANCH_CLS} font-mono`;
/** A server thread's checkout control moves to the strip's environment block on wide strips. */
export const CONTEXT_RUN_HIDDEN_WIDE_CLS = "@xl/composer-surface:hidden";

/** Files held over the composer: the drop outline, drawn outside the box model. */
export const COMPOSER_DROP_TARGET_CLS =
  "bg-(--accent)/8 outline-1 outline-dashed -outline-offset-1 outline-(--accent)";
/** The bars and clock while the microphone listens. */
export const COMPOSER_RECORDING_CLS = "flex shrink-0 items-center gap-2 ps-2 text-(--accent-ink)";
/** What the recording is waiting on after it stopped. */
export const COMPOSER_RECORDING_NOTE_CLS = "text-muted-foreground text-xs";
/** Why an entry of the add menu is off, under its label. */
export const ADD_MENU_REASON_CLS = "text-muted-foreground text-xs";

/** The changes line of the composer's tray. */
export const CHANGED_FILES_BAR_CLS =
  "flex h-8.5 min-w-0 items-center gap-1 border-t border-(--card-edge) ps-1.5 pe-1.5 text-xs";
/** The expander: chevron, file count and totals. */
export const CHANGED_FILES_TOGGLE_CLS =
  "flex h-6.5 min-w-0 cursor-pointer items-center gap-2 rounded-(--r-ctl) px-1.5 whitespace-nowrap text-secondary-foreground outline-none hover:bg-(--hover) aria-expanded:bg-(--hover) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const CHANGED_FILES_REVIEW_CLS = "font-medium text-foreground";
export const CHANGED_FILES_CHEVRON_CLS = "size-3 shrink-0 text-muted-foreground";
/** The expanded file list above the row; past six files it scrolls. */
export const CHANGED_FILES_LIST_CLS =
  "flex max-h-40 flex-col overflow-y-auto border-t border-(--card-edge) p-1.5 text-xs";
export const CHANGED_FILES_ROW_CLS =
  "flex h-6.5 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left outline-none hover:bg-(--hover) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const CHANGED_FILES_ROW_ICON_CLS = "size-3 shrink-0 text-muted-foreground";
export const CHANGED_FILES_ROW_DIR_CLS = "min-w-0 truncate text-muted-foreground";
export const CHANGED_FILES_ROW_NAME_CLS = "shrink-0 text-foreground";
export const CHANGED_FILES_ROW_STAT_CLS = "ms-auto shrink-0 ps-2";

/** One queued message: a line of the composer's tray. */
export const QUEUE_ROW_CLS = "group/queued flex min-w-0 flex-col border-t border-(--card-edge)";

/**
 * The row under the composer card (checkout, branch, access): no frame, quiet text buttons in the
 * muted label ink; a branch name keeps the sans face.
 */
export const CONTEXT_TAB_CLS =
  "group/composer-context relative z-0 mt-1.5 flex min-w-0 items-center gap-px overflow-x-clip px-1.5 text-muted-foreground text-xs " +
  "[&_[data-composer-context-control]]:max-w-none! [&_[data-composer-context-control]]:h-7! [&_[data-composer-context-control]]:rounded-(--r-ctl)! [&_[data-composer-context-control]]:border-0! [&_[data-composer-context-control]]:px-2! [&_[data-composer-context-control]]:font-normal [&_[data-composer-context-control]]:text-muted-foreground! [&_[data-composer-context-control]]:text-xs! " +
  "[&_[data-composer-label]]:font-normal [&_[data-composer-label]]:text-muted-foreground " +
  "[&_[data-composer-label]_*]:font-sans";

/** One running item listed by the blocked-send card. */
export const COMPOSER_BACKGROUND_WORK_ROW_CLS =
  "flex min-w-0 items-center gap-2 text-xs text-muted-foreground";
/** The kind of work, set apart from its description. */
export const COMPOSER_BACKGROUND_WORK_KIND_CLS = "shrink-0 font-mono text-2xs uppercase";
/** The elapsed time at the row's edge. */
export const COMPOSER_BACKGROUND_WORK_ELAPSED_CLS = "shrink-0 tabular-nums";
