/** The grouped list of sections beside a settings page. */
export const SETTINGS_NAV_CLS =
  "w-60 shrink-0 space-y-4 overflow-y-auto border-e p-2 max-dock:hidden";
export const SETTINGS_NAV_GROUP_LABEL_CLS =
  "px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground";
/** One section in the list; `aria-current` highlights the one shown. */
export const SETTINGS_NAV_ITEM_CLS =
  "flex h-8 w-full items-center gap-2.5 rounded-(--r-ctl) px-2.5 text-start text-body text-secondary-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-(--sel) aria-[current=page]:text-foreground";
export const SETTINGS_NAV_ICON_CLS = "size-4 shrink-0 text-muted-foreground";

/** The way back from a screen to the section that opened it. */
export const SETTINGS_BACK_LINK_CLS =
  "flex shrink-0 items-center gap-1.5 rounded-sm text-body text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-phone:min-h-11";
export const SETTINGS_TITLE_CLS = "min-w-0 truncate text-lg font-semibold";
