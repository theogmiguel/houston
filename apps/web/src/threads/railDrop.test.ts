import { describe, expect, it } from "vite-plus/test";

import {
  fullRailOrder,
  isSameSlot,
  moveKeyToSlot,
  planRailDrop,
  railItemsWithGap,
  railSlotAtPointer,
  type RailRowBox,
} from "./railDrop";

const rows = (...specs: ReadonlyArray<readonly [string, boolean?]>): RailRowBox[] =>
  specs.map(([key, pinned], index) => ({
    key,
    pinned: pinned ?? false,
    top: index * 30,
    height: 30,
  }));

describe("railSlotAtPointer", () => {
  const list = rows(["a"], ["b"], ["c"]);

  it("counts the rows whose midpoint lies above the pointer", () => {
    expect(railSlotAtPointer(list, 5, null)).toBe(0);
    expect(railSlotAtPointer(list, 20, null)).toBe(1);
    expect(railSlotAtPointer(list, 50, null)).toBe(2);
    expect(railSlotAtPointer(list, 500, null)).toBe(3);
    expect(railSlotAtPointer([], 10, null)).toBe(0);
  });

  it("leaves the dragged row out of the count", () => {
    const source = { key: "b", pinned: false };
    // Without b the rows are a and c, so the pointer over b's own slot means slot 1.
    expect(railSlotAtPointer(list, 40, source)).toBe(1);
    expect(railSlotAtPointer(list, 500, source)).toBe(2);
    expect(railSlotAtPointer(list, 0, source)).toBe(0);
  });

  it("keeps a dragged thread inside its own pinned or unpinned block", () => {
    const mixed = rows(["p1", true], ["p2", true], ["u1"], ["u2"]);
    expect(railSlotAtPointer(mixed, 500, { key: "x", pinned: true })).toBe(2);
    expect(railSlotAtPointer(mixed, 0, { key: "x", pinned: false })).toBe(2);
    expect(railSlotAtPointer(mixed, 500, { key: "x", pinned: false })).toBe(4);
  });
});

