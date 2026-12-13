import { ThreadId, type WorktreeSetupSnapshot } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { WorktreeSetupCard } from "./WorktreeSetupCard";

const NOW = new Date("2026-10-26T12:00:10.000Z");

function snapshot(overrides: Partial<WorktreeSetupSnapshot>): WorktreeSetupSnapshot {
  return {
    threadId: ThreadId.make("thread-1"),
    phase: "running",
    startedAt: "2026-10-26T12:00:00.000Z",
    endedAt: null,
    branch: "houston/feature",
    baseRef: "main",
    worktreePath: "/repo/.houston/worktrees/feature",
    setupScript: null,
    stages: [
      {
        id: "fetch",
        status: "done",
        startedAt: "2026-10-26T12:00:00.000Z",
        endedAt: "2026-10-26T12:00:03.000Z",
        percent: null,
        detail: null,
        tail: [],
      },
      {
        id: "checkout",
        status: "running",
        startedAt: "2026-10-26T12:00:03.000Z",
        endedAt: null,
        percent: null,
        detail: null,
        tail: [],
      },
    ],
    error: null,
    sequence: 1,
    ...overrides,
  };
}

const card = (value: WorktreeSetupSnapshot) => (
  <WorktreeSetupCard snapshot={value} onCancel={null} onWorkLocally={null} onOpenTerminal={null} />
);

it("ticks the running stage while finished stages keep their duration", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(card(snapshot({})));
  // Assert synchronously: expect.element polls on timers these tests fake.
  const section = screen.getByRole("region", { name: "Worktree setup" });

  expect(section.element().textContent).toContain("Fetch base branch3s");
  expect(section.element().textContent).toContain("Check out files7s");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(section.element().textContent).toContain("Fetch base branch3s");
  expect(section.element().textContent).toContain("Check out files12s");
});

it("stops a stage interrupted by the setup ending at the setup's end", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  const failed = snapshot({ phase: "failed", endedAt: "2026-10-26T12:00:05.000Z" });
  await using screen = await render(card(failed));
  const section = screen.getByRole("region", { name: "Worktree setup" });

  expect(section.element().textContent).toContain("Check out files2s");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(section.element().textContent).toContain("Check out files2s");
});

function pullSnapshot(
  stage: Partial<WorktreeSetupSnapshot["stages"][number]>,
  overrides: Partial<WorktreeSetupSnapshot> = {},
  agentStage: Partial<WorktreeSetupSnapshot["stages"][number]> = {},
): WorktreeSetupSnapshot {
  return snapshot({
    branch: null,
    baseRef: null,
    worktreePath: null,
    stages: [
      {
        id: "pull",
        status: "running",
        startedAt: "2026-10-26T12:00:00.000Z",
        endedAt: null,
        percent: null,
        detail: null,
        tail: [],
      },
      {
        id: "agent",
        status: "pending",
        startedAt: null,
        endedAt: null,
        percent: null,
        detail: null,
        tail: [],
      },
    ].map((entry) =>
      entry.id === "pull" ? { ...entry, ...stage } : { ...entry, ...agentStage },
    ) as WorktreeSetupSnapshot["stages"],
    ...overrides,
  });
}

/**
 * A finished pull as the tracker writes it: the release starts the agent stage,
 * which is marked done before the snapshot finishes. A cancelled setup never
 * starts the agent, and its interrupted pull row is finished as skipped.
 */
function finishedPull(
  stage: Partial<WorktreeSetupSnapshot["stages"][number]>,
  phase: "done" | "cancelled" = "done",
): WorktreeSetupSnapshot {
  const endedAt = "2026-10-26T12:00:02.000Z";
  const pullEndedAt = phase === "cancelled" ? endedAt : "2026-10-26T12:00:01.000Z";
  return pullSnapshot(
    { endedAt: pullEndedAt, ...stage },
    { phase, endedAt },
    phase === "cancelled"
      ? {}
      : {
          status: "done",
          startedAt: "2026-10-26T12:00:01.000Z",
          endedAt,
        },
  );
}

