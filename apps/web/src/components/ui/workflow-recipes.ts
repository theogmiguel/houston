import { SIDEBAR_THREAD_ROW_INDENT_CLS, sidebarThreadRowCls } from "./sidebar-sections";

/** Visual recipes for the Workflows surfaces. Feature code composes these with layout utilities. */

/** A bordered group of rows: the permission list, the definitions list. */
export const WORKFLOW_GROUP_CARD =
  "overflow-hidden rounded-(--r-group) border border-border bg-card";

export const WORKFLOW_ROW_DIVIDER = "border-t border-border first:border-t-0";

/** A code or error block: scrolls instead of growing, selectable. */
export const WORKFLOW_CODE_BLOCK =
  "max-h-40 overflow-auto whitespace-pre-wrap rounded-(--r-ctl) border border-border bg-(--pane) p-2 font-mono text-xs leading-5 text-muted-foreground select-text";

/** A hidden-character chip inside source: high contrast on purpose. */
export const WORKFLOW_FLAG_CHIP =
  "rounded-(--r-badge) bg-(--danger-fill) px-1 font-mono text-2xs font-semibold text-white";

/** The one-line header of a run opened on its own, as a subagent names its parent. */
export const WORKFLOW_STEP_KIND = "text-(--houston)";

/** Plain source (first approval, no diff): scrolls sideways, keeps the escapes visible. */
export const WORKFLOW_SOURCE_BLOCK =
  "max-h-96 overflow-auto rounded-(--r-ctl) border border-border bg-(--pane) p-3 font-mono text-xs leading-5 select-text";

/** The frame around a diff viewer: it scrolls inside the card instead of growing the thread. */
export const WORKFLOW_SOURCE_FRAME =
  "max-h-96 overflow-auto rounded-(--r-ctl) border border-border";

/** The run pane scrolls; its centred column keeps one position when the scrollbar appears. */
export const WORKFLOW_RUN_SCROLL = "scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto";

/** A link inside a question's text: the app's accent, underlined on hover. */
export const WORKFLOW_LINK = "text-callout text-(--houston) underline-offset-2 hover:underline";

/** The run line in a thread: a child node drawn like a subagent's. */
export const WORKFLOW_RUN_LINK =
  "group/subagent flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";
export const WORKFLOW_RUN_LINK_TITLE = "min-w-0 flex-1 truncate text-headline text-foreground";
export const WORKFLOW_RUN_LINK_CHEVRON =
  "size-3.25 shrink-0 text-(--houston) transition-colors group-hover/subagent:text-(--t1)";

/** The run's status word beside the elapsed time, inked by how the run stands. */
export function workflowRunStatusInkCls(status: string): string {
  switch (status) {
    case "running":
    case "waiting":
      return "inline-flex shrink-0 items-center gap-1 text-xs font-medium text-status-running-ink";
    case "paused":
      return "inline-flex shrink-0 items-center gap-1 text-xs font-medium text-warning";
    case "completed":
      return "inline-flex shrink-0 items-center gap-1 text-xs font-medium text-success";
    default:
      return "inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground";
  }
}

/** A card in the thread timeline: the agent's request, drawn with the app's surface tokens. */
export const WORKFLOW_TIMELINE_CARD =
  "flex min-w-0 flex-col gap-3 rounded-(--r-group) border border-border bg-card p-3";

/** A workflow item on the rail's Needs-you shelf: the thread card's frame. */
export function workflowRailRowCls(): string {
  return `${sidebarThreadRowCls({
    dragging: false,
    fileDropOver: false,
    selected: false,
    highlighted: false,
    active: false,
    sameHeight: false,
  })} ${SIDEBAR_THREAD_ROW_INDENT_CLS}`;
}

/** A recent run listed under its file in Settings: one line that opens the run. */
export const WORKFLOW_RECENT_RUN =
  "flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-md px-1 py-0.5 text-start hover:bg-hover focus-visible:outline-2";