describe("moveKeyToSlot and isSameSlot", () => {
  it("places a key at a slot of the list without it", () => {
    expect(moveKeyToSlot(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(moveKeyToSlot(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveKeyToSlot(["a", "b"], "x", 1)).toEqual(["a", "x", "b"]);
    expect(moveKeyToSlot(["a", "b"], "a", 99)).toEqual(["b", "a"]);
  });

  it("knows a drop that changes nothing", () => {
    expect(isSameSlot(["a", "b", "c"], "b", 1)).toBe(true);
    expect(isSameSlot(["a", "b", "c"], "b", 0)).toBe(false);
    expect(isSameSlot(["a", "b", "c"], "c", 2)).toBe(true);
    expect(isSameSlot(["a", "b", "c"], "c", 99)).toBe(true);
    expect(isSameSlot(["a", "b"], "x", 0)).toBe(false);
  });
});

describe("fullRailOrder", () => {
  it("is the new row order when every member is a row", () => {
    expect(
      fullRailOrder({
        members: [
          { key: "a", railPosition: null },
          { key: "b", railPosition: null },
          { key: "c", railPosition: null },
        ],
        previousShown: ["a", "b", "c"],
        shown: ["c", "a", "b"],
      }),
    ).toEqual(["c", "a", "b"]);
  });

  it("keeps a held thread after the row it followed", () => {
    expect(
      fullRailOrder({
        members: [
          { key: "a", railPosition: 0 },
          { key: "held", railPosition: 1 },
          { key: "b", railPosition: 2 },
        ],
        previousShown: ["a", "b"],
        shown: ["b", "a"],
      }),
    ).toEqual(["b", "a", "held"]);
  });

  it("keeps a held thread that led the rail at the front", () => {
    expect(
      fullRailOrder({
        members: [
          { key: "held", railPosition: 0 },
          { key: "a", railPosition: 1 },
          { key: "b", railPosition: 2 },
        ],
        previousShown: ["a", "b"],
        shown: ["b", "a"],
      }),
    ).toEqual(["held", "b", "a"]);
  });

  it("lists a thread that arrives from another workspace once, where the rail shows it", () => {
    expect(
      fullRailOrder({
        members: [
          { key: "a", railPosition: 0 },
          { key: "arrived", railPosition: null },
          { key: "b", railPosition: 1 },
        ],
        previousShown: ["a", "b"],
        shown: ["a", "arrived", "b"],
      }),
    ).toEqual(["a", "arrived", "b"]);
  });

  it("keeps an unplaced held thread behind the last row it trailed", () => {
    expect(
      fullRailOrder({
        members: [
          { key: "a", railPosition: null },
          { key: "b", railPosition: null },
          { key: "held", railPosition: null },
        ],
        previousShown: ["a", "b"],
        shown: ["b", "a"],
      }),
    ).toEqual(["b", "held", "a"]);
  });
});

describe("railItemsWithGap", () => {
  const rows = ["a", "b", "c"].map((key) => ({ key }));
  const keys = (items: ReadonlyArray<{ key: string } | "gap">) =>
    items.map((item) => (item === "gap" ? "gap" : item.key));

  it("changes nothing without a gap", () => {
    expect(keys(railItemsWithGap(rows, "b", null))).toEqual(["a", "b", "c"]);
  });

  it("opens the gap before the row that will follow it, or at the end", () => {
    expect(keys(railItemsWithGap(rows, null, 1))).toEqual(["a", "gap", "b", "c"]);
    expect(keys(railItemsWithGap(rows, null, 3))).toEqual(["a", "b", "c", "gap"]);
    expect(keys(railItemsWithGap([], null, 0))).toEqual(["gap"]);
  });

  it("counts the slot without the dragged row and keeps that row's entry", () => {
    // Without b the rows are a and c, so slot 1 is before c; b's closed entry stays in place.
    expect(keys(railItemsWithGap(rows, "b", 1))).toEqual(["a", "b", "gap", "c"]);
    expect(keys(railItemsWithGap(rows, "b", 2))).toEqual(["a", "b", "c", "gap"]);
    expect(keys(railItemsWithGap(rows, "a", 0))).toEqual(["a", "gap", "b", "c"]);
  });
});

describe("planRailDrop", () => {
  const placed = (...keys: string[]) =>
    keys.map((key, index) => ({ key, railPosition: index as number | null }));
  const unplaced = (...keys: string[]) =>
    keys.map((key) => ({ key, railPosition: null as number | null }));

  it("plans nothing for a drop that leaves the rows where they are", () => {
    expect(
      planRailDrop({
        sourceKey: "b",
        sameWorkspace: true,
        index: 1,
        members: placed("a", "b", "c"),
        previousShown: ["a", "b", "c"],
      }),
    ).toBeNull();
  });

  it("stores the whole new order for a reorder inside the workspace", () => {
    const plan = planRailDrop({
      sourceKey: "a",
      sameWorkspace: true,
      index: 2,
      members: unplaced("a", "b", "c"),
      previousShown: ["a", "b", "c"],
    });
    expect(plan).toEqual({
      shown: ["b", "c", "a"],
      order: ["b", "c", "a"],
      prepare: null,
      railIndex: 2,
    });
  });

  it("places a thread from another workspace and first numbers an unplaced target", () => {
    const plan = planRailDrop({
      sourceKey: "x",
      sameWorkspace: false,
      index: 1,
      members: unplaced("a", "b"),
      previousShown: ["a", "b"],
    });
    expect(plan).toEqual({
      shown: ["a", "x", "b"],
      order: ["a", "x", "b"],
      prepare: ["a", "b"],
      railIndex: 1,
    });
  });

  it("skips the first numbering when the target is placed or empty", () => {
    const placedTarget = planRailDrop({
      sourceKey: "x",
      sameWorkspace: false,
      index: 0,
      members: placed("a", "b"),
      previousShown: ["a", "b"],
    });
    expect(placedTarget?.prepare).toBeNull();
    expect(placedTarget?.railIndex).toBe(0);
    const empty = planRailDrop({
      sourceKey: "x",
      sameWorkspace: false,
      index: 0,
      members: [],
      previousShown: [],
    });
    expect(empty).toEqual({ shown: ["x"], order: ["x"], prepare: null, railIndex: 0 });
  });

  it("counts the index in the order that holds the held threads too", () => {
    const plan = planRailDrop({
      sourceKey: "x",
      sameWorkspace: false,
      index: 1,
      members: [
        { key: "a", railPosition: 0 },
        { key: "held", railPosition: 1 },
        { key: "b", railPosition: 2 },
      ],
      previousShown: ["a", "b"],
    });
    expect(plan?.order).toEqual(["a", "held", "x", "b"]);
    expect(plan?.railIndex).toBe(2);
  });
});
