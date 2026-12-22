import type { OrchestrationV2TurnItem } from "@houston-app/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { TimelineFileChangeCard } from "./TimelineFileChangeCard";

type FileChangeItem = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;

// Composed fixture: only the fields the card reads are populated.
function fileChange(extra: Partial<FileChangeItem> = {}): FileChangeItem {
  return {
    type: "file_change",
    fileName: "/work/atlas-api/CHANGELOG.md",
    additions: 5,
    deletions: 0,
    ...extra,
  } as FileChangeItem;
}

function resolveRadius(value: string): string {
  const probe = document.createElement("span");
  probe.style.borderTopLeftRadius = value;
  document.body.append(probe);
  const radius = getComputedStyle(probe).borderTopLeftRadius;
  probe.remove();
  return radius;
}

it("draws a change as one quiet line, with Open diff inside on the right", async () => {
  await using screen = await render(
    <TimelineFileChangeCard
      item={fileChange()}
      workspaceRoot="/work/atlas-api"
      onOpenDiff={() => {}}
    />,
    { router: false },
  );
  const section = screen.container.querySelector<HTMLElement>(
    'section[aria-label="Diff for atlas-api/CHANGELOG.md"]',
  )!;
  const row = section.querySelector<HTMLElement>("[data-timeline-changes] > div")!;
  const style = getComputedStyle(row);
  expect(style.borderTopWidth).toBe("0px");
  expect(style.borderTopLeftRadius).toBe(resolveRadius("var(--r-ctl)"));
  expect(style.height).toBe("28px");

  // The open action sits inside the row, at its right edge.
  const open = screen.getByRole("button", { name: "Open diff" }).element();
  const box = row.getBoundingClientRect();
  const openBox = open.getBoundingClientRect();
  expect(openBox.right).toBeLessThanOrEqual(box.right);
  expect(box.right - openBox.right).toBeLessThan(12);
  expect(openBox.left).toBeGreaterThan(box.left + box.width / 2);
});

it("names the changed file with its nearest folder and keeps the full path in its label", async () => {
  await using screen = await render(
    <TimelineFileChangeCard
      item={fileChange({ fileName: "/tmp/claude-1000/scratch/d7bca/survey-cases-cleanup.py" })}
      workspaceRoot={undefined}
    />,
    { router: false },
  );
  const link = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Open diff for"]',
  )!;
  expect(link.textContent).toBe("…/d7bca/survey-cases-cleanup.py");
  expect(link.getAttribute("aria-label")).toBe(
    "Open diff for /tmp/claude-1000/scratch/d7bca/survey-cases-cleanup.py",
  );
});

it.each([
  { name: "no counts", additions: 0, deletions: 0, stat: false },
  { name: "added lines", additions: 22, deletions: 0, stat: true },
])(
  "shows the stat only when the change has lines ($name)",
  async ({ additions, deletions, stat }) => {
    await using screen = await render(
      <TimelineFileChangeCard
        item={fileChange({ additions, deletions })}
        workspaceRoot="/work/atlas-api"
      />,
      { router: false },
    );
    const group = screen.container.querySelector('[role="group"]');
    expect(group !== null).toBe(stat);
    expect(screen.container.textContent).not.toContain("+0");
  },
);

it("keeps the inline diff behind the shared row and qualifies it with its own line numbers", async () => {
  await using screen = await render(
    <TimelineFileChangeCard
      item={fileChange({ diffStr: "@@ -1,1 +1,2 @@\n context\n+added\n" })}
      workspaceRoot="/work/atlas-api"
    />,
    { router: false },
  );
  const row = screen.container.querySelector<HTMLElement>("[data-timeline-changes] > div")!;
  expect(getComputedStyle(row).borderTopLeftRadius).toBe(resolveRadius("var(--r-ctl)"));
  await screen.getByRole("button", { name: "Expand 1 file" }).click();
  await expect.element(screen.getByText("context")).toBeVisible();
  await expect.element(screen.getByText("added")).toBeVisible();
});
it("starts a native drag for a changed file chip", async () => {
  const startFileDrag = vi.fn(async () => {});
  using _bridge = stubGlobal("hostBridge", { startFileDrag });
  await using screen = await render(
    <TimelineFileChangeCard item={fileChange()} workspaceRoot="/work/atlas-api" />,
    { router: false },
  );
  const chip = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="Open diff for atlas-api/CHANGELOG.md"]',
  )!;
  const event = new DragEvent("dragstart", { bubbles: true, cancelable: true });

  chip.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(true);
  expect(startFileDrag).toHaveBeenCalledWith({
    path: "/work/atlas-api/CHANGELOG.md",
    workspaceRoot: "/work/atlas-api",
  });
});
