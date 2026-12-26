import type { ComponentProps } from "react";

/** The inline chip that stands where a message's media would be until it is loaded. */
export function MediaPlaceholder(props: Omit<ComponentProps<"span">, "className">) {
  return (
    <span
      {...props}
      className="inline-flex max-w-[min(100%,30rem)] items-center gap-2 rounded-md border border-border/40 bg-muted/40 py-1 ps-2 pe-1 align-middle text-xs text-muted-foreground"
    />
  );
}
