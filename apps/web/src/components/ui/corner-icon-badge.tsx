import type { ComponentType } from "react";

import { cn } from "~/lib/utils";

type BadgeIcon = ComponentType<{
  className?: string;
  strokeWidth?: number;
  "aria-hidden"?: boolean | "true";
}>;

/** A small icon pinned to the bottom end corner of a `relative` icon, naming a hidden detail. */
export function CornerIconBadge({
  icon: Icon,
  className,
}: {
  readonly icon: BadgeIcon;
  readonly className?: string;
}) {
  return (
    <Icon
      aria-hidden="true"
      strokeWidth={2.5}
      className={cn(
        "absolute -end-1 -bottom-1 size-2.5 rounded-xs bg-popover text-muted-foreground",
        className,
      )}
    />
  );
}
