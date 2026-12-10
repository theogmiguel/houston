// Where a dragged thread lands in a workspace's rail. Everything here is pure: the sidebar measures
// its rows and hands the numbers in, so the slot a pointer means and the order the server stores
// are decided (and tested) without a DOM.

/** Marks a rail row's wrapper; its value is the thread's membership key. */
export const RAIL_ROW_ATTRIBUTE = "data-rail-row-key";
/** Present on the wrapper of a pinned thread's row. */
export const RAIL_ROW_PINNED_ATTRIBUTE = "data-rail-row-pinned";

/** A rail row as the pointer sees it: its key, whether it is pinned, and where it sits on screen. */
export interface RailRowBox {
  readonly key: string;
  readonly pinned: boolean;
  /** Layout position in the same space as the pointer, unaffected by any slide in progress. */
  readonly top: number;
  readonly height: number;
}

/** The dragged thread, when the rail being measured shows it. */
export interface RailSource {
  readonly key: string;
  readonly pinned: boolean;
}

/**
 * The slot the pointer means: the number of other rows whose midpoint lies above it, counted in the
 * list without the dragged row. A row stays a neighbour of the gap it opened, so the slot does not
 * flip back and forth while rows slide, and a pointer past the last row means the end.
 * Pinned rows lead the rail, so the slot stays inside the dragged thread's own block.
 */
export function railSlotAtPointer(
  rows: ReadonlyArray<RailRowBox>,
  pointerY: number,
  source: RailSource | null,
): number {
  const others = rows.filter((row) => row.key !== source?.key);
  const above = others.filter((row) => pointerY > row.top + row.height / 2).length;
  if (source === null) return above;
  const pinnedCount = others.filter((row) => row.pinned).length;
  return source.pinned ? Math.min(above, pinnedCount) : Math.max(above, pinnedCount);
}

/** `keys` with `key` moved so it sits at `index` of the list without it; unknown keys are inserted. */
export function moveKeyToSlot<T>(keys: ReadonlyArray<T>, key: T, index: number): T[] {
  const others = keys.filter((existing) => existing !== key);
  const at = Math.max(0, Math.min(index, others.length));
  return [...others.slice(0, at), key, ...others.slice(at)];
}

/** True when dropping `key` at `index` leaves the list as it is. */
export function isSameSlot<T>(keys: ReadonlyArray<T>, key: T, index: number): boolean {
  const current = keys.indexOf(key);
  if (current < 0) return false;
  return Math.max(0, Math.min(index, keys.length - 1)) === current;
}

/** A thread of the workspace as the server's rail order sees it. */
export interface RailMember {
  readonly key: string;
  /** The position the server holds; null while the thread is unplaced. */
  readonly railPosition: number | null;
}

/**
 * The full order to store after a drop. The server wants every top-level thread of the workspace,
 * but the rail draws only some of them (held, closed or filtered threads are not rows). `shown` is
 * the rail's new row order; every other member keeps its place after the row it followed before,
 * so a held thread that wakes up returns to the same spot.
 */
export function fullRailOrder(input: {
  readonly members: ReadonlyArray<RailMember>;
  /** The rows the rail drew before the drop, in order. */
  readonly previousShown: ReadonlyArray<string>;
  /** The rows the rail draws after the drop, in order. */
  readonly shown: ReadonlyArray<string>;
}): string[] {
  const shownSet = new Set(input.shown);
  const previousIndex = new Map(input.previousShown.map((key, index) => [key, index] as const));
  // The order the server holds now: placed threads by position, then the unplaced ones, with the
  // rows the rail already draws in their drawn order.
  const current = input.members.toSorted((left, right) => {
    const a = left.railPosition ?? Number.POSITIVE_INFINITY;
    const b = right.railPosition ?? Number.POSITIVE_INFINITY;
    if (a !== b) return a - b;
    const drawnA = previousIndex.get(left.key) ?? Number.POSITIVE_INFINITY;
    const drawnB = previousIndex.get(right.key) ?? Number.POSITIVE_INFINITY;
    if (drawnA !== drawnB) return drawnA - drawnB;
    return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  });
  const hiddenAfter = new Map<string | null, string[]>();
  let anchor: string | null = null;
  for (const member of current) {
    if (previousIndex.has(member.key)) {
      anchor = member.key;
      continue;
    }
    if (shownSet.has(member.key)) continue;
    const bucket = hiddenAfter.get(anchor) ?? [];
    bucket.push(member.key);
    hiddenAfter.set(anchor, bucket);
  }
  // A row new to the rail (a thread arriving from another workspace) anchors nothing.
  return [
    ...(hiddenAfter.get(null) ?? []),
    ...input.shown.flatMap((key) => [key, ...(hiddenAfter.get(key) ?? [])]),
  ];
}

/**
 * The rows a workspace draws while a drag is over it, with `"gap"` standing where the dragged
 * thread will land. `gapIndex` counts the rows without the dragged one, which keeps its own
 * (closed) entry where it was so it does not remount.
 */
export function railItemsWithGap<T extends { readonly key: string }>(
  rows: ReadonlyArray<T>,
  draggedKey: string | null,
  gapIndex: number | null,
): Array<T | "gap"> {
  if (gapIndex === null) return [...rows];
  const beforeKey = rows.filter((row) => row.key !== draggedKey)[gapIndex]?.key ?? null;
  const items: Array<T | "gap"> = [];
  for (const row of rows) {
    if (row.key === beforeKey) items.push("gap");
    items.push(row);
  }
  if (beforeKey === null) items.push("gap");
  return items;
}

export interface RailDropPlan {
  /** The rows the workspace draws after the drop, in order. */
  readonly shown: ReadonlyArray<string>;
  /** Every top-level thread of the workspace in the order to store. */
  readonly order: ReadonlyArray<string>;
  /**
   * For a thread arriving from another workspace: the order to store before the move, so every
   * thread of the target holds a position and the arriving one slots in without renumbering the
   * rest by id; null when they all do already.
   */
  readonly prepare: ReadonlyArray<string> | null;
  /** Where the dragged thread sits in `order`. */
  readonly railIndex: number;
}

/**
 * What a drop at `index` stores. `members` are the workspace's top-level threads (the dragged one
 * only when it already belongs to it), `previousShown` the rows the rail draws now. Returns null
 * for a drop inside the workspace that leaves the rows where they are.
 */
export function planRailDrop(input: {
  readonly sourceKey: string;
  readonly sameWorkspace: boolean;
  readonly index: number;
  readonly members: ReadonlyArray<RailMember>;
  readonly previousShown: ReadonlyArray<string>;
}): RailDropPlan | null {
  const { sourceKey, previousShown, members } = input;
  if (input.sameWorkspace && isSameSlot(previousShown, sourceKey, input.index)) return null;
  const shown = moveKeyToSlot(previousShown, sourceKey, input.index);
  const order = fullRailOrder({ members, previousShown, shown });
  const unplaced = members.some((member) => member.railPosition === null);
  const prepare =
    input.sameWorkspace || !unplaced || members.length === 0
      ? null
      : fullRailOrder({ members, previousShown, shown: previousShown });
  return { shown, order, prepare, railIndex: order.indexOf(sourceKey) };
}
