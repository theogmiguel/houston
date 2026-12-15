import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { setAppearanceMode } from "~/hooks/useTheme";

import { render } from "../../../test/render";
import { DETAIL_RELEASE } from "../../../test/workflowFixtures";
import { WorkflowApprovalActions } from "./WorkflowApprovalReview";

/** Photographs the open state in both themes when HOUSTON_CAPTURE_DIR is set; otherwise does nothing. */
async function shoot(name: string) {
  if ((await commands.captureDirectory()) === null) return;
  for (const theme of ["light", "dark"] as const) {
    setAppearanceMode(theme);
    // The theme class settles a frame after it flips, which no DOM event announces.
    // oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
    await new Promise((resolve) => setTimeout(resolve, 600));
    const picture = await page.screenshot({ base64: true });
    const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
    await commands.writeCapture(`${name}-${theme}`, base64);
  }
  setAppearanceMode("light");
}

const actions = (canApprove: boolean) => (
  <WorkflowApprovalActions
    detail={DETAIL_RELEASE}
    approveLabel="Approve and run release"
    busy={false}
    canApprove={canApprove}
    onApprove={() => {}}
    onDeny={() => {}}
  />
);

it("says why approve and deny are off for a session without terminal access", async () => {
  await using _screen = await render(actions(false), { router: false });
  const approve = page.getByRole("button", { name: "Approve and run release" });
  await expect.element(approve).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Deny" })).toBeDisabled();
  await expect
    .element(page.getByText(/This session cannot approve or deny workflows/))
    .toBeInTheDocument();
  const reason = document.getElementById(
    (approve.element() as HTMLElement).getAttribute("aria-describedby") ?? "",
  );
  expect(reason?.textContent).toMatch(/terminal access/);
  await shoot("thread-approval-no-scope");
});

it("gives a session with terminal access no reason and live buttons", async () => {
  const approved = vi.fn();
  await using _screen = await render(
    <WorkflowApprovalActions
      detail={DETAIL_RELEASE}
      approveLabel="Approve"
      busy={false}
      canApprove
      onApprove={approved}
    />,
    { router: false },
  );
  await expect.element(page.getByRole("button", { name: "Approve" })).toBeEnabled();
  expect(page.getByText(/This session cannot approve/).elements()).toHaveLength(0);
  await page.getByRole("button", { name: "Approve" }).click();
  expect(approved).toHaveBeenCalledTimes(1);
});
