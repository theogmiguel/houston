/** A pickable icon or emoji; `aria-pressed` marks the chosen one. */
export const WORKSPACE_ICON_TILE_CLS =
  "flex aspect-square cursor-pointer items-center justify-center rounded-md border border-transparent outline-none hover:bg-(--hover) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:border-border aria-pressed:bg-(--sel)";
export const WORKSPACE_ICON_EMOJI_TILE_CLS = `${WORKSPACE_ICON_TILE_CLS} text-xl`;
/** A color choice: a ring around a dot filled with the text color the color class sets. */
export const WORKSPACE_ICON_SWATCH_CLS =
  "flex size-6 cursor-pointer items-center justify-center rounded-full border border-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:border-foreground/64";
export const WORKSPACE_ICON_SWATCH_DOT_CLS = "size-4 rounded-full bg-current";
export const WORKSPACE_ICON_NO_MATCH_CLS = "py-8 text-center text-sm text-muted-foreground";
export const WORKSPACE_ICON_HINT_CLS = "text-xs text-muted-foreground";
export const WORKSPACE_ICON_ERROR_HINT_CLS = "text-xs text-destructive-foreground";
