import { describe, expect, it } from "vite-plus/test";

import { planTabSlides, tabBarChange, type TabPlace } from "./tabSlidePlan";

const place = (key: string, left: number, width = 90, scroll = 0, active = false): TabPlace => ({
  key,
  left,
  width,
  scroll,
  active,
});
const still = new Map<string, { x: number; y: number }>();

describe("tabBarChange", () => {
  const before = [place("a", 0), place("b", 90)];

  it("tells an opened, closed or moved tab from a new width and from neither", () => {
    expect(tabBarChange(before, [place("b", 0)])).toBe("order");
    expect(tabBarChange(before, [place("b", 0), place("a", 90)])).toBe("order");
    expect(tabBarChange(before, [place("a", 0, 120), place("b", 120)])).toBe("widths");
    expect(tabBarChange(before, [place("a", 40), place("b", 130)])).toBe("none");
  });

  it("takes a width that changed with the active tab for neither", () => {
    const from = [place("a", 0, 90, 0, true), place("b", 90, 90)];
    const to = [place("a", 0, 89), place("b", 89, 91, 0, true)];
    expect(tabBarChange(from, to)).toBe("none");
  });
});

describe("planTabSlides", () => {
  it("starts each tab after a closed one at its old place and leaves the others", () => {
    expect(
      planTabSlides({
        previous: [place("a", 0), place("b", 90), place("c", 180), place("+", 270, 28)],
        next: [place("a", 0), place("c", 90), place("+", 180, 28)],
        inFlight: still,
      }),
    ).toEqual([
      { key: "c", x: 90, y: 0 },
      { key: "+", x: 90, y: 0 },
    ]);
  });

  it("starts at the old place on screen when closing also moved the scroll", () => {
    expect(
      planTabSlides({
        previous: [place("a", 0, 90, 50), place("b", 90, 90, 50)],
        next: [place("b", 0, 90, 0)],
        inFlight: still,
      }),
    ).toEqual([{ key: "b", x: 40, y: 0 }]);
  });

  it("leaves the scroll out of a title change", () => {
    expect(
      planTabSlides({
        previous: [place("a", 0, 90, 0), place("b", 90, 90, 0)],
        next: [place("a", 0, 130, 40), place("b", 130, 90, 40)],
        inFlight: still,
      }),
    ).toEqual([{ key: "b", x: -40, y: 0 }]);
  });

  it("slides nothing when only the scroll or the bar's size moved things", () => {
    expect(
      planTabSlides({
        previous: [place("a", 0, 90, 0)],
        next: [place("a", 0, 90, 60)],
        inFlight: still,
      }),
    ).toEqual([]);
  });

  it("continues a tab moved again from where it is on screen", () => {
    expect(
      planTabSlides({
        previous: [place("a", 0), place("b", 90), place("c", 180)],
        next: [place("b", 0), place("c", 90)],
        inFlight: new Map([["c", { x: 35, y: 0 }]]),
      }),
    ).toEqual([
      { key: "b", x: 90, y: 0 },
      { key: "c", x: 125, y: 0 },
    ]);
  });
});
