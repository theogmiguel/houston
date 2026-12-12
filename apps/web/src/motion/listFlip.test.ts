import { describe, expect, it } from "vite-plus/test";

import { flipStartOffset } from "./listFlip";

describe("flipStartOffset", () => {
  it("starts a row at the place it left", () => {
    expect(flipStartOffset({ previousTop: 40, currentTop: 70, inFlightOffset: 0 })).toBe(-30);
    expect(flipStartOffset({ previousTop: 70, currentTop: 40, inFlightOffset: 0 })).toBe(30);
  });

  it("continues from where a slide in flight had got to", () => {
    expect(flipStartOffset({ previousTop: 40, currentTop: 40, inFlightOffset: 12 })).toBe(12);
    expect(flipStartOffset({ previousTop: 40, currentTop: 70, inFlightOffset: -10 })).toBe(-40);
  });
});
