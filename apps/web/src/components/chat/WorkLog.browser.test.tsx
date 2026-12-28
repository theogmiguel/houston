import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { WorkLogButton, WorkLogDetails, WorkLogList, WorkLogRow } from "./WorkLog";

it("draws a work row as quiet text: no border and no fill at rest", async () => {
  await using screen = await render(
    <WorkLogList>
      <WorkLogButton label="Worked for 20s" />
    </WorkLogList>,
  );
  const row = screen.getByRole("button", { name: /Worked for 20s/ }).element();
  const rest = getComputedStyle(row);
  expect(rest.borderTopWidth).toBe("0px");
  expect(rest.backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

it("starts text details under the row's label, not under its icon", async () => {
  await using screen = await render(
    <WorkLogList>
      <WorkLogRow
        icon={<span data-testid="icon">i</span>}
        label={<span data-testid="label">Read the file</span>}
      >
        <WorkLogDetails kind="text">
          <span data-testid="detail">detail</span>
        </WorkLogDetails>
      </WorkLogRow>
    </WorkLogList>,
  );
  const left = (testId: string) =>
    screen.container.querySelector(`[data-testid="${testId}"]`)!.getBoundingClientRect().left;
  expect(left("detail")).toBeCloseTo(left("label"), 0);
  expect(left("detail")).toBeGreaterThan(left("icon") + 14);
});
