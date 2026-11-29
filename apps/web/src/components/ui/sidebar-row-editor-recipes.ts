/** Recipes of the sidebar row editor in Settings: captions, lanes, item chips and the height choice. */

export const ROW_EDITOR_MUTED_CLS = "text-muted-foreground";
export const ROW_EDITOR_CAPTION_CLS = "text-xs text-muted-foreground";

export const ROW_EDITOR_LANE_CLS =
  "flex min-h-11 items-center gap-3 rounded-(--r-group) px-3 py-1.5";
export const ROW_EDITOR_LANE_SHOWN_CLS = "bg-(--field)";
export const ROW_EDITOR_LANE_HIDDEN_CLS = "border border-dashed border-border";
/** A lane the dragged chip is over. */
export const ROW_EDITOR_LANE_OVER_CLS = "bg-hover ring-1 ring-ring/50 ring-inset";
/** A lane that refuses the dragged chip. */
export const ROW_EDITOR_LANE_REFUSED_CLS = "opacity-50";

export const ROW_EDITOR_HANDLE_CLS =
  "flex min-w-0 flex-1 cursor-grab touch-none items-center rounded-(--r-ctl) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing";

export const ROW_EDITOR_CHIP_CLS =
  "inline-flex h-7 max-w-64 items-center rounded-(--r-ctl) border border-border bg-(--card) pe-0.5";
export const ROW_EDITOR_CHIP_SPACER_CLS = "min-w-24 flex-1 border-dashed";
/** The chip being dragged leaves a faint copy behind. */
export const ROW_EDITOR_CHIP_DRAGGING_CLS = "opacity-40";
/** The copy that follows the pointer. */
export const ROW_EDITOR_CHIP_LIFTED_CLS =
  "rounded-(--r-ctl) border border-border bg-(--raised) shadow-(--shadow-1)";
export const ROW_EDITOR_SPACER_FACE_CLS =
  "flex h-6 w-full items-center justify-center px-2 text-xs text-muted-foreground";
/** The muted form label and chevron that open an item's menu, at the end of a chip. */
export const ROW_EDITOR_FORM_TRIGGER_CLS =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-(--r-badge) ps-1 pe-1 text-xs text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-hover";

export const ROW_EDITOR_CHOICE_CLS =
  "flex cursor-pointer items-center gap-3 rounded-(--r-group) border p-2.5 text-sm";
export const ROW_EDITOR_CHOICE_ON_CLS = "border-(--line-strong) bg-hover";
export const ROW_EDITOR_CHOICE_OFF_CLS = "border-border";

export const ROW_EDITOR_SKETCH_CLS =
  "flex w-24 shrink-0 flex-col gap-1 rounded-(--r-ctl) bg-(--field) p-1.5 ring-1 ring-border ring-inset";
export const ROW_EDITOR_SKETCH_ROW_CLS =
  "flex flex-col gap-1 rounded-(--r-badge) bg-(--card) px-2 py-1.5 ring-1 ring-border ring-inset";
export const ROW_EDITOR_SKETCH_BAR_CLS = "h-1 rounded-full";

/** The box the sample cards scroll in. */
export const ROW_EDITOR_PREVIEW_BOX_CLS =
  "flex max-h-48 sm:max-h-96 justify-center overflow-y-auto overscroll-contain rounded-(--r-group) border border-border bg-(--content) px-4 py-3";

export const ROW_EDITOR_CHIP_FACE_CLS =
  "inline-flex h-7 max-w-56 min-w-0 items-center gap-1.5 ps-1 pe-2 text-xs";

/** `on` picks `then`, else `otherwise`; keeps a state's class out of the call site's own markup. */
export function rowEditorWhen(on: boolean, then: string, otherwise = ""): string {
  return on ? then : otherwise;
}
