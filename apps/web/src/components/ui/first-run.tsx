import { FolderIcon } from "lucide-react";
import type { ComponentPropsWithoutRef, HTMLAttributes } from "react";

import { cn } from "../../lib/utils";
import { Skeleton } from "./skeleton";

/** The first-run screen: one left-aligned column, centred in the page and scrolling when short. */
export function FirstRunColumn({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto scrollbar-gutter-both px-6">
      <div className="flex w-full max-w-120 flex-col gap-5 py-10">{children}</div>
    </div>
  );
}

export function FirstRunFolderList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("rounded-xl border border-(--card-edge) bg-(--composer) p-1.5", className)}
      {...props}
    />
  );
}

export function FirstRunTitle({ children }: { children: React.ReactNode }) {
  return <h1 className="text-large-title font-medium text-foreground">{children}</h1>;
}

/** Holds the place of the list while the folders are being read. */
export function FirstRunFolderPlaceholder() {
  return (
    <FirstRunFolderList role="status" aria-busy="true" aria-label="Looking for folders">
      {["w-20", "w-28", "w-24", "w-16"].map((width) => (
        <div
          key={width}
          data-first-run-skeleton=""
          className="flex h-10 items-center gap-2.5 px-2.5"
        >
          <Skeleton className="size-4 shrink-0" />
          <Skeleton className={cn("h-3", width)} />
          <Skeleton className="ms-auto h-3 w-10" />
        </div>
      ))}
    </FirstRunFolderList>
  );
}

export function FirstRunFolderRow({
  name,
  path,
  detail,
  ...props
}: Omit<ComponentPropsWithoutRef<"button">, "name"> & {
  name: string;
  path: string;
  detail: string;
}) {
  return (
    <button
      type="button"
      data-first-run-folder=""
      className="flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-(--r-selection) px-2.5 text-start outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-(--accent-ink) focus-visible:ring-inset disabled:cursor-default disabled:opacity-60"
      {...props}
    >
      <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="max-w-1/2 shrink-0 truncate text-body">{name}</span>
      <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{path}</span>
      <span className="ms-auto shrink-0 text-xs text-muted-foreground">{detail}</span>
    </button>
  );
}

/** The small print inside the first-run popover. */
export function FirstRunNote({ children }: { children: React.ReactNode }) {
  return <p className="text-xs leading-4 text-secondary-label">{children}</p>;
}
