import type { ReactNode } from "react";

import { isDesktopHost } from "~/env";
import { cn } from "~/lib/utils";

import { Skeleton } from "./ui/skeleton";
import { SurfaceBar } from "./ui/surface-bar";

export type DiffPanelMode = "inline" | "sheet" | "sidebar" | "embedded";

// diff-toolbar: the diff panel folds its view controls into a menu in narrow panes.
const DRAG_HEADER_CLASS =
  "@container/diff-toolbar drag-region flex h-[var(--workspace-topbar-height)] items-center justify-between gap-2 border-b border-border px-4 wco:pr-(--workspace-native-controls-inset) custom-chrome:pr-(--workspace-native-controls-inset)";

export function DiffPanelShell(props: {
  mode: DiffPanelMode;
  header: ReactNode;
  /** The bar's end: the view controls and Commit. */
  actions: ReactNode;
  children: ReactNode;
}) {
  const shouldUseDragRegion = isDesktopHost && props.mode !== "sheet" && props.mode !== "embedded";

  return (
    <div
      data-diff-panel-scope
      className={cn(
        "flex h-full min-w-0 flex-col bg-background",
        props.mode === "inline"
          ? "w-[42vw] min-w-[360px] max-w-[560px] shrink-0 border-l border-border"
          : "w-full",
      )}
    >
      {shouldUseDragRegion ? (
        <div data-drag-region="deep" className={DRAG_HEADER_CLASS}>
          {props.header}
          {props.actions}
        </div>
      ) : (
        <SurfaceBar className="@container/diff-toolbar" actions={props.actions}>
          {props.header}
        </SurfaceBar>
      )}
      {props.children}
    </div>
  );
}

export function DiffFileHeaderSkeleton({
  titleWidth,
}: {
  titleWidth: "short" | "medium" | "long";
}) {
  return (
    <div className="flex h-8 items-center gap-2 px-2 pr-3">
      <div className="flex size-5 shrink-0 items-center justify-center">
        <Skeleton className="size-2.5" />
      </div>
      <Skeleton className="size-5 shrink-0" />
      <Skeleton
        shape="pill"
        className={
          titleWidth === "short"
            ? "h-3 w-2/5 max-w-52"
            : titleWidth === "medium"
              ? "h-3 w-1/2 max-w-64"
              : "h-3 w-3/5 max-w-72"
        }
      />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Skeleton shape="pill" className="h-3 w-5" />
        <Skeleton shape="pill" className="h-3 w-5" />
      </div>
    </div>
  );
}

function DiffCodeLineSkeleton({ width }: { width: "short" | "medium" | "long" }) {
  return (
    <div className="flex items-center gap-3">
      <Skeleton shape="pill" className="h-2.5 w-5 shrink-0" />
      <Skeleton
        shape="pill"
        className={
          width === "short" ? "h-2.5 w-3/5" : width === "medium" ? "h-2.5 w-2/3" : "h-2.5 w-4/5"
        }
      />
    </div>
  );
}

export function DiffPanelLoadingState(props: { label: string }) {
  return (
    <div
      className="min-h-0 flex-1 overflow-hidden bg-background"
      role="status"
      aria-live="polite"
      aria-label={props.label}
    >
      <DiffFileHeaderSkeleton titleWidth="medium" />
      <div className="flex h-6 items-center gap-2 px-2 pr-3">
        <div className="h-px flex-1 bg-border/40" />
        <Skeleton shape="pill" className="h-2.5 w-24" />
        <div className="h-px flex-1 bg-border/40" />
      </div>
      <div className="space-y-2 px-3 py-2">
        <DiffCodeLineSkeleton width="medium" />
        <DiffCodeLineSkeleton width="long" />
        <DiffCodeLineSkeleton width="short" />
      </div>
      <DiffFileHeaderSkeleton titleWidth="short" />
      <DiffFileHeaderSkeleton titleWidth="long" />
      <span className="sr-only">{props.label}</span>
    </div>
  );
}
