import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  tags: [],
  tagSuggestions: [],
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

type MenuItem = ReturnType<typeof buildThreadActionMenuItems>[number];

/** Finds an item at any depth, since related actions sit behind Hand off, Organise and Copy. */
function findItem(items: ReadonlyArray<MenuItem>, id: string): MenuItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const nested = findItem(item.children ?? [], id);
    if (nested) return nested;
  }
  return undefined;
}

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = [
        reversed ? "unsnooze" : "snooze",
        reversed ? "unsettle" : "settle",
        "rename",
        "regenerate-title",
        "auto-settle",
        "archive",
        "delete",
      ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "organise")?.children?.find((c) => c.id === "tags")
          ?.disabled,
      ).toBe(true);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(findItem(items, "turn-into-project")?.disabled).toBe(true);
  });

  it("offers each workspace tag as a toggle and keeps the editor last", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      tags: ["private"],
      tagSuggestions: ["demo", "private"],
    });
    const tags = findItem(items, "tags");
    expect(tags?.children?.map((item) => [item.id, item.checked])).toEqual([
      ["tag-toggle:demo", false],
      ["tag-toggle:private", true],
      ["tag-edit", undefined],
    ]);
  });

  it("never offers a pin action", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      branch: "main",
      projectFilter: { label: "Houston", isActive: false },
      canTurnIntoProject: true,
    });
    expect(items.map((item) => item.id)).not.toContain("pin");
    expect(items.map((item) => item.id)).not.toContain("unpin");
    expect(items.map((item) => item.label)).not.toContain("Pin thread");
    expect(items.map((item) => item.label)).not.toContain("Unpin thread");
  });

  it("orders the thread actions as one menu of twelve items", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canFind: true,
      branch: "main",
      canStartBranchThread: true,
      canFork: true,
      projectFilter: { label: "Houston", isActive: false },
    });
    expect(items.map((item) => item.id)).toEqual([
      "snooze",
      "settle",
      "mark-unread",
      "rename",
      "regenerate-title",
      "auto-settle",
      "find",
      "hand-off",
      "organise",
      "copy",
      "archive",
      "delete",
    ]);
    expect(items.filter((item) => item.separatorBefore).map((item) => item.id)).toEqual([
      "rename",
      "hand-off",
      "archive",
    ]);
    const children = (id: string) =>
      items.find((item) => item.id === id)?.children?.map((item) => item.id);
    expect(children("hand-off")).toEqual(["new-thread-on-branch", "fork-thread"]);
    expect(children("organise")).toEqual(["tags", "filter-by-project", "project-settings"]);
  });

  it("shows Auto-close behavior whenever the server supports auto-settle opt-out", () => {
    const ids = (autoSettleOptOut: boolean) =>
      buildThreadActionMenuItems({
        ...baseState,
        supports: { ...baseState.supports, autoSettleOptOut },
      }).map((item) => item.id);
    expect(ids(true)).toContain("auto-settle");
    expect(ids(false)).not.toContain("auto-settle");
  });

  it("offers Hand off only when one of its actions applies, and disables Fork while running", () => {
    const ids = (state: Partial<ThreadActionMenuState>) =>
      buildThreadActionMenuItems({ ...baseState, ...state }).map((item) => item.id);
    expect(ids({})).not.toContain("hand-off");
    const running = buildThreadActionMenuItems({ ...baseState, canFork: true, isRunning: true });
    expect(
      running.find((item) => item.id === "hand-off")?.children?.map((c) => [c.id, c.disabled]),
    ).toEqual([["fork-thread", true]]);
    expect(threadActionRequiresOperate("fork-thread")).toBe(true);
    expect(threadActionRequiresOperate("new-thread-on-branch")).toBe(false);
  });

  it("offers Move to workspace with every other workspace and New workspace, and nothing for a thread that cannot move", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      workspace: {
        targets: [
          { workspaceId: "w2", name: "Reviews" },
          { workspaceId: "w3", name: "Today" },
        ],
      },
    });
    const move = findItem(items, "move-to-workspace");
    expect(move?.label).toBe("Move to workspace");
    expect(move?.children?.map((item) => [item.id, item.label])).toEqual([
      ["move-to-workspace:w2", "Reviews"],
      ["move-to-workspace:w3", "Today"],
      ["move-to-new-workspace", "New workspace"],
    ]);
    const alone = buildThreadActionMenuItems({ ...baseState, workspace: { targets: [] } });
    expect(
      findItem(alone, "move-to-workspace")?.children?.map((item) => [item.id, item.label]),
    ).toEqual([["move-to-new-workspace", "New workspace"]]);
    // A child thread follows its parent: the surface passes no workspace, so no item appears.
    const child = buildThreadActionMenuItems({ ...baseState, workspace: undefined });
    expect(findItem(child, "move-to-workspace")).toBeUndefined();
    expect(threadActionRequiresOperate("move-to-workspace:w2")).toBe(false);
    expect(threadActionRequiresOperate("move-to-new-workspace")).toBe(false);
  });

  it("keeps every action of the previous menu reachable", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      branch: "main",
      canFind: true,
      canStartBranchThread: true,
      canFork: true,
      canTurnIntoProject: true,
      projectFilter: { label: "Houston", isActive: false },
    });
    const ids = (list: ReadonlyArray<{ id: string; children?: ReadonlyArray<never> }>): string[] =>
      list.flatMap((item) => [item.id, ...ids((item.children ?? []) as never)]);
    expect(ids(items as never)).toEqual(
      expect.arrayContaining([
        "find",
        "new-thread-on-branch",
        "fork-thread",
        "settle",
        "snooze",
        "rename",
        "regenerate-title",
        "tags",
        "mark-unread",
        "filter-by-project",
        "turn-into-project",
        "auto-settle",
        "auto-settle:enabled",
        "copy",
        "copy-path",
        "copy-branch",
        "copy-thread",
        "copy-thread-id",
        "project-settings",
        "archive",
        "delete",
      ]),
    );
  });

  it("leaves no rule behind when a group is empty", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      supports: { ...baseState.supports, settlement: false, snooze: false },
    });
    expect(items[0]?.separatorBefore).toBeFalsy();
    expect(items.map((item) => item.id).slice(0, 2)).toEqual(["mark-unread", "rename"]);
  });

  it("hides thread actions the surface cannot perform", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canFind: false,
      hasThread: false,
    });
    expect(items).toEqual([]);
  });
});
