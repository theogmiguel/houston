import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useState } from "react";

import { ChangedFilesBar, ChangedFilesList } from "./ChangedFilesBar";

const summary = {
  files: [{ path: "src/a.ts", kind: "modified", additions: 4, deletions: 1 }],
  filesTotal: { count: 1, additions: 4, deletions: 1 },
};

it("keeps Undo all and Keep all in the line's menu, off while the caller cannot run them", async () => {
  const onUndo = vi.fn();
  await using screen = await render(
    <ChangedFilesBar summary={summary} onReview={() => {}} onUndo={onUndo} />,
  );

  await screen.getByRole("button", { name: "More change actions" }).click();

  await expect
    .element(page.getByRole("menuitem", { name: "Keep all" }))
    .toHaveAttribute("aria-disabled", "true");
  await page.getByRole("menuitem", { name: "Undo all" }).click();
  expect(onUndo).toHaveBeenCalledOnce();
});

function Expandable() {
  const [expanded, setExpanded] = useState(false);
  return (
    <div>
      {expanded ? <ChangedFilesList summary={summary} onReview={() => {}} /> : null}
      <ChangedFilesBar
        summary={summary}
        onReview={() => {}}
        expanded={expanded}
        onExpandedChange={setExpanded}
      />
    </div>
  );
}

it("the count toggles the file list, one row per file with its own totals", async () => {
  const host = document.createElement("div");
  await using _screen = await render(<Expandable />, { container: host });
  expect(host.querySelector("[data-changed-files-list]")).toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  toggle.click();
  await vi.waitFor(() => expect(host.querySelector("[data-changed-files-list]")).not.toBeNull());
  const rows = host.querySelectorAll("[data-changed-files-list] li");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.textContent).toContain("a.ts");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});
