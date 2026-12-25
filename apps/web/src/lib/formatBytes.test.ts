import { afterEach, describe, expect, it } from "vite-plus/test";

import { setActiveLocale } from "../i18n/locale";
import { formatBytes } from "./formatBytes";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1_023, "1023 B"],
    [1_024, "1.00 KB"],
    [1_536, "1.50 KB"],
    [1_047_552, "1023 KB"],
    [1_048_576, "1.00 MB"],
    [5 * 1_024 ** 4, "5.00 TB"],
    [2_048 * 1_024 ** 4, "2048 TB"],
  ])("formats %d bytes as %s", (value, label) => {
    expect(formatBytes(value)).toBe(label);
  });

  it.each([
    [1_023.6, "1.00 KB"],
    [1_048_100, "1.00 MB"],
    [1_073_217_536, "1.00 GB"],
  ])("moves %d bytes to the next unit when rounding reaches 1024", (value, label) => {
    expect(formatBytes(value)).toBe(label);
  });

  describe("with a locale that writes the decimal comma", () => {
    afterEach(() => setActiveLocale("en"));

    it.each([
      [1_536, "1,50 KB"],
      [1_572_864, "1,50 MB"],
      [15 * 1_048_576, "15,0 MB"],
      [1_023, "1023 B"],
      [2_048 * 1_024 ** 4, "2048 TB"],
    ])("formats %d bytes as %s in pt-BR", (value, label) => {
      setActiveLocale("pt-BR");
      expect(formatBytes(value)).toBe(label);
    });

    it("keeps the rounding carry to the next unit", () => {
      setActiveLocale("pt-BR");
      expect(formatBytes(1_048_100)).toBe("1,00 MB");
    });
  });
});
