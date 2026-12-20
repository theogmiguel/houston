/** Past this many windows a folded provider row shows only the first few and counts the rest. */
const FOLDED_VALUES_SHOWN_LIMIT = 3;
const FOLDED_VALUES_SHOWN_WHEN_TRIMMED = 2;

/** The windows a folded provider row keeps in view, and how many it leaves out. */
export function summarizeFoldedLimits<T>(windows: readonly T[]): {
  readonly shown: readonly T[];
  readonly hidden: number;
} {
  const shown =
    windows.length > FOLDED_VALUES_SHOWN_LIMIT
      ? windows.slice(0, FOLDED_VALUES_SHOWN_WHEN_TRIMMED)
      : windows;
  return { shown, hidden: windows.length - shown.length };
}
