const DIFF_COUNT_FORMAT = new Intl.NumberFormat();

export function formatDiffCount(count: number): string {
  return DIFF_COUNT_FORMAT.format(count);
}

/** Totals this large stop being scannable digit by digit, and run out of a one-line row. */
const COMPACT_TOTAL_FROM = 100_000;

/**
 * Exact count below 100,000, then the locale's short form (123K, 2.3M, 1,2 mi). For rows that
 * keep both totals on one line beside a label.
 */
export function formatDiffTotal(count: number, locale?: string): string {
  return count < COMPACT_TOTAL_FROM
    ? new Intl.NumberFormat(locale).format(count)
    : new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(
        count,
      );
}
