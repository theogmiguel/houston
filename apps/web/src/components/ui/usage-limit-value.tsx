import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/** A usage limit figure; an emphasized one is a window that is low or used up. */
export function UsageLimitValue({
  emphasized,
  className,
  ...props
}: ComponentProps<"span"> & { readonly emphasized: boolean }) {
  return (
    <span
      className={cn(
        "tabular-nums",
        emphasized ? "font-emphasis text-foreground" : "font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
