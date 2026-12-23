import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode, Ref } from "react";

import { useLayoutPane } from "~/layout/layoutPaneContext";
import { cn } from "~/lib/utils";
import { PhonePageBar } from "~/mobile/PhonePageBar";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { RelativeTime } from "../RelativeTime";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ScrollRow } from "./scroll-row";
import { Text } from "./text";

const COLUMN = "mx-auto flex w-full max-w-240 px-4";

/**
 * A list page: filters on the left of one fixed row, the page's action on the right, and a
 * centred column of grouped rows under it. A phone swaps the row for its page bar.
 */
export function ListPage({
  title,
  phone = false,
  phoneActions,
  phoneSidebarToggle = false,
  filters,
  trailing,
  headerStart,
  headerEnd,
  desktop = false,
  reserveNativeControls = false,
  scrollRef,
  filtersRef,
  children,
}: {
  title: string;
  phone?: boolean;
  /** The phone bar's trailing controls. */
  phoneActions?: ReactNode;
  /** The window's sidebar toggle floats over this page's phone bar, so the title makes room. */
  phoneSidebarToggle?: boolean;
  filters?: ReactNode;
  trailing?: ReactNode;
  /** Controls floating over the header, such as the window titlebar's panel toggles. */
  headerStart?: ReactNode;
  headerEnd?: ReactNode;
  desktop?: boolean;
  reserveNativeControls?: boolean;
  scrollRef?: Ref<HTMLDivElement>;
  filtersRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  // A pane's tab strip holds the window controls, so its header needs no gutters of its own.
  const inPane = useLayoutPane().tabId !== null;
  return (
    <>
      {phone ? (
        <PhonePageBar
          title={title}
          {...(phoneSidebarToggle ? { className: COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } : {})}
        >
          {phoneActions}
        </PhonePageBar>
      ) : (
        <WorkspacePageHeader
          desktop={desktop}
          reserveNativeControls={reserveNativeControls}
          className={cn(
            "relative h-14! max-h-14! min-h-14! gap-0 bg-background",
            inPane && "px-0!",
          )}
        >
          {headerStart}
          <h1 className="sr-only">{title}</h1>
          <div className="@container/list-bar min-w-0 flex-1 overflow-hidden [scrollbar-gutter:stable_both-edges]">
            <div className={cn(COLUMN, "h-14 items-center gap-2")}>
              <ScrollRow {...(filtersRef ? { ref: filtersRef } : {})} className="flex-1">
                {filters}
              </ScrollRow>
              {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
              {headerEnd}
            </div>
          </div>
        </WorkspacePageHeader>
      )}
      <div
        ref={scrollRef}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges] max-phone:[scrollbar-gutter:auto]",
          !phone &&
            !inPane && [
              "pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            ],
        )}
      >
        <div className={cn(COLUMN, "@container/list min-h-full flex-col pb-10")}>
          {phone ? (
            <div ref={filtersRef} className="flex flex-wrap items-center gap-x-1 gap-y-2 py-3">
              {filters}
              {trailing ? <div className="ms-auto flex items-center">{trailing}</div> : null}
            </div>
          ) : null}
          {children}
        </div>
      </div>
    </>
  );
}

/** The search field's slot: a fixed width beside the filters, the whole row on a phone. */
export function ListSearch({ children }: { children: ReactNode }) {
  return (
    <div className="me-2 w-64 min-w-32 shrink max-phone:me-0 max-phone:w-full">{children}</div>
  );
}

export function ListGroup({
  label,
  count,
  icon,
  detail,
  children,
}: {
  label: ReactNode;
  count?: number;
  icon?: ReactNode;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col pt-4 first-of-type:pt-1">
      <h2 className="flex min-w-0 items-center gap-2 px-3 pb-1.5 text-xs font-medium text-muted-foreground">
        {icon}
        <span className="shrink-0">{label}</span>
        {count === undefined ? null : <span className="tabular-nums opacity-70">{count}</span>}
        {detail ? <span className="min-w-0 truncate font-normal">{detail}</span> : null}
      </h2>
      {children}
    </section>
  );
}

