import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

export type ComposerActionPillTone = "primary" | "quiet" | "outline";

const PILL_CLS =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 font-medium text-xs transition-colors duration-(--motion-feedback) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0";

/** A decision in a card is a full touch target; a pill in the send button's place keeps its height. */
const PHONE_DECISION_CLS = "max-phone:h-11 max-phone:rounded-(--r-ctl) max-phone:px-4";
const PHONE_CORNER_CLS =
  "relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5";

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
  corner,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  readonly tone?: ComposerActionPillTone;
  /** One half of a split pill: the label, or the chevron that opens its menu. */
  readonly segment?: "label" | "chevron" | undefined;
  /** Stands where the round send button does, beside the model; a segment always does. */
  readonly corner?: boolean;
}) {
  return (
    <button
      type={type}
      data-composer-action={tone}
      className={cn(
        PILL_CLS,
        TONE_CLS[tone],
        (corner ?? segment !== undefined) ? PHONE_CORNER_CLS : PHONE_DECISION_CLS,
        segment === "label" && "rounded-e-none pe-2.5",
        segment === "chevron" &&
          "rounded-s-none border-s border-(--primary-foreground)/25 ps-1.5 pe-2",
        className,
      )}
      {...props}
    />
  );
}
