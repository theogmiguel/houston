import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const calls = vi.hoisted(() => [] as string[]);
const toasts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const server = vi.hoisted(() => ({ failOn: null as string | null }));

vi.mock("../ui/toast", () => ({
  toastManager: { add: (toast: Record<string, unknown>) => toasts.push(toast) },
  stackedThreadToast: (toast: Record<string, unknown>) => toast,
}));
vi.mock("../../layout/threadWorkspaceCommands", () => {
  const step = (name: string) => (input: unknown) => {
    calls.push(`${name} ${JSON.stringify(input)}`);
    return server.failOn === name
      ? Promise.reject(new Error(`${name} refused`))
      : Promise.resolve({ previous: { workspaceId: null, paneId: null, index: null } });
  };
  return {
    createEmptyWorkspaceOnServer: () => Promise.resolve({ id: "new", name: "New" }),
    moveThreadToWorkspaceOnServer: step("move"),
    reorderWorkspaceThreadsOnServer: step("reorder"),
  };
});

import {
  applyOptimisticMemberships,
  setThreadMemberships,
  useThreadMembershipStore,
} from "../../layout/threadMembership";
import {
  moveThreadToWorkspaceWithFeedback,
  reorderThreadsWithFeedback,
} from "./workspaceMoveFeedback";

const thread = { environmentId: "env", threadId: "t1" };
const order = [thread, { environmentId: "env", threadId: "t2" }];

function seed() {
  setThreadMemberships(
    [
      {
        environmentId: "env",
        threadId: "t1",
        workspaceId: "a",
        parentThreadId: null,
        railPosition: null,
      },
      {
        environmentId: "env",
        threadId: "t2",
        workspaceId: "a",
        parentThreadId: null,
        railPosition: null,
      },
    ],
    true,
  );
}
const positions = () =>
  [...useThreadMembershipStore.getState().byThread].map(([key, entry]) => [
    key,
    entry.workspaceId,
    entry.railPosition,
  ]);

/** The rail shows the new order, as a drop does before asking the server. */
function showReorder() {
  return applyOptimisticMemberships(
    ["env:t2", "env:t1"].map((key, railPosition) => ({
      key,
      entry: { workspaceId: "a", parentThreadId: null, railPosition },
    })),
  );
}

describe("a refused change to the rail", () => {
  beforeEach(() => {
    calls.length = 0;
    toasts.length = 0;
    server.failOn = null;
    seed();
  });

  it("keeps the order a reorder showed once the server accepts it", async () => {
    const rollback = vi.fn(showReorder());
    expect(await reorderThreadsWithFeedback({ workspaceId: "a", order, rollback })).toBe(true);
    expect(rollback).not.toHaveBeenCalled();
    expect(positions()).toEqual([
      ["env:t1", "a", 1],
      ["env:t2", "a", 0],
    ]);
    expect(toasts).toEqual([]);
  });

  it("puts the rows back and explains when the server refuses a reorder", async () => {
    server.failOn = "reorder";
    const before = positions();
    const rollback = showReorder();
    expect(positions()).not.toEqual(before);
    expect(await reorderThreadsWithFeedback({ workspaceId: "a", order, rollback })).toBe(false);
    expect(positions()).toEqual(before);
    expect(toasts).toEqual([
      { type: "error", title: "Cannot reorder this thread", description: "reorder refused" },
    ]);
  });

  it("keeps a newer change from the server when it rolls back", async () => {
    server.failOn = "reorder";
    const rollback = showReorder();
    // Another window moved t1 meanwhile; that entry no longer holds what the drop wrote.
    setThreadMemberships(
      [
        {
          environmentId: "env",
          threadId: "t1",
          workspaceId: "b",
          parentThreadId: null,
          railPosition: 0,
        },
        {
          environmentId: "env",
          threadId: "t2",
          workspaceId: "a",
          parentThreadId: null,
          railPosition: 0,
        },
      ],
      true,
    );
    await reorderThreadsWithFeedback({ workspaceId: "a", order, rollback });
    expect(positions()).toEqual([
      ["env:t1", "b", 0],
      ["env:t2", "a", null],
    ]);
  });

  it("numbers the target's threads first, then moves with the slot", async () => {
    const rollback = vi.fn();
    const moved = await moveThreadToWorkspaceWithFeedback({
      thread,
      threadTitle: "One",
      target: { workspaceId: "b", name: "B" },
      nameOf: () => "B",
      onOpenTarget: () => {},
      rail: { prepare: [order[1]!], railIndex: 1, rollback },
    });
    expect(moved).toBe(true);
    expect(calls.map((call) => call.split(" ")[0])).toEqual(["reorder", "move"]);
    expect(calls[1]).toContain('"railIndex":1');
    expect(rollback).not.toHaveBeenCalled();
  });

  it("rolls back and moves nothing when the first numbering is refused", async () => {
    server.failOn = "reorder";
    const rollback = vi.fn();
    const moved = await moveThreadToWorkspaceWithFeedback({
      thread,
      threadTitle: null,
      target: { workspaceId: "b", name: "B" },
      nameOf: () => "B",
      onOpenTarget: () => {},
      rail: { prepare: [order[1]!], railIndex: 0, rollback },
    });
    expect(moved).toBe(false);
    expect(calls.map((call) => call.split(" ")[0])).toEqual(["reorder"]);
    expect(rollback).toHaveBeenCalledOnce();
    expect(toasts[0]).toMatchObject({ type: "error", title: "Cannot move this thread" });
  });

  it("rolls back when the server refuses the move itself", async () => {
    server.failOn = "move";
    const rollback = vi.fn();
    const moved = await moveThreadToWorkspaceWithFeedback({
      thread,
      threadTitle: null,
      target: { workspaceId: "b", name: "B" },
      nameOf: () => "B",
      onOpenTarget: () => {},
      rail: { prepare: null, railIndex: 0, rollback },
    });
    expect(moved).toBe(false);
    expect(rollback).toHaveBeenCalledOnce();
    expect(toasts[0]).toMatchObject({ description: "move refused" });
  });
});
