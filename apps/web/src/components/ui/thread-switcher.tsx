import type { HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

/**
 * The paint of the Ctrl+Tab thread switcher: a dimmed layer over the window and a popover-grade
 * list centred on it. `threads/ThreadSwitcher` places these and owns no visual recipe of its own.
 */

/**
 * The dim layer. A press on it cancels the switcher, so it takes the pointer. The list centres
 * between `--thread-switcher-inset-left` and `--thread-switcher-inset-right` (the window's own
 * edges when unset).
 */
export function ThreadSwitcherBackdrop({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "dialog-backdrop fixed inset-0 z-110 flex items-center justify-center py-4 pr-[calc(1rem+var(--thread-switcher-inset-right,0px))] pl-[calc(1rem+var(--thread-switcher-inset-left,0px))] [--dialog-scrim:color-mix(in_srgb,#000_25%,transparent)]",
        className,
      )}
      data-slot="thread-switcher-backdrop"
      {...props}
    />
  );
}

/**
 * The list's surface, in the menu's raised rung. It is a size container, so a row drops what it
 * can spare once the list is too narrow for the title to share the line.
 */
export function ThreadSwitcherList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "dropdown-glass @container flex max-h-full w-[min(34rem,100%)] flex-col gap-0.5 overflow-y-auto rounded-[var(--r-group)] p-1 text-popover-foreground",
        className,
      )}
      data-slot="thread-switcher-list"
      {...props}
    />
  );
}

/** One thread, in the menu item's size and selection colour. */
export function ThreadSwitcherRow({
  selected,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { selected: boolean }) {
  return (
    <div
      aria-selected={selected}
      className={cn(
        "flex min-h-8 cursor-pointer select-none items-center gap-3 rounded-[var(--r-selection)] px-2.5 text-body text-foreground",
        selected && "bg-[var(--sel)] text-hover-foreground",
        className,
      )}
      data-selected={selected ? "" : undefined}
      data-slot="thread-switcher-row"
      role="option"
      {...props}
    />
  );
}

/** A row's thread title. */
export function ThreadSwitcherTitle({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("min-w-0 flex-1 truncate", className)} {...props} />;
}

/** A row's project and machine, muted at its end; hidden in a list narrower than 520px. */
export function ThreadSwitcherMeta({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        "flex max-w-[55%] min-w-0 shrink-0 items-baseline gap-2 text-xs text-muted-foreground @max-[32.5rem]:hidden",
        className,
      )}
      {...props}
    />
  );
}

/** The line shown when no thread has taken focus yet. */
export function ThreadSwitcherEmpty({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("px-2.5 py-2 text-body text-muted-foreground", className)}
      role="status"
      {...props}
    />
  );
}
