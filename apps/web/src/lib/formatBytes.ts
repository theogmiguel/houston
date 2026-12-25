import { getActiveLocale } from "../i18n/locale";

const formatters = new Map<string, Intl.NumberFormat>();

// No grouping: "2048 TB" stays one token, and pt-BR would otherwise write "1.023 B".
function numberFormat(locale: string, fractionDigits: number): Intl.NumberFormat {
  const key = `${locale}:${fractionDigits}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
      useGrouping: false,
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

function fractionDigitsFor(value: number): number {
  return value >= 100 ? 0 : value >= 10 ? 1 : 2;
}

function roundedScaled(value: number): number {
  return Number(value.toFixed(fractionDigitsFor(value)));
}

export function formatBytes(value: number): string {
  const locale = getActiveLocale();
  if (Math.round(value) < 1_024) return `${numberFormat(locale, 0).format(Math.round(value))} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let next = value / 1_024;
  let unitIndex = 0;
  // Pick the unit after rounding, so 1023.6 KB reads "1.00 MB", not "1024 KB".
  while (roundedScaled(next) >= 1_024 && unitIndex < units.length - 1) {
    next /= 1_024;
    unitIndex += 1;
  }
  return `${numberFormat(locale, fractionDigitsFor(next)).format(next)} ${units[unitIndex]}`;
}
