import { describe, expect, it } from "vite-plus/test";
import { formatDiffTotal } from "./diffCount.ts";

describe("formatDiffTotal", () => {
  it.each([
    [0, "en", "0"],
    [678, "en", "678"],
    [12_345, "en", "12,345"],
    [99_999, "en", "99,999"],
    [123_456, "en", "123.5K"],
    [2_300_000, "en", "2.3M"],
    [12_345, "pt-BR", "12.345"],
    [123_456, "pt-BR", "123,5\u00a0mil"],
    [2_300_000, "pt-BR", "2,3\u00a0mi"],
  ])("formats %d in %s as %s", (count, locale, expected) => {
    expect(formatDiffTotal(count, locale)).toBe(expected);
  });
});
