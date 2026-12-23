import { ProviderDriverKind } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";

describe("thread command subtitle", () => {
  it("keeps the pull request number clear of the provider icon when space runs out", async () => {
    await using screen = await render(
      <div style={{ width: 200 }}>
        <ThreadCommandSubtitle
          projectTitle="a-project-with-a-very-long-directory-name"
          branch="feature/an-unreasonably-long-branch-name-that-never-fits"
          worktreePath="/tmp/worktree"
          isCurrent={false}
          pullRequest={
            <span data-testid="pr" style={{ whiteSpace: "nowrap" }}>
              #123456
            </span>
          }
          driverKind={ProviderDriverKind.make("claudeAgent")}
          providerDisplayName="Claude"
        />
      </div>,
      { router: false },
    );
    const line = screen.container.firstElementChild!.firstElementChild as HTMLElement;
    const number = screen.getByTestId("pr").element().getBoundingClientRect();
    const icon = line.lastElementChild!.getBoundingClientRect();
    expect(number.right).toBeLessThanOrEqual(icon.left);
    expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  });
});
