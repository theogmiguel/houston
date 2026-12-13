import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { PopoverPopup } from "./popover";

/** The waiting line's ink and glyph rhythm; the caller adds its layout. */
export const THREAD_WAITING_LINE_CLS = "items-center gap-1.5 text-xs text-muted-foreground";

/** The child list beside the row it explains, wide enough for a title and its state. */
const THREAD_WAITING_POPOVER_CLS = "max-w-[min(30rem,calc(100vw-2rem))] whitespace-normal";

/** The line as the button that opens its child list. */
export const THREAD_WAITING_TRIGGER_CLS = "rounded-sm text-left hover:text-foreground";

/** One waiting child: its title at the start, its state and elapsed time at the end. */
export function ThreadWaitingChildRow({
  className,
  title,
  state,
  elapsed,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  readonly title: string;
  readonly state: string;
  readonly elapsed: string | null;
}) {
  return (
    <button
      type="button"
      className={cn(
        "flex w-full min-w-0 items-baseline gap-2 rounded-sm px-1 py-0.5 text-left text-xs hover:bg-hover focus-visible:bg-hover",
        className,
      )}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {state}
        {elapsed === null ? null : ` · ${elapsed}`}
      </span>
    </button>
  );
}

/** The popover body of a waiting line's child list. */
export function ThreadWaitingPopoverContent({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <PopoverPopup
      aria-label={label}
      tooltipStyle
      side="bottom"
      className={THREAD_WAITING_POPOVER_CLS}
    >
      {children}
    </PopoverPopup>
  );
}
