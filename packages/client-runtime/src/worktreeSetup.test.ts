import { ThreadId, type WorktreeSetupSnapshot } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  hasPullStage,
  pullOutcomeText,
  pullSetupHeader,
  pullStageDetailText,
  resolveHeldWorktreeSetup,
  resolveVisibleWorktreeSetup,
} from "./worktreeSetup.ts";

function snapshot(overrides: Partial<WorktreeSetupSnapshot> = {}): WorktreeSetupSnapshot {
  return {
    threadId: ThreadId.make("thread-1"),
    phase: "done",
    startedAt: "2026-10-26T12:00:00.000Z",
    endedAt: "2026-10-26T12:00:02.000Z",
    branch: null,
    baseRef: null,
    worktreePath: null,
    setupScript: null,
    stages: [
      {
        id: "pull",
        status: "done",
        startedAt: "2026-10-26T12:00:00.000Z",
        endedAt: "2026-10-26T12:00:01.000Z",
        percent: null,
        detail: "pulled",
        tail: [],
      },
      {
        id: "agent",
        status: "done",
        startedAt: "2026-10-26T12:00:01.000Z",
        endedAt: "2026-10-26T12:00:02.000Z",
        percent: null,
        detail: null,
        tail: [],
      },
    ],
    error: null,
    sequence: 2,
    ...overrides,
  };
}

describe("the launch pull", () => {
  it("keeps a finished pull snapshot after the turn starts until a follow-up", () => {
    const pull = snapshot();
    expect(
      resolveVisibleWorktreeSetup({
        live: pull,
        recorded: null,
        turnStarted: true,
        followUpSent: false,
      }),
    ).toBe(pull);
    expect(
      resolveVisibleWorktreeSetup({
        live: pull,
        recorded: null,
        turnStarted: true,
        followUpSent: true,
      }),
    ).toBeNull();
  });

  it("still hides a finished worktree setup once the turn starts", () => {
    const worktree = snapshot({
      stages: [
        {
          id: "agent",
          status: "done",
          startedAt: null,
          endedAt: null,
          percent: null,
          detail: null,
          tail: [],
        },
      ],
    });
    expect(
      resolveVisibleWorktreeSetup({
        live: worktree,
        recorded: null,
        turnStarted: true,
        followUpSent: false,
      }),
    ).toBeNull();
  });

  it("has text for every outcome", () => {
    const outcomes = [
      "pulled",
      "up-to-date",
      "skipped:disabled",
      "skipped:not-a-repository",
      "skipped:not-on-default-branch",
      "skipped:no-upstream",
      "skipped:working-tree-changes",
      "skipped:local-commits-ahead",
      "failed",
      "timed-out",
    ] as const;
    for (const outcome of outcomes) {
      expect(pullOutcomeText(outcome).header.length).toBeGreaterThan(0);
      expect(pullOutcomeText(outcome).detail.length).toBeGreaterThan(0);
      expect(pullStageDetailText(outcome)).toBe(pullOutcomeText(outcome).detail);
    }
    expect(pullStageDetailText(null)).toBeNull();
    expect(pullStageDetailText("not-an-outcome")).toBeNull();
  });

  it("derives the header from the pull outcome, never from prose", () => {
    const header = (
      stage: Partial<WorktreeSetupSnapshot["stages"][number]>,
      phase: WorktreeSetupSnapshot["phase"] = "running",
    ) =>
      pullSetupHeader(
        snapshot({
          phase,
          stages: [{ ...snapshot().stages[0]!, ...stage }],
        }),
      );
    expect(header({ status: "running", detail: null })).toBe("Updating checkout…");
    expect(header({ status: "done", detail: "pulled" }, "cancelled")).toBe("Checkout updated");
    expect(header({ status: "done", detail: "up-to-date" })).toBe("Checkout up to date");
    expect(header({ status: "warning", detail: "timed-out" })).toBe("Checkout not updated");
    expect(header({ status: "skipped", detail: null }, "cancelled")).toBe(
      "Checkout update cancelled",
    );
    expect(pullSetupHeader(snapshot({ stages: [] }))).toBeNull();
  });

  it("recognizes a snapshot that carries the pull stage", () => {
    expect(hasPullStage(snapshot())).toBe(true);
    expect(hasPullStage(snapshot({ stages: [] }))).toBe(false);
    expect(hasPullStage(null)).toBe(false);
  });

  it("drops the held pull snapshot when the server publishes null, keeping a worktree hold", () => {
    const pull = snapshot();
    const worktree = snapshot({
      stages: [
        {
          id: "agent",
          status: "done",
          startedAt: null,
          endedAt: null,
          percent: null,
          detail: null,
          tail: [],
        },
      ],
    });
    // The pull's retention ended: the held finished copy goes away.
    expect(resolveHeldWorktreeSetup({ held: pull, latest: null, routeChanged: false })).toBeNull();
    // A worktree setup keeps its existing hold across the same null.
    expect(resolveHeldWorktreeSetup({ held: worktree, latest: null, routeChanged: false })).toBe(
      worktree,
    );
    // No snapshot yet: nothing changes.
    expect(resolveHeldWorktreeSetup({ held: pull, latest: undefined, routeChanged: false })).toBe(
      pull,
    );
    // A route change drops the hold.
    expect(resolveHeldWorktreeSetup({ held: pull, latest: pull, routeChanged: true })).toBeNull();
    // A newer live snapshot wins; an older one does not replace the held copy.
    const newer = snapshot({ sequence: 3 });
    const older = snapshot({ sequence: 1 });
    expect(resolveHeldWorktreeSetup({ held: newer, latest: older, routeChanged: false })).toBe(
      newer,
    );
    expect(resolveHeldWorktreeSetup({ held: older, latest: newer, routeChanged: false })).toBe(
      newer,
    );
  });
});
