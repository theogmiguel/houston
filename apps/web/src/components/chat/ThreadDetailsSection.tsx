import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

/** One band of the details card. A hairline separates it from an earlier band with content. */
export function ThreadDetailsGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-details-group=""
      className={cn(
        "mx-1.5 flex min-w-0 flex-col py-1.5 empty:hidden max-phone:mx-0 [[data-details-group]:not(:empty)~&]:border-t [[data-details-group]:not(:empty)~&]:border-(--card-edge)",
        className,
      )}
      {...props}
    />
  );
}

export function ThreadDetailsSection({
  title,
  actions,
  children,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-label"> & {
  title: string;
  /** Kept out of the flow, over the first row's end, and shown on hover or focus. */
  actions?: ReactNode;
}) {
  return (
    <section
      {...props}
      aria-label={title}
      className="group/details-section relative flex min-w-0 flex-col empty:hidden"
    >
      {children}
      {actions ? (
        <div className="absolute end-1 top-0.5 flex shrink-0 items-center gap-1 opacity-0 group-focus-within/details-section:opacity-100 group-hover/details-section:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100">
          {actions}
        </div>
      ) : null}
    </section>
  );
}