it("shows the pull running with no worktree wording and no cancel", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(
    <WorktreeSetupCard
      snapshot={pullSnapshot({})}
      onCancel={() => {}}
      onWorkLocally={() => {}}
      onOpenTerminal={null}
    />,
  );
  const section = screen.getByRole("region", { name: "Checkout update" });
  expect(section.element().textContent).toContain("Updating checkout…");
  expect(section.element().textContent).toContain("Update checkout");
  expect(section.element().textContent).not.toContain("worktree");
  expect(section.element().textContent).not.toContain("Cancel");
  expect(section.element().textContent).not.toContain("Work locally");
});

it("shows a pulled checkout in the embedded card after release", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(
    <WorktreeSetupCard
      snapshot={finishedPull({ status: "done", detail: "pulled" })}
      onCancel={null}
      onWorkLocally={() => {}}
      onOpenTerminal={null}
      embedded
    />,
  );
  const section = screen.getByRole("region", { name: "Checkout update" });
  expect(section.element().textContent).toContain("Checkout updated");
  expect(section.element().textContent).toContain("Merged the latest changes");
  expect(section.element().textContent).not.toContain("Work locally");
  expect(section.element().textContent).not.toContain("worktree");
});

it("names the reason a pull was skipped", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(
    card(finishedPull({ status: "warning", detail: "skipped:working-tree-changes" })),
  );
  const section = screen.getByRole("region", { name: "Checkout update" });
  expect(section.element().textContent).toContain("Checkout not updated");
  expect(section.element().textContent).toContain("Uncommitted changes");
  expect(section.element().querySelector('[data-worktree-setup-status="warning"]')).not.toBeNull();
});

it("shows a failed pull as a warning with the turn still starting", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(card(finishedPull({ status: "warning", detail: "failed" })));
  const section = screen.getByRole("region", { name: "Checkout update" });
  expect(section.element().textContent).toContain("Checkout not updated");
  expect(section.element().textContent).toContain("The update failed");
});

it("shows a timed-out pull as a warning", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(card(finishedPull({ status: "warning", detail: "timed-out" })));
  const section = screen.getByRole("region", { name: "Checkout update" });
  expect(section.element().textContent).toContain("Checkout not updated");
  expect(section.element().textContent).toContain("The update timed out");
  expect(section.element().querySelector('[data-worktree-setup-status="warning"]')).not.toBeNull();
});

it("shows a cancelled pull when the run is stopped", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(card(finishedPull({ status: "skipped" }, "cancelled")));
  const section = screen.getByRole("region", { name: "Checkout update" });
  expect(section.element().textContent).toContain("Checkout update cancelled");
  expect(section.element().textContent).not.toContain("Worktree setup cancelled");
});

it("offers no Details button on a pull card, which has nothing to list", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  await using screen = await render(card(finishedPull({ status: "done", detail: "pulled" })));
  expect(screen.container.textContent).not.toContain("Details");
});

const captureDir = import.meta.env.VITE_HOUSTON_CAPTURE_DIR;

describe.skipIf(!captureDir)("pull card captures", () => {
  const states: ReadonlyArray<{ name: string; value: WorktreeSetupSnapshot }> = [
    { name: "pull-running", value: pullSnapshot({}) },
    { name: "pull-pulled", value: finishedPull({ status: "done", detail: "pulled" }) },
    { name: "pull-up-to-date", value: finishedPull({ status: "done", detail: "up-to-date" }) },
    {
      name: "pull-skipped",
      value: finishedPull({ status: "warning", detail: "skipped:working-tree-changes" }),
    },
    { name: "pull-timed-out", value: finishedPull({ status: "warning", detail: "timed-out" }) },
    { name: "pull-failed", value: finishedPull({ status: "warning", detail: "failed" }) },
    { name: "pull-cancelled", value: finishedPull({ status: "skipped" }, "cancelled") },
  ];
  it.each(states)("captures $name", async ({ name, value }) => {
    using _timers = fakeTimers();
    vi.setSystemTime(NOW);
    await using _screen = await render(card(value));
    await page.viewport(900, 480);
    await page.screenshot({ path: `${captureDir}/${name}.png` });
  });
});
