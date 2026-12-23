/** Visual recipes for the open pull request page. */

export const PR_PAGE_CLS = "bg-background";

export const PR_TITLE_CLS = "text-title font-semibold text-balance wrap-break-word text-foreground";
export const PR_META_CLS = "text-xs text-muted-foreground";
export const PR_META_DOT_CLS = "text-muted-foreground/50";
export const PR_META_MONO_CLS = "font-mono";
export const PR_META_LINK_CLS =
  "cursor-pointer rounded-sm text-foreground/80 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const PR_STATE_OPEN_CLS = "text-(--ok-ink)";

export const PR_TAB_CLS =
  "cursor-pointer rounded-(--r-ctl) text-body text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-(--sel) aria-[current=page]:text-foreground";
export const PR_TAB_COUNT_CLS = "text-xs text-muted-foreground tabular-nums";
export const PR_TAB_OK_CLS = "text-(--ok)";
export const PR_TAB_BAD_CLS = "text-destructive-foreground";
export const PR_TAB_PENDING_CLS = "text-(--warn)";

export const PR_HAIRLINE_CLS = "h-px bg-(--divider)";
export const PR_MUTED_CLS = "text-xs text-muted-foreground";
export const PR_BODY_CLS = "text-body text-foreground";
export const PR_WARNING_CLS =
  "rounded-(--r-ctl) border border-warning/30 bg-warning-surface text-xs";

/** One line of activity: a commit, an event, a folded conversation. */
export const PR_ACTIVITY_LINE_CLS = "text-body text-muted-foreground";
export const PR_ACTIVITY_BUTTON_CLS =
  "cursor-pointer rounded-(--r-ctl) text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const PR_ACTIVITY_STRONG_CLS = "font-medium text-foreground";
export const PR_ACTIVITY_META_CLS = "text-xs text-muted-foreground tabular-nums";
export const PR_APPROVED_CLS = "text-(--ok-ink)";
export const PR_CHANGES_CLS = "text-destructive-foreground";
/** Row controls that stay out of the way until the row is in use. */
export const PR_ROW_ACTIONS_CLS =
  "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100 max-phone:opacity-100";

/** A review conversation on a line: where, the code, what was said, what to do. */
export const PR_THREAD_CARD_CLS =
  "overflow-hidden rounded-(--r-group) border border-(--card-edge) text-body";
export const PR_THREAD_PATH_CLS = "font-mono text-xs text-muted-foreground";
export const PR_THREAD_FILE_CLS = "text-foreground";
export const PR_PENDING_CARD_CLS = "border-dashed";
/** A failing check, set apart from the ones that only need a line. */
export const PR_CHECK_CARD_CLS = "rounded-(--r-group) border border-(--card-edge) text-body";

export const PR_DOCK_CLS =
  "pointer-events-auto rounded-2xl border border-(--card-edge) bg-(--composer) shadow-xs";

export const PR_WRAP_CLS = "wrap-break-word";
export const PR_SR_ONLY_CLS = "sr-only";
export const PR_GROUP_CLS = "group";
export const PR_WHO_CLS = "size-5 text-2xs";
