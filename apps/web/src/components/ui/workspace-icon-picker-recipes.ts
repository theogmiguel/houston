/** Live sidebar-heading preview bar at the top of the workspace icon picker. */
export const WORKSPACE_ICON_PREVIEW_CLS =
  "flex items-center gap-2 rounded-lg border border-border/70 bg-sidebar/60 px-3 py-2";
export const WORKSPACE_ICON_PREVIEW_CHEVRON_CLS = "size-3 shrink-0 rotate-90 text-secondary-label";
export const WORKSPACE_ICON_PREVIEW_NAME_CLS =
  "min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground";

/** A pickable icon or emoji; unselected icons stay neutral, and `aria-pressed` highlights the chosen one. */
export const WORKSPACE_ICON_TILE_CLS =
  "flex aspect-square cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors duration-(--motion-feedback) ease-standard outline-none hover:bg-(--hover) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:border-current/25";
export const WORKSPACE_ICON_TILE_SELECTED_CLS = "hover:text-current";

export function workspaceIconTileCls(selected: boolean, colorClassName: string): string {
  return selected
    ? `${WORKSPACE_ICON_TILE_CLS} ${colorClassName} ${WORKSPACE_ICON_TILE_SELECTED_CLS}`
    : WORKSPACE_ICON_TILE_CLS;
}
export const WORKSPACE_ICON_EMOJI_TILE_CLS =
  "flex aspect-square cursor-pointer items-center justify-center rounded-md border border-transparent text-xl transition-colors duration-(--motion-feedback) ease-standard outline-none hover:bg-(--hover) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:border-border aria-pressed:bg-(--sel)";
/** A color choice: a dot filled with the text color the color class sets, ringed when selected. */
export const WORKSPACE_ICON_SWATCH_CLS =
  "flex size-6 cursor-pointer items-center justify-center rounded-full border border-transparent transition-transform duration-(--motion-feedback) ease-standard outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:scale-105 aria-pressed:border-foreground/75 aria-pressed:bg-(--hover)";
export const WORKSPACE_ICON_SWATCH_DOT_CLS = "size-4 rounded-full bg-current";
export const WORKSPACE_ICON_NO_MATCH_CLS = "py-8 text-center text-sm text-muted-foreground";
export const WORKSPACE_ICON_HINT_CLS = "text-xs text-muted-foreground";
export const WORKSPACE_ICON_ERROR_HINT_CLS = "text-xs text-destructive-foreground";
