import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

/** A headed group of places the browser can open, as plain rows. */
export function PreviewPageList({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col">
      <h2 className="px-2.5 pb-1.5 text-caption text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

export function PreviewPageRow({
  leading,
  address,
  detail,
  title,
  onOpen,
  action,
}: {
  readonly leading: ReactNode;
  readonly address: string;
  readonly detail: ReactNode;
  readonly title?: string | undefined;
  readonly onOpen: () => void;
  readonly action?: ReactNode;
}) {
  const row = (
    <button
      type="button"
      onClick={onOpen}
      className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-(--r-selection) px-2.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-phone:h-11"
    >
      <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
        {leading}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{address}</span>
      <span
        className={cn(
          "shrink-0 text-xs text-muted-foreground",
          action &&
            "group-hover/page-row:invisible group-has-focus-visible/page-row:invisible pointer-coarse:visible pointer-coarse:me-7",
        )}
      >
        {detail}
      </span>
    </button>
  );
  return (
    <div className="group/page-row relative flex items-center">
      {title ? (
        <Tooltip>
          <TooltipTrigger render={row} />
          <TooltipPopup>{title}</TooltipPopup>
        </Tooltip>
      ) : (
        row
      )}
      {action ? (
        <span className="absolute end-1.5 opacity-0 group-hover/page-row:opacity-100 has-focus-visible:opacity-100 pointer-coarse:opacity-100">
          {action}
        </span>
      ) : null}
    </div>
  );
}
