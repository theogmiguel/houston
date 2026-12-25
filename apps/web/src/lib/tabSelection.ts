/** Pure helpers for selecting and bulk-editing an ordered list of tabs. */

/** The contiguous slice between `anchorId` and `endId` (inclusive), in list order. */
export function selectTabRange<T>(
  items: readonly T[],
  getId: (item: T) => string,
  anchorId: string,
  endId: string,
): T[] {
  const anchorIndex = items.findIndex((item) => getId(item) === anchorId);
  const endIndex = items.findIndex((item) => getId(item) === endId);
  if (anchorIndex < 0 || endIndex < 0) return [];
  return items.slice(Math.min(anchorIndex, endIndex), Math.max(anchorIndex, endIndex) + 1);
}

/**
 * The active id once `closingIds` leave `items`: the slot the active item sat in, clamped to the
 * last remaining item. An active id that stays is returned unchanged.
 */
export function nextActiveIdAfterBulkClose<T>(
  items: readonly T[],
  getId: (item: T) => string,
  activeId: string | null,
  closingIds: ReadonlySet<string>,
): string | null {
  if (activeId === null || !closingIds.has(activeId)) return activeId;
  const remaining = items.filter((item) => !closingIds.has(getId(item)));
  const activeIndex = items.findIndex((item) => getId(item) === activeId);
  const fallbackIndex = items
    .slice(0, activeIndex)
    .filter((item) => !closingIds.has(getId(item))).length;
  const fallback = remaining[Math.min(fallbackIndex, remaining.length - 1)];
  return fallback ? getId(fallback) : null;
}

/** Moves every item of `movingIds` together, in their relative order, to `insertIndex` among the rest. */
export function reorderTabGroup<T>(
  items: readonly T[],
  getId: (item: T) => string,
  movingIds: ReadonlySet<string>,
  insertIndex: number,
): T[] {
  const moving = items.filter((item) => movingIds.has(getId(item)));
  const remaining = items.filter((item) => !movingIds.has(getId(item)));
  remaining.splice(Math.max(0, Math.min(insertIndex, remaining.length)), 0, ...moving);
  return remaining;
}
