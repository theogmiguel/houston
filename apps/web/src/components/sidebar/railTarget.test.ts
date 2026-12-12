import { describe, expect, it } from "vite-plus/test";

import type { TabDragSource, ThreadDragSource } from "../../threads/threadDrag";
import { dragSourceThreadKey, resolveRailTarget, type RailTargetInput } from "./railTarget";

const card = (workspaceId: string | null): ThreadDragSource => ({
  workspaceId,
  threadId: "t1",
  environmentId: "env",
  projectId: "p",
});

const base = (overrides: Partial<RailTargetInput>): RailTargetInput => ({
  workspaceId: "ws-a",
  point: { x: 0, y: 0 },
  source: card("ws-b"),
  list: null,
  rowKeys: [],
  reorderable: true,
  heading: false,
  sourcePinned: false,
  slotUnderSort: () => undefined,
  ...overrides,
});

describe("dragSourceThreadKey", () => {
  it("names the thread a card or a thread tab carries, and nothing for other tabs", () => {
    const tab = (thread: TabDragSource["thread"]): TabDragSource => ({
      tabId: "tab",
      workspaceId: "ws-a",
      thread,
      title: null,
    });
    const cardKey = dragSourceThreadKey(card("ws-a"));
    expect(cardKey).not.toBeNull();
    expect(dragSourceThreadKey(tab({ environmentId: "env", threadId: "t1" }))).toBe(cardKey);
    expect(dragSourceThreadKey(tab(null))).toBeNull();
  });
});

describe("resolveRailTarget", () => {
  it("is no target on the workspace the thread sits in under a time sort", () => {
    expect(resolveRailTarget(base({ source: card("ws-a"), reorderable: false }))).toBeNull();
  });

  it("is no target on its own workspace when the thread is not one of the rows", () => {
    expect(resolveRailTarget(base({ source: card("ws-a"), rowKeys: ["other"] }))).toBeNull();
  });

  it("targets its own workspace under the grid sort, with the slot the heading means", () => {
    const key = dragSourceThreadKey(card("ws-a"))!;
    expect(
      resolveRailTarget(
        base({ source: card("ws-a"), rowKeys: [key], heading: true, list: {} as HTMLElement }),
      ),
    ).toEqual({ kind: "workspace", workspaceId: "ws-a", heading: true, index: 0 });
  });

  it("leaves the slot to the rail for a collapsed workspace", () => {
    expect(resolveRailTarget(base({ list: null }))).toEqual({
      kind: "workspace",
      workspaceId: "ws-a",
    });
  });

  it("asks the sort where a time-ordered rail would draw the thread", () => {
    expect(resolveRailTarget(base({ reorderable: false, slotUnderSort: () => 3 }))).toEqual({
      kind: "workspace",
      workspaceId: "ws-a",
      index: 3,
    });
  });

  it("gives a tab with no server thread no slot", () => {
    const tab: TabDragSource = { tabId: "t", workspaceId: "ws-b", thread: null, title: null };
    expect(resolveRailTarget(base({ source: tab, list: {} as HTMLElement }))).toEqual({
      kind: "workspace",
      workspaceId: "ws-a",
    });
  });
});
