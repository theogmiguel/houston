import { Ellipsis } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Button } from "./button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

/**
 * The one bar of a tool tab: where you are at the start, at most two actions and the overflow
 * menu at the end. On a phone it is 44px on the 16px gutter and every button is bare with a 44px hit area.
 */
export function SurfaceBar({
  start,
  children,
  actions,
  className,
  terminal,
  ...props
}: ComponentProps<"div"> & {
  readonly start?: ReactNode;
  readonly actions?: ReactNode;
  /** The bar sits on the terminal's own background. */
  readonly terminal?: boolean;
}) {
  return (
    <div
      {...props}
      data-surface-bar
      data-surface-subheader
      className={cn(
        "flex h-10 min-h-10 shrink-0 items-center gap-1 px-2 max-phone:h-11 max-phone:min-h-11 max-phone:px-3 max-phone:[&_button:not([role=tab])]:min-h-11 max-phone:[&_button:not([role=tab])]:min-w-11 max-phone:[&_button]:border-transparent",
        terminal && "bg-(--terminal-background)",
        className,
      )}
    >
      {start ? <div className="flex shrink-0 items-center gap-0.5">{start}</div> : null}
      <div className="flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-hidden px-1">
        {children}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  );
}

/** The bar's overflow trigger; give it to a menu trigger's `render`. */
export function SurfaceBarMenuButton({
  label,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label"> & { readonly label: string }) {
  return (
    <Button size="icon" variant="ghost-muted" {...props} aria-label={label}>
      <Ellipsis />
    </Button>
  );
}

/** A bar's icon button, named by its tooltip. `disabledReason` replaces the tooltip text. */
export function SurfaceBarButton({
  label,
  tooltip,
  pressed,
  disabled,
  disabledReason,
  className,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label"> & {
  readonly label: string;
  readonly tooltip?: ReactNode;
  readonly pressed?: boolean;
  readonly disabledReason?: string | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost-muted"
            {...props}
            className={cn("shrink-0", pressed && "bg-(--sel) text-foreground", className)}
            aria-label={label}
            aria-pressed={pressed}
            aria-disabled={disabled || undefined}
            onClick={disabled ? undefined : onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>
        {disabled && disabledReason ? disabledReason : (tooltip ?? label)}
      </TooltipPopup>
    </Tooltip>
  );
}

/** A path or other location named in the bar. */
export function SurfaceBarPath({
  muted,
  className,
  ...props
}: ComponentProps<"div"> & { readonly muted?: boolean }) {
  return (
    <div
      {...props}
      className={cn("font-mono text-xs", muted && "truncate text-muted-foreground", className)}
    />
  );
}
