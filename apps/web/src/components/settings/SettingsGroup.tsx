import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";
import { SETTINGS_ROW_DIVIDERS_CLASS } from "./settingsRowDividers";

export function SettingsGroup({
  variant = "grouped",
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & {
  variant?: "grouped" | "plain";
  divided?: boolean;
}) {
  return (
    <div
      data-slot="settings-group"
      {...props}
      className={cn(
        "relative text-foreground",
        variant === "grouped"
          ? "overflow-hidden rounded-lg border border-(--contrast-card-border) bg-card"
          : "space-y-1",
        variant === "grouped" && divided && SETTINGS_ROW_DIVIDERS_CLASS,
        className,
      )}
    />
  );
}
