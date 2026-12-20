import { EnvironmentId, ProjectId, ThreadId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProject: (() => ({
    id: ProjectId.make("project-1"),
    workspaceRoot: "/repo",
  })) as never,
  useQuietThreadShell: (() => ({
    id: ThreadId.make("thread-1"),
    branch: "main",
    worktreePath: null,
  })) as never,
  useThreadShellsForProjectRefs: (() => []) as never,
}));

vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: null, refresh: () => {} })) as never,
}));

vi.mock(import("../hooks/useAddProjectTargets"), () => ({
  useAddProjectTargets: (() => []) as never,
}));

import "~/index.css";
import { render } from "../../test/render";
import { BranchToolbar } from "./BranchToolbar";

const environmentId = EnvironmentId.make("environment-local");
const availableEnvironments = [
  {
    environmentId,
    projectId: ProjectId.make("project-1"),
    label: "Studio laptop",
    isPrimary: true,
    machine: "laptop" as const,
  },
  {
    environmentId: EnvironmentId.make("environment-vm"),
    projectId: ProjectId.make("project-1"),
    label: "Build VM",
    isPrimary: false,
    machine: "server" as const,
  },
];

function toolbar(panelSection: "all" | "machine" | "workspace", badgeWorkspaceMode = false) {
  return (
    <BranchToolbar
      layout="panel"
      panelSection={panelSection}
      badgeWorkspaceMode={badgeWorkspaceMode}
      availableEnvironments={availableEnvironments}
      onEnvironmentChange={() => {}}
      environmentId={environmentId}
      threadId={ThreadId.make("thread-1")}
      projectId={ProjectId.make("project-1")}
      worktreePath={null}
      isServerThread={false}
      showGitControls
      onEnvModeChange={() => {}}
      envMode="local"
      startFromOrigin={false}
      onStartFromOriginChange={() => {}}
      envLocked={false}
    />
  );
}

describe("BranchToolbar panel run context", () => {
  it("shows the machine and the workspace on separate rows, each with its own menu", async () => {
    await using _screen = await render(toolbar("all"));
    const machine = page.getByRole("button", { name: "Run context: Studio laptop" });
    const workspace = page.getByRole("button", { name: /^Run context: (?!Studio laptop)/ });
    await expect.element(machine).toBeVisible();
    await expect.element(workspace).toBeVisible();

    await userEvent.click(machine.element());
    await expect.element(page.getByRole("menuitemradio", { name: "Build VM" })).toBeVisible();
    await expect.element(page.getByText("Where", { exact: true })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(workspace.element());
    await expect.element(page.getByText("Where", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Machine", { exact: true })).not.toBeInTheDocument();
  });

  it("renders only the section it is asked for", async () => {
    await using screen = await render(toolbar("workspace"));
    await expect
      .element(page.getByRole("button", { name: "Run context: Studio laptop" }))
      .not.toBeInTheDocument();
    await screen.rerender(toolbar("machine"));
    await expect
      .element(page.getByRole("button", { name: "Run context: Studio laptop" }))
      .toBeVisible();
    expect(
      page.getByRole("button", { name: /^Run context: (?!Studio laptop)/ }).all(),
    ).toHaveLength(0);
  });

  it("marks the machine row with the workspace when the workspace row is hidden", async () => {
    await using screen = await render(toolbar("machine"));
    expect(document.querySelectorAll("[data-thread-panel-run-context] svg.-bottom-1")).toHaveLength(
      0,
    );
    await screen.rerender(toolbar("machine", true));
    expect(document.querySelectorAll("[data-thread-panel-run-context] svg.-bottom-1")).toHaveLength(
      1,
    );
  });
});
