import { ChevronDownIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

// Both parts read the `aria-expanded` of the nearest `group/fold` ancestor, the fold's trigger.

/** A panel row's chevron: points right while the fold is closed and down while it is open. */
export function FoldChevron() {
  return (
    <ChevronDownIcon
      aria-hidden
      className="mx-0! size-4 shrink-0 -rotate-90 text-muted-foreground transition-transform group-aria-expanded/fold:rotate-0 motion-reduce:transition-none"
    />
  );
}

/** Shown only while the fold is closed, in place of the rows it hides. */
export function FoldSummary({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums group-aria-expanded/fold:hidden",
        className,
      )}
      {...props}
    />
  );
}
