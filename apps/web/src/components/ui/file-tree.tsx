import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

/** A row of a file tree; `indent` is the start padding in pixels. */
export function FileTreeRow({
  selected,
  indent,
  dimmed,
  chevron,
  children,
  ...props
}: Omit<ComponentProps<"button">, "className" | "style"> & {
  readonly selected: boolean;
  readonly indent: number;
  readonly dimmed?: boolean | undefined;
  /** The disclosure slot; `null` keeps its width, omitted drops it. */
  readonly chevron?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      {...props}
      className={cn(
        "mx-1.5 flex h-7 w-[calc(100%-0.75rem)] shrink-0 cursor-pointer items-center gap-1.5 rounded-(--r-ctl) border-0 bg-transparent pe-2 text-start text-body outline-none max-phone:mx-0 max-phone:h-11 max-phone:w-full max-phone:rounded-none max-phone:pe-4 max-phone:text-sm text-[var(--t1)] hover:bg-[var(--hover)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected && "bg-[var(--sel)]",
      )}
      style={{ paddingInlineStart: indent, opacity: dimmed ? 0.5 : undefined }}
    >
      {chevron === undefined ? null : (
        <span className="flex w-[13px] shrink-0 items-center justify-center text-[var(--houston)]">
          {chevron}
        </span>
      )}
      {children}
    </button>
  );
}

/** Names a group of rows above or below another. */
export function FileTreeCaption({
  spaced,
  children,
}: {
  readonly spaced?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <p
      role="presentation"
      className={cn("px-3 py-1 text-caption text-muted-foreground", spaced && "pt-3")}
    >
      {children}
    </p>
  );
}
