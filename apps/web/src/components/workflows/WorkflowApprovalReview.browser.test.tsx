import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { render } from "../../../test/render";
import { DETAIL_RELEASE } from "../../../test/workflowFixtures";
import { WorkflowApprovalActions } from "./WorkflowApprovalReview";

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
