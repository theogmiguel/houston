/** Visual recipes for the `:` skill menu: its preview column and the expanded skill block. */

/** The highlighted skill's text beside the menu list; stacked under the list on narrow screens. */
export const SKILL_PREVIEW_PANE_CLS =
  "max-h-36 min-h-0 overflow-y-auto border-t border-(--border) p-2 sm:max-h-72 sm:border-t-0 sm:border-l";
export const SKILL_PREVIEW_STATUS_CLS = "text-(--houston) text-xs";
export const SKILL_PREVIEW_ERROR_CLS = "flex flex-col gap-1 text-xs";
export const SKILL_PREVIEW_ERROR_TITLE_CLS = "text-destructive";
export const SKILL_PREVIEW_ERROR_DETAIL_CLS = "text-(--houston) [overflow-wrap:anywhere]";
export const SKILL_PREVIEW_TRUNCATED_CLS =
  "border-b border-(--border) pb-1.5 text-(--houston) text-2xs leading-4";
export const SKILL_PREVIEW_BODY_CLS =
  "m-0 whitespace-pre-wrap font-mono text-(--houston) text-2xs leading-4 [overflow-wrap:anywhere]";

/** The expanded skill in the composer: a framed block, outlined when the editor selects it. */
const SKILL_BLOCK_CLS =
  "my-1 overflow-hidden rounded-(--r-ctl) border border-(--border) bg-(--raised)";
const SKILL_BLOCK_SELECTED_CLS = "border-(--houston) ring-2 ring-(--houston)/40";

export function skillBlockClass(selected: boolean): string {
  return selected ? `${SKILL_BLOCK_CLS} ${SKILL_BLOCK_SELECTED_CLS}` : SKILL_BLOCK_CLS;
}
export const SKILL_BLOCK_ROW_CLS =
  "flex min-h-7 min-w-0 items-center gap-1.5 px-2 text-headline leading-4";
export const SKILL_BLOCK_TOGGLE_CLS =
  "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-(--r-ctl) text-left text-(--t1) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const SKILL_BLOCK_CHEVRON_CLS = "size-3.5 shrink-0 text-(--houston) transition-transform";

export function skillBlockChevronClass(expanded: boolean): string {
  return expanded ? `${SKILL_BLOCK_CHEVRON_CLS} rotate-90` : SKILL_BLOCK_CHEVRON_CLS;
}
export const SKILL_BLOCK_META_CLS = "shrink-0 text-(--houston) text-xs";
export const SKILL_BLOCK_SEPARATOR_CLS = "text-(--houston) text-xs";
export const SKILL_BLOCK_ACTION_CLS =
  "shrink-0 cursor-pointer rounded-(--r-ctl) text-(--houston) text-xs outline-none hover:text-(--t1) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const SKILL_BLOCK_BODY_CLS =
  "max-h-64 max-w-full overflow-auto border-t border-(--border) px-3 py-2";
export const SKILL_BLOCK_CODE_CLS =
  "block min-h-[1lh] font-mono text-xs whitespace-pre-wrap text-inherit [overflow-wrap:anywhere]";
