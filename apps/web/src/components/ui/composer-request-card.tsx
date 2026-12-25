import { TriangleAlertIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SURFACE_LIFT_CLASS } from "./surface-recipes";

const CARD_CLS = "flex min-w-0 flex-col rounded-2xl border border-(--card-edge) bg-(--composer)";
const TITLE_CLS = "min-w-0 text-sm font-medium text-foreground";
const META_CLS = "shrink-0 text-2xs tabular-nums text-muted-foreground";

/** Marks a request that decides something the agent cannot take back. */
export function ComposerRequestWarningIcon() {
  return <TriangleAlertIcon aria-hidden className="text-warning" />;
}

/** The command, path or payload a request is about, in full. */
export function ComposerRequestDetail({ className, ...props }: ComponentProps<"pre">) {
  return (
    <pre
      className={cn(
        "m-0 max-h-40 min-w-0 overflow-auto rounded-lg bg-(--code-bg) px-3 py-2.5 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground select-text! [scrollbar-width:thin]",
        className,
      )}
      {...props}
    />
  );
}

/** A request's title line. */
export function ComposerRequestTitle({
  icon,
  meta,
  wrap = false,
  children,
  className,
}: {
  readonly icon?: ReactNode;
  readonly meta?: ReactNode;
  readonly wrap?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 gap-2 [&>svg]:size-4 [&>svg]:shrink-0",
        wrap ? "items-start [&>svg]:mt-0.5" : "items-center",
        className,
      )}
    >
      {icon}
      <span className={cn(TITLE_CLS, wrap ? "flex-1" : "truncate")}>{children}</span>
      {meta ? (
        <>
          <span className="flex-1" />
          <span className={META_CLS}>{meta}</span>
        </>
      ) : null}
    </div>
  );
}

/**
 * The one card every request takes: a title line, the content, then the actions in the corner the
 * composer's send button sits in.
 */
export function ComposerRequestCard({
  icon,
  title,
  meta,
  wrapTitle,
  actions,
  footnote,
  lifted = false,
  className,
  children,
  ...props
}: Omit<ComponentProps<"section">, "title"> & {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly meta?: ReactNode;
  readonly wrapTitle?: boolean;
  readonly actions?: ReactNode;
  /** A quiet line at the actions' start. */
  readonly footnote?: ReactNode;
  /** Set where the card stands in for the composer and takes its elevation. */
  readonly lifted?: boolean;
}) {
  return (
    <section className={cn(CARD_CLS, lifted && SURFACE_LIFT_CLASS, className)} {...props}>
      <ComposerRequestTitle
        icon={icon}
        meta={meta}
        wrap={wrapTitle ?? false}
        className="px-4 pt-3.5"
      >
        {title}
      </ComposerRequestTitle>
      {children ? <div className="flex min-w-0 flex-col gap-2 px-4 pt-3">{children}</div> : null}
      {actions || footnote ? (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 p-2.5 max-phone:gap-2">
          {footnote ? <div className="me-auto min-w-0 ps-1.5">{footnote}</div> : null}
          {actions}
        </div>
      ) : (
        <div className="h-3.5" />
      )}
    </section>
  );
}
