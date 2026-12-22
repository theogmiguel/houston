import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

export type ComposerActionPillTone = "primary" | "quiet" | "outline";

const PILL_CLS =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 font-medium text-xs transition-colors duration-(--motion-feedback) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none max-phone:h-11 max-phone:rounded-(--r-ctl) max-phone:px-4 [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0";

const TONE_CLS: Record<ComposerActionPillTone, string> = {
  primary:
    "bg-(--accent) text-(--primary-foreground) enabled:hover:bg-(--accent-hover) disabled:bg-(--sel) disabled:text-(--houston)",
  quiet: "text-secondary-foreground hover:bg-(--hover) hover:text-foreground disabled:opacity-64",
  outline: "border border-(--line-strong) text-(--t2) hover:bg-(--hover) disabled:opacity-64",
};

/** A named action in the composer's send corner and in the cards that take its place. */
export function ComposerActionPill({
  tone = "primary",
  segment,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  readonly tone?: ComposerActionPillTone;
  /** One half of a split pill: the label, or the chevron that opens its menu. */
  readonly segment?: "label" | "chevron" | undefined;
}) {
  return (
    <button
      type={type}
      data-composer-action={tone}
      className={cn(
        PILL_CLS,
        TONE_CLS[tone],
        segment === "label" && "rounded-e-none pe-2.5 max-phone:rounded-e-none",
        segment === "chevron" &&
          "rounded-s-none border-s border-(--primary-foreground)/25 ps-1.5 pe-2 max-phone:rounded-s-none max-phone:px-2.5",
        className,
      )}
      {...props}
    />
  );
}
