/** A quiet line under the limits: a provider that reports none, or a read that failed. */
export const USAGE_LIMITS_NOTE_CLS = "text-xs text-muted-foreground";
export const USAGE_PLAN_NOTE_CLS = "mt-3 text-xs break-words text-[var(--houston)]";
export const USAGE_PLAN_ACCOUNT_CLS =
  "mt-1 flex min-w-0 items-center gap-2 text-xs text-[var(--t2)]";
export const USAGE_PLAN_ACCOUNT_PLAN_CLS = "shrink-0 text-[var(--houston)]";

/** The sidebar Usage button's tooltip. The width matches the account rows of the Usage screen. */
export const USAGE_SUMMARY_CLS = "flex w-64 max-w-[calc(100vw-2rem)] flex-col gap-2.5";
export const USAGE_SUMMARY_GROUP_CLS = "flex min-w-0 flex-col gap-1.5";
export const USAGE_SUMMARY_HEADING_CLS = "flex min-w-0 items-baseline gap-1.5 font-medium";
export const USAGE_SUMMARY_NAME_CLS = "min-w-0 truncate";
export const USAGE_SUMMARY_PLAN_CLS = "shrink-0 font-normal text-muted-foreground";
// Redacted like the composer banner; the tooltip takes no click, so it cannot be revealed here.
export const USAGE_SUMMARY_EMAIL_CLS =
  "font-mono text-2xs font-normal text-muted-foreground blur-xs select-none";
export const USAGE_SUMMARY_ROW_CLS = "flex flex-col gap-1";
export const USAGE_SUMMARY_ROW_HEAD_CLS = "flex items-baseline justify-between gap-3";
export const USAGE_SUMMARY_LABEL_CLS = "min-w-0 truncate text-muted-foreground";
export const USAGE_SUMMARY_PERCENT_CLS = "shrink-0 font-medium tabular-nums";
export const USAGE_SUMMARY_TRACK_CLS = "h-[3px] overflow-hidden rounded-full bg-muted";
export const USAGE_SUMMARY_FILL_CLS = "h-full rounded-full";
export const USAGE_SUMMARY_RESET_CLS = "truncate text-muted-foreground tabular-nums";
export const USAGE_SUMMARY_MORE_CLS =
  "rounded-md border border-dashed border-border px-2 py-1 text-muted-foreground";
