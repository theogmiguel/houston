import { PlusIcon, XIcon } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type PointerEventHandler,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/utils";
import { TooltipPopup } from "./tooltip";

/**
 * The paint of the layout's panes, tab bars, tabs, resize handles and drop zones. Feature
 * components in `layout/` place these and own no visual recipe of their own.
 */

export type LayoutBarPlacement = "pane" | "window";

/** The window bar shares its row with the window buttons and the sidebar's header. */
export const BAR_HEIGHT_CLS: Record<LayoutBarPlacement, string> = {
  window: "h-(--workspace-topbar-height)",
  pane: "h-8",
};

/**
 * A pane's frame: its rect in the strip, the tab bar and the surface. The surface is a card on
 * the window background and the bar sits above it. A `window` bar is the top pane of a column,
 * sharing the window chrome's row.
 */
export function LayoutPaneFrame({
  focused,
  dimmed = false,
  bar,
  ref,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  /** The pane holds keyboard focus; marked on the surface for behaviour and tests, not drawn. */
  focused: boolean;
  /** Several panes share the strip and another holds focus: every tab label in this pane drops one tier. */
  dimmed?: boolean;
  bar: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const surface = (
    <div
      data-layout-pane-surface=""
      data-focused={focused ? "" : undefined}
      className="relative flex min-h-0 flex-1 flex-col overflow-clip rounded-(--r-group) bg-(--pane)"
    >
      {children}
    </div>
  );
  return (
    <div
      ref={ref}
      data-layout-pane-frame=""
      data-pane-dimmed={dimmed ? "" : undefined}
      className={cn("group/pane absolute flex flex-col", className)}
      {...props}
    >
      {bar}
      {surface}
    </div>
  );
}

/** Where the active tab's content sits: under the bar, above the frame, clear of the bar's pointer. */
export function LayoutPaneBody({
  placement,
  hidden = false,
  inert,
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  placement: LayoutBarPlacement;
  /**
   * Off screen but mounted: moved out of the window (Electron keeps applying a stale window drag
   * region to anything left in it) and skipped by rendering, so its state survives at no cost.
   */
  hidden?: boolean;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute flex flex-col",
        hidden && "inset-0 -translate-x-[calc(100%+100vw)] [content-visibility:hidden]",
        className,
      )}
      data-layout-pane-body=""
      data-layout-pane-hidden={hidden ? "" : undefined}
      inert={hidden || inert}
      {...props}
    >
      <div aria-hidden className={cn("shrink-0", BAR_HEIGHT_CLS[placement])} />
      <div
        data-layout-pane-content=""
        className="pointer-events-auto relative flex min-h-0 flex-1 flex-col overflow-clip rounded-b-(--r-group)"
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Chromium keeps the nodes removed from a `content-visibility: hidden` subtree until it has boxes
 * again, so drops the hidden body's boxes once. It all happens in one task: nothing paints, and no
 * window drag region is read.
 */
function freeContentRemovedUnder(element: HTMLElement | null): void {
  const body = element?.closest<HTMLElement>("[data-layout-pane-hidden]");
  if (!body) return;
  body.style.display = "none";
  // Reading a layout property applies the change before it is undone.
  void body.offsetHeight;
  body.style.display = "";
}

/**
 * What a tab shows while its content is not drawn: a quiet block with a few lines where the
 * content will be, so the pane reads as present in the overview and as it comes near.
 */
export function LayoutStandIn({
  released = false,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  /** It replaces content that was drawn: under a hidden pane body, that content is freed. */
  released?: boolean;
}) {
  return (
    <div
      ref={released ? freeContentRemovedUnder : undefined}
      aria-hidden
      data-layout-stand-in=""
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-3 bg-(--pane) p-6", className)}
      {...props}
    >
      <div className="h-3 w-2/5 rounded-full bg-foreground/5" />
      <div className="h-3 w-3/5 rounded-full bg-foreground/5" />
      <div className="h-3 w-1/2 rounded-full bg-foreground/5" />
    </div>
  );
}

/**
 * The tab bar, on the window background above its pane's card. The window bar is the window
 * chrome's row; the pane bar is 32px. `leadingInset` and `trailingInset` keep tabs clear of the window controls.
 */
export function LayoutTabBar({
  placement,
  leadingInset,
  trailingInset,
  className,
  children,
  ref,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>;
  placement: LayoutBarPlacement;
  leadingInset?: string | undefined;
  trailingInset?: string | undefined;
}) {
  const style: CSSProperties = {
    ...(leadingInset ? { paddingInlineStart: leadingInset } : {}),
    ...(trailingInset ? { paddingInlineEnd: trailingInset } : {}),
  };
  return (
    <div
      ref={ref}
      data-layout-tab-bar={placement}
      style={style}
      className={cn(
        "@container/tabbar flex shrink-0 items-center [-webkit-app-region:drag]",
        BAR_HEIGHT_CLS[placement],
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/** The scrolling row of tabs: no scrollbar, fading only edges that have tabs hidden beyond them. */
export function LayoutTabStrip({
  overflowing,
  ref,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { overflowing: boolean; ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-layout-tab-strip=""
      data-overflowing={overflowing ? "" : undefined}
      className={cn(
        "relative z-[1] flex min-w-0 shrink-[1000] items-center gap-0.5 overflow-x-auto overscroll-x-contain [-webkit-app-region:no-drag] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden data-[overflow=end]:[mask-image:linear-gradient(90deg,black_calc(100%-28px),transparent)] data-[overflow=start]:[mask-image:linear-gradient(90deg,transparent,black_28px)] data-[overflow=both]:[mask-image:linear-gradient(90deg,transparent,black_28px,black_calc(100%-28px),transparent)] data-[sliding]:overflow-visible",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * Holds a tab and its close button. The active tab takes the width its title needs; the others
 * give theirs up first.
 */
export function LayoutTabSlot({
  active,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { active: boolean }) {
  return (
    <span
      data-layout-tab-slot=""
      className={cn(
        // One floor for both states, so a tab never narrows under the pointer that shows it.
        "group/tab relative inline-flex min-w-28 items-stretch",
        active ? "max-w-80 shrink-0" : "max-w-64 shrink",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

/** A tab. The active one is filled with the pane's colour. A ghost tab is italic until kept. */
export function LayoutTabShell({
  active,
  ghost,
  selected = false,
  editing = false,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLElement> & {
  active: boolean;
  ghost: boolean;
  /** Part of a multi-selection the next close, move or drag acts on. */
  selected?: boolean;
  /** The title is an input, which a button cannot hold: the shell is a div while it is edited. */
  editing?: boolean;
}) {
  const Shell = editing ? "div" : "button";
  return (
    <Shell
      {...(editing ? {} : { type: "button" as const })}
      data-active={active ? "" : undefined}
      data-ghost={ghost ? "" : undefined}
      data-selected-tab={selected ? "" : undefined}
      className={cn(
        "relative flex h-7.5 w-full min-w-0 items-center gap-2 rounded-(--r-ctl) px-2.5 text-xs outline-none transition-[color] duration-(--motion-feedback) ease-standard focus-visible:ring-2 focus-visible:ring-(--accent-ink) focus-visible:ring-inset motion-reduce:transition-none",
        active
          ? "bg-(--pane) pe-7 font-medium text-foreground group-data-[pane-dimmed]/pane:text-muted-foreground"
          : "text-muted-foreground hover:bg-hover hover:text-foreground group-data-[pane-dimmed]/pane:text-muted-foreground/70 group-data-[pane-dimmed]/pane:hover:text-foreground",
        ghost && "italic",
        selected && "bg-(--accent-ink)/15 text-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </Shell>
  );
}

export function LayoutTabIcon({ children }: { children: ReactNode }) {
  return <span className="flex size-3.5 shrink-0 items-center justify-center">{children}</span>;
}

/** `fades` lets the title fade out under the close button that hover or focus shows over it. */
export function LayoutTabTitle({
  fades,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { fades: boolean }) {
  return (
    <span
      className={cn(
        "min-w-0 truncate",
        fades &&
          "group-hover/tab:[mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent_calc(100%-12px))] group-has-[[data-tab-close]:focus-visible]/tab:[mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent_calc(100%-12px))] rtl:group-hover/tab:[mask-image:linear-gradient(to_left,black_calc(100%-20px),transparent_calc(100%-12px))]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The close button at a tab's end: always on the active tab, on the others while the pointer is
 * on the tab or the button has focus.
 */
export function LayoutTabClose({
  tabId,
  label,
  active,
  onClick,
}: {
  tabId: string;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <span className="pointer-events-none absolute end-1.5 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center">
      <button
        type="button"
        aria-label={label}
        data-tab-close={tabId}
        onClick={onClick}
        className={cn(
          "flex size-4 cursor-pointer items-center justify-center rounded-(--r-badge) text-muted-foreground outline-none transition-opacity duration-(--motion-feedback) ease-standard hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--accent-ink) motion-reduce:transition-none",
          active
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100",
        )}
      >
        <XIcon aria-hidden className="size-3.5" />
      </button>
    </span>
  );
}

/** The `+` button after the last tab. */
export function LayoutTabAdd({
  label,
  onClick,
  onPointerDown,
}: {
  label: string;
  onClick: () => void;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      data-layout-tab-add=""
      data-layout-tab-key="+"
      onClick={onClick}
      onPointerDown={onPointerDown}
      className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-(--r-ctl) text-muted-foreground outline-none transition-colors duration-(--motion-feedback) ease-standard hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--accent-ink) focus-visible:ring-inset motion-reduce:transition-none [-webkit-app-region:no-drag]"
    >
      <PlusIcon aria-hidden className="size-3.5" />
    </button>
  );
}

/** The tab bar's trailing end, where the chat of the pane's active tab places its one control. */
export function LayoutTabBarActions({
  ref,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-layout-bar-actions=""
      className={cn(
        "group/actions ms-auto flex h-full min-w-0 items-center justify-end ps-1 [-webkit-app-region:no-drag]",
        className,
      )}
      {...props}
    />
  );
}

/** A number among the bar's facts, such as a pull request's. */
export function LayoutBarFactNumber({ children }: { children: ReactNode }) {
  return <span className="text-secondary-foreground tabular-nums">{children}</span>;
}

/** An empty pane's body: what it holds, and where a tab would go. */
export function LayoutEmptyBody({ className, children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/** Hosts a launcher at the pane's full width; the launcher centres and caps its own list. */
export function LayoutLauncherBody(props: HTMLAttributes<HTMLDivElement>) {
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm" {...props} />;
}

/** The strip's own empty workspace, or one drawn under the overview or mid-switch. */
export function LayoutEmptyWorkspaceFrame({
  drawn,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { drawn: boolean }) {
  return (
    <div
      data-layout-empty-frame=""
      className={cn(
        "absolute flex flex-col",
        drawn && "overflow-clip rounded-(--r-group) bg-(--pane) ring-1 ring-(--divider) ring-inset",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/** A dot on the strip's edge for a pane an agent opened off screen. */
export function LayoutPeekDot({
  side,
  label,
  onClick,
}: {
  side: "left" | "right";
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      data-layout-unseen-peek={side}
      onClick={onClick}
      className={cn(
        "absolute top-1/2 z-30 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--accent-ink)",
        side === "left" ? "left-0" : "right-0",
      )}
    >
      <span aria-hidden className="size-2 rounded-full bg-(--info)" />
    </button>
  );
}

/**
 * A resize gutter: an 8px strip on a pane boundary that drags or steps the pair beside it. Its
 * line shows on hover, keyboard focus and while dragging.
 */
export function LayoutResizeGutter({
  orientation,
  dragging,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  orientation: "vertical" | "horizontal";
  dragging: boolean;
}) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      tabIndex={0}
      data-layout-gutter={orientation}
      data-dragging={dragging ? "" : undefined}
      className={cn(
        "absolute z-30 touch-none select-none outline-none [-webkit-app-region:no-drag] after:absolute after:rounded-full after:bg-transparent after:transition-colors after:duration-(--motion-feedback) after:ease-standard after:content-[''] hover:after:bg-(--accent-ink) focus-visible:after:bg-(--accent-ink) data-[dragging]:after:bg-(--accent-ink) motion-reduce:after:transition-none",
        orientation === "vertical"
          ? "cursor-col-resize after:inset-y-0 after:start-[3px] after:w-0.5"
          : "cursor-row-resize after:inset-x-0 after:top-[3px] after:h-0.5",
        className,
      )}
      {...props}
    />
  );
}

/** The line on the edge a drag moves, in the gutter line's colour so the two read as one. */
export function LayoutResizeGuide({
  orientation,
  style,
}: {
  orientation: "vertical" | "horizontal";
  style: CSSProperties;
}) {
  return (
    <div
      aria-hidden
      data-layout-resize-guide={orientation}
      className={cn(
        "absolute rounded-full bg-(--accent-ink)",
        orientation === "vertical" ? "w-0.5 -translate-x-1/2" : "h-0.5 -translate-y-1/2",
      )}
      style={style}
    />
  );
}

export function LayoutPill({
  style,
  icon,
  children,
}: {
  style: CSSProperties;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-layout-pill=""
      className="absolute flex h-6.5 -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-(--r-ctl) bg-foreground px-2.5 text-xs whitespace-nowrap text-background shadow-[var(--shadow-1)]"
      style={style}
    >
      {icon}
      {children}
    </div>
  );
}

/** The window overlay of a drag: it keeps webviews and iframes from swallowing the pointer. */
export function LayoutDragOverlay({ children }: { children: ReactNode }) {
  return (
    <div
      data-layout-drag-overlay=""
      aria-hidden
      className="fixed inset-0 z-[90] cursor-grabbing select-none"
    >
      {children}
    </div>
  );
}

/** The part of the window a drop fills. */
export function LayoutDropZoneBox({ style }: { style: CSSProperties }) {
  return (
    <div
      data-layout-drop-zone=""
      className="absolute rounded-(--r-group) bg-(--accent-muted) ring-1 ring-(--accent-ink)/55 ring-inset"
      style={style}
    />
  );
}

/** The mark between two tabs where a dropped tab lands. */
export function LayoutDropInsertMark({ style }: { style: CSSProperties }) {
  return (
    <div
      data-layout-drop-insert=""
      className="absolute w-0.5 -translate-x-1/2 rounded-full bg-(--accent-ink)"
      style={style}
    />
  );
}

/** The name of the drop, in the accent ink at the middle of its zone. */
export function LayoutDropPill({ style, children }: { style: CSSProperties; children: ReactNode }) {
  return (
    <div
      data-layout-drop-pill=""
      className="absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-(--accent-ink)"
      style={style}
    >
      {children}
    </div>
  );
}

// Right of and below the pointer, clear of the grabbing cursor's 16px glyph, and this far
// inside the window's edges when the pointer is near them.
const DRAG_GHOST_OFFSET_X = 18;
const DRAG_GHOST_OFFSET_Y = 12;
const DRAG_GHOST_EDGE_INSET = 8;

/** Keeps the chip inside the window at the right and bottom edges, using its own size. */
function dragGhostTransform(point: { x: number; y: number }): string {
  const x = `max(${DRAG_GHOST_EDGE_INSET}px, min(calc(${point.x}px + ${DRAG_GHOST_OFFSET_X}px), calc(100vw - 100% - ${DRAG_GHOST_EDGE_INSET}px)))`;
  const y = `max(${DRAG_GHOST_EDGE_INSET}px, min(calc(${point.y}px + ${DRAG_GHOST_OFFSET_Y}px), calc(100vh - 100% - ${DRAG_GHOST_EDGE_INSET}px)))`;
  return `translate(${x}, ${y})`;
}

/** The raised chip beside the pointer that names what is being dragged. */
export function LayoutDragGhost({
  point,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  point: { x: number; y: number };
  children: ReactNode;
}) {
  const style = { transform: dragGhostTransform(point) };
  return (
    <div
      aria-hidden
      data-layout-drag-ghost=""
      {...props}
      className="pointer-events-none fixed top-0 left-0 z-[95] flex h-7 max-w-48 items-center gap-1.5 rounded-(--r-ctl) border border-(--card-edge) bg-(--raised) px-2.5 text-xs text-foreground shadow-[var(--shadow-1)]"
      style={style}
    >
      {children}
    </div>
  );
}

export type LayoutStripMode = "fit" | "scroll" | "clip";

/**
 * The strip's viewport: it scrolls sideways when the columns are wider than the window, clips
 * while a workspace switch moves its rows, and otherwise holds still.
 */
export function LayoutStripScroller({
  mode,
  inactive,
  ref,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  mode: LayoutStripMode;
  inactive: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      data-layout-strip=""
      inert={inactive}
      className={cn(
        "relative h-full min-h-0 w-full overscroll-x-none bg-(--app-chrome-background) px-2 pb-2",
        inactive && "pointer-events-none invisible absolute inset-0",
        mode === "scroll" &&
          "overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        mode === "clip" && "overflow-clip",
        mode === "fit" && "overflow-hidden",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * The strip's stage: panes sit on it by rect, and a camera move transforms it. Under the overview
 * it leaves the strip's clip for a fixed frame the size of the strip (`--overview-frame-*`), so
 * the zoom can carry every workspace's row over the window.
 */
export function LayoutStage({
  staged = false,
  stacked = false,
  ref,
  style,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  staged?: boolean;
  /** A workspace switch has its rows stacked beyond the stage's own box. */
  stacked?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      data-layout-stage=""
      className={cn(
        staged
          ? "fixed top-(--overview-frame-top) left-(--overview-frame-left) z-30 h-(--overview-frame-height) w-(--overview-frame-width)"
          : cn(
              "relative isolate h-full",
              // A one-axis overflow clip paints what spills over but takes no clicks on it.
              stacked ? "[clip-path:inset(-10000%_0)]" : "overflow-clip",
            ),
        className,
      )}
      style={{ transformOrigin: "top left", ...style }}
      {...props}
    >
      {children}
    </div>
  );
}

/** A layer over its container that paints and takes no pointer input. */
export function LayoutPassiveLayer({
  ref,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  children?: ReactNode;
}) {
  return (
    <div ref={ref} aria-hidden className="pointer-events-none absolute inset-0 z-40">
      {children}
    </div>
  );
}

/** A passive layer over `anchor`, painted in the window and clipped to `clip`, so hosted webviews
 * (fixed, z-30) cannot cover it as they cover anything in the strip's isolated stage. */
export function LayoutWindowLayer({
  anchor,
  clip,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  clip: RefObject<HTMLElement | null>;
  children?: ReactNode;
}) {
  const clipRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- places the window layer over its anchor before paint on every render, since the anchor moves with the strip
  useLayoutEffect(() => {
    const anchorRect = anchor.current?.getBoundingClientRect();
    const clipRect = clip.current?.getBoundingClientRect();
    const clipBox = clipRef.current;
    const frame = frameRef.current;
    if (!anchorRect || !clipRect || !clipBox || !frame) return;
    Object.assign(clipBox.style, {
      left: `${clipRect.left}px`,
      top: `${clipRect.top}px`,
      width: `${clipRect.width}px`,
      height: `${clipRect.height}px`,
    });
    Object.assign(frame.style, {
      left: `${anchorRect.left - clipRect.left}px`,
      top: `${anchorRect.top - clipRect.top}px`,
      width: `${anchorRect.width}px`,
      height: `${anchorRect.height}px`,
    });
  });
  return createPortal(
    <div
      ref={clipRef}
      aria-hidden
      data-layout-window-layer=""
      className="pointer-events-none fixed z-40 overflow-hidden"
    >
      <div ref={frameRef} className="absolute">
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Keeps the strip as wide as it was while a resize drag previews a narrower one. */
export function LayoutHeldWidth({ width }: { width: number }) {
  return (
    <div aria-hidden className="pointer-events-none absolute top-0 left-0 h-px" style={{ width }} />
  );
}

/** A tab's hover label; line breaks in `children` separate its facts. */
export function LayoutTabTooltip({ children }: { children: ReactNode }) {
  return (
    <TooltipPopup side="bottom" className="whitespace-pre-line">
      {children}
    </TooltipPopup>
  );
}
