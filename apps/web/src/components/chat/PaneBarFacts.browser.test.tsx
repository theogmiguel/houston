import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { RowPullRequest } from "../../threads/rowPullRequest";
import { LayoutTabBar, LayoutTabBarActions } from "../ui/layout-pane";
import { TooltipProvider } from "../ui/tooltip";
import { PaneBarFacts } from "./PaneBarFacts";

const shell = vi.hoisted(() => ({ current: null as EnvironmentThreadShell | null }));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => shell.current,
  useProject: () => null,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: null })) as never,
}));
vi.mock(import("../../hooks/useSupportsMultiplePullRequests"), () => ({
  useSupportsMultiplePullRequests: () => false,
}));

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t1") };

const pullRequest = (overrides: Partial<RowPullRequest> = {}): RowPullRequest => ({
  number: 1204,
  url: "https://github.com/acme/app/pull/1204",
  state: "open",
  title: "Tabs",
  checksState: "passing",
  ...overrides,
});

function bar(input: {
  branch: string | null;
  pullRequest?: RowPullRequest | null;
  compact?: boolean;
  width?: number;
  onOpenDetails?: () => void;
}) {
  shell.current = {
    id: "t1",
    environmentId: "env-1",
    branch: input.branch,
    worktreePath: null,
    projectId: "p1",
  } as unknown as EnvironmentThreadShell;
  return (
    <TooltipProvider delay={0}>
      <div style={{ width: input.width ?? 1200 }}>
        <LayoutTabBar placement="window">
          <LayoutTabBarActions data-compact-facts={input.compact ? "" : undefined}>
            <PaneBarFacts
              threadRef={threadRef}
              pullRequest={input.pullRequest ?? null}
              pullRequestCount={1}
              details={{
                threadPanelOpen: false,
                threadPanelPresentation: "inline",
                onToggleThreadPanel: input.onOpenDetails ?? (() => {}),
              }}
            />
          </LayoutTabBarActions>
        </LayoutTabBar>
      </div>
    </TooltipProvider>
  );
}

const branchText = (root: Element) =>
  root.querySelector<HTMLElement>("[data-pane-bar-branch] svg + *")!;

describe("pane bar facts", () => {
  it("draws nothing for a thread with no branch and no pull request", async () => {
    await using screen = await render(bar({ branch: null }), { router: false });
    expect(screen.container.querySelector("[data-pane-bar-facts]")).toBeNull();
  });

  it("names the branch and opens thread details from it", async () => {
    const onOpenDetails = vi.fn();
    await using screen = await render(bar({ branch: "feat/tabs", onOpenDetails }), {
      router: false,
    });
    await screen.getByRole("button", { name: "Branch feat/tabs: show thread details" }).click();
    expect(onOpenDetails).toHaveBeenCalledOnce();
  });

  it.each([
    ["passing", "open", 2],
    ["failing", "open", 2],
    ["pending", "draft", 2],
    ["passing", "merged", 1],
  ] as const)("draws %s checks of a %s pull request", async (checksState, state, icons) => {
    await using screen = await render(
      bar({ branch: "feat/tabs", pullRequest: pullRequest({ checksState, state }) }),
      { router: false },
    );
    const badge = screen.container.querySelector("[data-pane-bar-pull-request]")!;
    expect(badge.textContent).toBe("1204");
    expect(badge.querySelectorAll("svg")).toHaveLength(icons);
  });

  it.each([
    ["many tabs or a split pane", { compact: true }],
    ["a bar under 1000px", { width: 900 }],
  ])("keeps only the branch's icon with %s", async (_name, options) => {
    await using screen = await render(bar({ branch: "feat/tabs", ...options }), { router: false });
    expect(getComputedStyle(branchText(screen.container)).display).toBe("none");
  });

  it("spells the branch out in a wide bar", async () => {
    await using screen = await render(bar({ branch: "feat/tabs" }), { router: false });
    expect(getComputedStyle(branchText(screen.container)).display).not.toBe("none");
  });
});
