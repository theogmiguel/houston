import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { isMacPlatform } from "../lib/utils";
import { buildLayout } from "./layoutFixtures";
import { useLayoutStore } from "./layoutStore";
import {
  clearPaneTabSelection,
  handlePaneTabClick,
  hasPaneTabSelection,
  isLayoutTabSelected,
  readSelectedLayoutTabIds,
} from "./paneTabSelection";

const plain = { shiftKey: false, metaKey: false, ctrlKey: false, altKey: false };
const onMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
const toggle = { ...plain, metaKey: onMac, ctrlKey: !onMac };
const shift = { ...plain, shiftKey: true };
const click = (modifiers: typeof plain, tabId: string, active = false) =>
  handlePaneTabClick({ ...modifiers, preventDefault: () => {} }, tabId, { active });

beforeEach(() => {
  useLayoutStore
    .getState()
    .setLayoutFromServer(buildLayout([[[["a", "b", "c", "d", "e"]], [["x", "y"]]]]));
});
afterEach(() => {
  clearPaneTabSelection();
  useLayoutStore.getState().reset();
});

describe("pane tab selection", () => {
  it("toggles tabs from the active one, and needs two to count as a selection", () => {
    expect(click(toggle, "c")).toBe(true);
    expect(readSelectedLayoutTabIds()).toEqual(["a", "c"]);
    expect(click(toggle, "e")).toBe(true);
    expect(readSelectedLayoutTabIds()).toEqual(["a", "c", "e"]);
    click(toggle, "e");
    click(toggle, "c");
    expect(hasPaneTabSelection()).toBe(false);
    expect(readSelectedLayoutTabIds()).toEqual([]);
  });

  it("selects the range from the active tab with shift, in pane order", () => {
    click(shift, "d");
    expect(readSelectedLayoutTabIds()).toEqual(["a", "b", "c", "d"]);
    click(shift, "b");
    expect(readSelectedLayoutTabIds()).toEqual(["a", "b"]);
  });

  it("keeps toggled tabs when a shift range extends them", () => {
    click(toggle, "c");
    click(toggle, "e");
    click(shift, "d");
    expect(readSelectedLayoutTabIds()).toEqual(["a", "c", "d", "e"]);
  });

  it("focuses the pane of a tab selected from an unfocused pane", () => {
    click(toggle, "y");
    expect(useLayoutStore.getState().layout.workspaces[0]!.focusedPaneId).toBe("w0c1p0");
    expect(readSelectedLayoutTabIds()).toEqual(["x", "y"]);
  });

  it("lets a plain click end the selection, consuming it only on the active tab", () => {
    click(toggle, "c");
    expect(click(plain, "b", false)).toBe(false);
    expect(hasPaneTabSelection()).toBe(false);
    click(toggle, "c");
    expect(click(plain, "a", true)).toBe(true);
    expect(hasPaneTabSelection()).toBe(false);
  });

  it("ends when the focused pane changes or a selected tab leaves", () => {
    click(toggle, "c");
    useLayoutStore.getState().focusPane("w0c1p0");
    expect(isLayoutTabSelected("c")).toBe(false);
    useLayoutStore.getState().focusPane("w0c0p0");
    click(toggle, "c");
    useLayoutStore.getState().closeTab("c");
    expect(hasPaneTabSelection()).toBe(false);
  });

  it("ends when the active tab changes", () => {
    click(toggle, "c");
    useLayoutStore.getState().focusTab("b");
    expect(hasPaneTabSelection()).toBe(false);
  });
});
