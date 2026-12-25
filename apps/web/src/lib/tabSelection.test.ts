import { describe, expect, it } from "vite-plus/test";

import { nextActiveIdAfterBulkClose, reorderTabGroup, selectTabRange } from "./tabSelection";

const items = ["a", "b", "c", "d", "e"];
const id = (item: string) => item;

describe("selectTabRange", () => {
  it("spans the anchor and the end in either direction", () => {
    expect(selectTabRange(items, id, "b", "d")).toEqual(["b", "c", "d"]);
    expect(selectTabRange(items, id, "d", "b")).toEqual(["b", "c", "d"]);
  });

  it("selects nothing when an end is not in the list", () => {
    expect(selectTabRange(items, id, "b", "gone")).toEqual([]);
  });
});

describe("nextActiveIdAfterBulkClose", () => {
  it("keeps an active item that stays", () => {
    expect(nextActiveIdAfterBulkClose(items, id, "a", new Set(["b", "c"]))).toBe("a");
  });

  it("takes the slot the closed active item sat in", () => {
    expect(nextActiveIdAfterBulkClose(items, id, "b", new Set(["b", "c"]))).toBe("d");
  });

  it("clamps to the last remaining item", () => {
    expect(nextActiveIdAfterBulkClose(items, id, "e", new Set(["d", "e"]))).toBe("c");
  });

  it("is null when nothing remains", () => {
    expect(nextActiveIdAfterBulkClose(["a"], id, "a", new Set(["a"]))).toBeNull();
  });
});

describe("reorderTabGroup", () => {
  it("moves the group together, keeping its order", () => {
    expect(reorderTabGroup(items, id, new Set(["b", "d"]), 0)).toEqual(["b", "d", "a", "c", "e"]);
    expect(reorderTabGroup(items, id, new Set(["a", "b"]), 2)).toEqual(["c", "d", "a", "b", "e"]);
  });

  it("clamps an index past the end", () => {
    expect(reorderTabGroup(items, id, new Set(["a"]), 99)).toEqual(["b", "c", "d", "e", "a"]);
  });
});
