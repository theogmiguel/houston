// What a drag over a workspace of the rail means: which workspace, and which slot among its rows.
// The DOM measuring lives here; the arithmetic is `threads/railDrop.ts`.
import { membershipKeyOf } from "../../layout/threadMembership";
import { railSlotAtPointer, type RailRowBox } from "../../threads/railDrop";
import {
  dragSourceWorkspaceId,
  isTabDragSource,
  type ThreadDragPoint,
  type ThreadDropTarget,
  type WorkspaceDragSource,
} from "../../threads/threadDrag";

/** Marks a rail row's wrapper; its value is the thread's membership key. */
export const RAIL_ROW_ATTRIBUTE = "data-rail-row-key";
export const RAIL_ROW_PINNED_ATTRIBUTE = "data-rail-row-pinned";

/** The thread a drag carries, as a membership key; null for a tab that shows no server thread. */
export function dragSourceThreadKey(source: WorkspaceDragSource): string | null {
  if (isTabDragSource(source)) {
    return source.thread === null
      ? null
      : membershipKeyOf(source.thread.environmentId, source.thread.threadId);
  }
  return membershipKeyOf(source.environmentId, source.threadId);
}

/** Distance from the top of the page to `element` along the offset chain, which transforms leave alone. */
function offsetTopWithin(element: HTMLElement): number {
  let total = 0;
  for (let node: HTMLElement | null = element; node !== null; node = node.offsetParent as never) {
    total += node.offsetTop;
  }
  return total;
}

/**
 * The rows of one workspace list in the pointer's coordinates. Positions come from layout, not
 * from `getBoundingClientRect`, so a row that is mid-slide still reports the slot it is moving to.
 */
export function measureRailRows(list: HTMLElement): RailRowBox[] {
  const origin = list.getBoundingClientRect().top - offsetTopWithin(list);
  return Array.from(list.querySelectorAll<HTMLElement>(`[${RAIL_ROW_ATTRIBUTE}]`)).map((row) => ({
    key: row.getAttribute(RAIL_ROW_ATTRIBUTE) ?? "",
    pinned: row.hasAttribute(RAIL_ROW_PINNED_ATTRIBUTE),
    top: origin + offsetTopWithin(row),
    height: row.offsetHeight,
  }));
}

export interface RailTargetInput {
  readonly workspaceId: string;
  readonly point: ThreadDragPoint;
  readonly source: WorkspaceDragSource;
  /** The workspace's row list; null while it draws none (collapsed, or empty). */
  readonly list: HTMLElement | null;
  /** The keys of the rows the list draws, in order. */
  readonly rowKeys: ReadonlyArray<string>;
  /** Manual order applies: the rail is under the grid sort. */
  readonly reorderable: boolean;
  /** The pointer is over the workspace's heading rather than its rows. */
  readonly heading: boolean;
  readonly sourcePinned: boolean;
  /** Where a time sort would place the dragged thread here; undefined when it cannot say. */
  readonly slotUnderSort: (source: WorkspaceDragSource) => number | undefined;
}

/**
 * The target a pointer over a workspace means. A drop on the workspace the thread already sits in
 * is a target only under the grid sort, where the rows are the user's to order; under a time sort
 * the sort decides the slot and a same-workspace drop changes nothing.
 */
export function resolveRailTarget(input: RailTargetInput): ThreadDropTarget | null {
  const { workspaceId, source } = input;
  const target = (index: number | undefined): ThreadDropTarget => ({
    kind: "workspace",
    workspaceId,
    ...(input.heading ? { heading: true as const } : {}),
    ...(index === undefined ? {} : { index }),
  });
  const key = dragSourceThreadKey(source);
  if (dragSourceWorkspaceId(source) === workspaceId) {
    if (!input.reorderable || key === null || !input.rowKeys.includes(key)) return null;
    return target(slotAt(input, key));
  }
  if (!input.reorderable) return target(input.slotUnderSort(source));
  return target(key === null ? undefined : slotAt(input, key));
}

function slotAt(input: RailTargetInput, key: string): number | undefined {
  if (input.list === null) return undefined;
  if (input.heading) return 0;
  return railSlotAtPointer(measureRailRows(input.list), input.point.y, {
    key,
    pinned: input.sourcePinned,
  });
}
