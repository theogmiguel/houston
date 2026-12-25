import { RuntimeRequestId } from "@houston-app/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";

function actions(grantLabel: string) {
  return (
    <TooltipProvider>
      <ComposerPendingApprovalActions
        requestId={RuntimeRequestId.make("request")}
        isResponding={false}
        canRespond
        options={[
          { decision: "decline", label: "Decline" },
          { decision: "acceptForSession", label: grantLabel },
          { decision: "accept", label: "Approve" },
        ]}
        onRespondToApproval={async () => {}}
      />
    </TooltipProvider>
  );
}

it("keeps a short standing grant in the row", async () => {
  await using _screen = await render(actions("Allow this session"), { router: false });

  await expect.element(page.getByRole("button", { name: "Allow this session" })).toBeVisible();
});

it("moves a longer grant to the menu, where its whole scope reads", async () => {
  const scope = "Allow every git push to any remote for this session";
  await using _screen = await render(actions(scope), { router: false });

  await expect.element(page.getByRole("button", { name: scope })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "More approval options" }).click();
  const label = page.getByRole("menuitem", { name: scope }).element().querySelector("span")!;
  expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
});