/** A closed-by-default group's header, such as finished work. */
export function ListDisclosure({
  open,
  label,
  count,
  onToggle,
}: {
  open: boolean;
  label: string;
  count: number;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="mt-4 flex h-8 cursor-pointer items-center gap-2 self-start rounded-[var(--r-ctl)] px-3 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring max-phone:h-11"
    >
      <Chevron aria-hidden className="size-3.5" />
      {label} <span className="tabular-nums opacity-70">{count}</span>
    </button>
  );
}

export type ListNoteTone = "muted" | "success" | "warning" | "danger";

const NOTE_TONE: Record<ListNoteTone, string> = {
  muted: "",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  danger: "text-destructive-foreground",
};

/**
 * Two lines and one next step. The row opens its item; `action` sits outside that button. A
 * `compact` row shares the page with an open panel, so it drops the action and cuts the second line.
 */
export function ListItem({
  glyph,
  title,
  note,
  noteTone = "muted",
  noteTestId,
  noteKind,
  meta,
  time,
  action,
  selected = false,
  compact = false,
  buttonProps,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  ref?: Ref<HTMLDivElement> | undefined;
  glyph: ReactNode;
  title: ReactNode;
  note?: ReactNode;
  noteTone?: ListNoteTone;
  noteTestId?: string;
  noteKind?: string | undefined;
  meta?: ReactNode;
  time?: string | null | undefined;
  /** Null keeps the slot, so times line up in a list where only some rows have a next step. */
  action?: ReactNode;
  selected?: boolean;
  compact?: boolean;
  buttonProps?: ComponentPropsWithoutRef<"button">;
}) {
  return (
    <div
      className={cn(
        "flex min-h-13 items-center gap-3 rounded-[var(--r-ctl)] pe-3 [contain-intrinsic-block-size:52px] [content-visibility:auto] max-phone:pe-0",
        selected ? "bg-hover" : "hover:bg-hover/60 max-phone:hover:bg-transparent",
        className,
      )}
      {...props}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        {...buttonProps}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 self-stretch rounded-[var(--r-ctl)] py-2 ps-3 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring max-phone:ps-0"
      >
        <span className="mt-0.5 grid size-4 shrink-0 place-items-center self-start">{glyph}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body font-medium text-foreground max-phone:whitespace-normal max-phone:break-words">
            {title}
          </span>
          <span
            className={cn(
              "flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-muted-foreground",
              !compact && "max-phone:flex-wrap max-phone:gap-y-0.5",
            )}
          >
            {note ? (
              <span
                data-testid={noteTestId}
                data-kind={noteKind}
                className={cn("min-w-0 shrink truncate", NOTE_TONE[noteTone])}
              >
                {note}
              </span>
            ) : null}
            {meta}
            {time ? (
              <span className="shrink-0 tabular-nums @lg/list:hidden">
                <RelativeTime timestamp={time} />
              </span>
            ) : null}
          </span>
        </span>
        {time ? (
          <span className="hidden w-16 shrink-0 text-end text-xs text-muted-foreground tabular-nums @lg/list:block">
            <RelativeTime timestamp={time} />
          </span>
        ) : null}
      </button>
      {compact || action === undefined ? (
        action
      ) : (
        <span className="flex min-w-24 shrink-0 justify-end gap-1 max-phone:min-w-0">{action}</span>
      )}
    </div>
  );
}

/** A hollow mark for an item nobody has started. */
export function ListDot() {
  return (
    <span aria-hidden className="size-2.5 rounded-full border-[1.5px] border-muted-foreground" />
  );
}

/** A list with nothing in it: what that means and what to do about it. */
export function ListEmpty({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      <Text variant="headline" weight="semibold">
        {title}
      </Text>
      <Text variant="callout" tone="muted">
        {body}
      </Text>
    </div>
  );
}

/** One fact on a row's second line that keeps its width; counts line up, a warning is inked. */
export function ListFact({
  warning = false,
  children,
}: {
  warning?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={cn("shrink-0 tabular-nums", warning && "text-warning-foreground")}>
      {children}
    </span>
  );
}

/** One source that failed while the others answered. */
export function ListSourceError({ children }: { children: ReactNode }) {
  return <p className="px-3 pt-3 text-xs text-destructive-foreground">{children}</p>;
}

/** A branch name on a row's second line. */
export function ListBranch(props: ComponentPropsWithoutRef<"span">) {
  return <span {...props} className="min-w-0 truncate font-mono" />;
}
