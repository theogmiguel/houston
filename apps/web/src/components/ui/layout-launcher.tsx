import type { ComponentPropsWithRef, HTMLAttributes, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Kbd } from "./kbd";

/**
 * The paint of the new-tab launcher: project chips, the composer and two lists of rows. Feature components in
 * `layout/` place these and own no visual recipe of their own.
 */

/** Fills a pane and centres the launcher list, scrolling when the pane is short. */
export function LayoutLauncherFrame({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto scrollbar-gutter-both px-4",
        className,
      )}
      {...props}
    />
  );
}

export function LayoutLauncherList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("@container flex w-full max-w-168 flex-col py-6 text-left", className)}
      {...props}
    />
  );
}

/** Holds the composer's height while its draft is being made, so the rows do not move. */
export function LayoutLauncherComposerSpace() {
  return <div aria-hidden className="h-26 shrink-0" />;
}

/** The two lists under the composer: side by side, one under the other when the pane is narrow. */
export function LayoutLauncherColumns({ children }: { children: ReactNode }) {
  return (
    <div className="@container w-full">
      <div className="mt-7 grid grid-cols-1 gap-x-6 gap-y-5 @lg:grid-cols-2">{children}</div>
    </div>
  );
}

export function LayoutLauncherColumn({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="list" aria-label={title} className="@container flex min-w-0 flex-col self-start">
      <div role="presentation" className="truncate px-2.5 pb-1 text-caption text-muted-foreground">
        {title}
      </div>
      {children}
    </div>
  );
}

export function LayoutLauncherChips(props: HTMLAttributes<HTMLDivElement>) {
  return <div className="flex min-w-0 flex-wrap items-center gap-0.5 px-1 pb-2.5" {...props} />;
}

export function LayoutLauncherChip({
  active = false,
  className,
  ...props
}: ComponentPropsWithRef<"button"> & { active?: boolean }) {
  const disabled = props["aria-disabled"] === true;
  return (
    <button
      type="button"
      data-layout-launcher-chip=""
      className={cn(
        "flex h-7 max-w-56 shrink-0 items-center gap-1.5 rounded-(--r-ctl) px-2.5 text-body outline-none transition-colors duration-(--motion-feedback) ease-standard focus-visible:ring-2 focus-visible:ring-(--accent-ink) focus-visible:ring-inset motion-reduce:transition-none",
        active ? "bg-(--sel) text-foreground" : "text-muted-foreground",
        disabled ? "cursor-default opacity-60" : "cursor-pointer",
        !active && !disabled && "hover:bg-hover",
        className,
      )}
      {...props}
    />
  );
}

export function LayoutLauncherRow({
  icon,
  label,
  detail,
  shortcut,
  disabledReason,
  onSelect,
}: {
  icon: ReactNode;
  label: string;
  detail?: string | undefined;
  /** The app-wide shortcut that does the same, when one is bound; it hides in a narrow pane. */
  shortcut?: string | null | undefined;
  /** Says why the row cannot be used; the row stays visible and does nothing. */
  disabledReason?: string | undefined;
  onSelect: () => void;
}) {
  const disabled = disabledReason !== undefined;
  return (
    <button
      type="button"
      role="listitem"
      data-layout-launcher-row=""
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onSelect}
      className={cn(
        "flex h-8 w-full items-center gap-2.5 rounded-(--r-selection) px-2.5 text-left text-body outline-none transition-colors duration-(--motion-feedback) ease-standard hover:bg-hover focus-visible:ring-2 focus-visible:ring-(--accent-ink) focus-visible:ring-inset motion-reduce:transition-none",
        disabled ? "cursor-default text-muted-foreground opacity-60" : "cursor-pointer",
      )}
    >
      <span className="grid size-4 shrink-0 place-items-center text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {(disabledReason ?? detail) ? (
        <span className="sr-only min-w-0 max-w-1/2 truncate text-caption text-muted-foreground @xs:not-sr-only">
          {disabledReason ?? detail}
        </span>
      ) : null}
      {shortcut && !disabled ? <Kbd className="hidden @xs:inline-flex">{shortcut}</Kbd> : null}
    </button>
  );
}
