import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const harness = vi.hoisted(() => ({
  count: 4,
  scratch: true,
  openScratch: vi.fn(async () => ({ environmentId: "local", id: "scratch" })),
  openThread: vi.fn(async () => null),
  addProject: vi.fn(),
  settings: {
    sidebarProjectGroupingMode: "none",
    sidebarProjectGroupingOverrides: {},
    sidebarProjectSortOrder: "lastActivity",
  },
}));

const projects = () =>
  Array.from({ length: harness.count }, (_, index) => ({
    environmentId: "local",
    id: `p${index + 1}`,
    title: index === 1 ? "a-project-with-a-very-long-name-that-cannot-fit" : `Project ${index + 1}`,
    workspaceRoot: `/work/p${index + 1}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    archivedAt: null,
    pinnedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: `2026-01-${String(28 - index).padStart(2, "0")}T00:00:00.000Z`,
  }));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: () => null,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects() as never,
  useVisibleThreadShells: () => [],
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({ environments: [] }) as never,
  usePrimaryEnvironmentId: () => "local" as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector: (settings: typeof harness.settings) => unknown) =>
    selector(harness.settings)) as never,
}));
vi.mock(import("~/hooks/useScratchProject"), async (original) => ({
  ...(await original()),
  useScratchProject: () =>
    ({
      scratchEnvironmentId: () => (harness.scratch ? "local" : null),
      scratchWorkspaceRootFor: (environmentId: string | null) =>
        environmentId === "local" ? "/scratch" : null,
      openScratchProject: harness.openScratch,
    }) as never,
}));
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: () => harness.openThread as never,
}));
vi.mock(import("~/hooks/useProjectGroupUpdate"), async (original) => ({
  ...(await original()),
  useProjectPin: () =>
    ({ canPinProjectGroup: () => false, toggleProjectGroupPin: () => {} }) as never,
}));
vi.mock(import("~/keybindings"), async (original) => ({
  ...(await original()),
  shortcutLabelForCommand: () => null,
}));
vi.mock(import("~/connection/desktopLocal"), async (original) => ({
  ...(await original()),
  createWslEnvironmentPredicate: () => () => false,
}));
vi.mock(import("../AddProjectDialog"), () => ({ openAddProjectDialog: harness.addProject }));

import { render } from "../../../test/render";
import { DraftId } from "../../composerDraftStore";
import { TooltipProvider } from "../ui/tooltip";
import { DraftHeroProjects } from "./DraftHeroProjects";

const draftId = DraftId.make("launcher:one");

async function chips(input: { count?: number; scratch?: boolean; active?: string } = {}) {
  harness.count = input.count ?? 4;
  harness.scratch = input.scratch ?? true;
  harness.openThread.mockClear();
  harness.openScratch.mockClear();
  harness.addProject.mockClear();
  return render(
    <TooltipProvider>
      <div style={{ width: 672 }}>
        <DraftHeroProjects
          draftId={draftId}
          activeProjectRef={{ environmentId: "local", projectId: input.active ?? "p1" } as never}
        />
      </div>
    </TooltipProvider>,
  );
}

const labels = (container: Element) =>
  [...container.querySelectorAll("[data-layout-launcher-chip]")].map(
    (chip) => chip.textContent || chip.getAttribute("aria-label"),
  );

describe("DraftHeroProjects", () => {
  it("draws one chip per project, then No project and Add project", async () => {
    await using screen = await chips({ count: 1 });
    expect(labels(screen.container)).toEqual(["Project 1", "No project", "Add project"]);
  });

  it("moves this draft to the chosen project", async () => {
    await using _screen = await chips();
    await userEvent.click(page.getByRole("button", { name: "Project 3" }));
    expect(harness.openThread).toHaveBeenCalledWith(
      { environmentId: "local", projectId: "p3" },
      { navigate: false, detachedDraftId: draftId },
    );
  });

  it("leaves the draft's choices alone when its own project is chosen again", async () => {
    await using _screen = await chips();
    await userEvent.click(page.getByRole("button", { name: "Project 1" }));
    expect(harness.openThread).not.toHaveBeenCalled();
  });

  it("puts the projects that do not fit in a searchable picker, keeping the active one", async () => {
    await using screen = await chips({ count: 25, active: "p20" });
    expect(labels(screen.container)).toHaveLength(7);
    expect(labels(screen.container)).toContain("Project 20");
    await userEvent.click(page.getByText("21 more"));
    await userEvent.fill(page.getByRole("combobox", { name: "Search projects" }), "Project 17");
    await userEvent.click(page.getByRole("option", { name: "Project 17" }));
    expect(harness.openThread).toHaveBeenCalledWith(
      { environmentId: "local", projectId: "p17" },
      { navigate: false, detachedDraftId: draftId },
    );
  });

  it("truncates a long project name inside its chip", async () => {
    await using screen = await chips();
    const long = screen.container.querySelectorAll("[data-layout-launcher-chip]")[1]!;
    expect(long.getBoundingClientRect().width).toBeLessThanOrEqual(224);
  });

  it("starts without a project in the scratch folder", async () => {
    await using _screen = await chips();
    await userEvent.click(page.getByRole("button", { name: "No project" }));
    await vi.waitFor(() => expect(harness.openScratch).toHaveBeenCalledWith("local"));
  });

  it("says why No project cannot be used when no scratch folder is offered", async () => {
    await using _screen = await chips({ scratch: false });
    const chip = page.getByRole("button", { name: "No project" });
    await expect.element(chip).toHaveAttribute("aria-disabled", "true");
    await userEvent.hover(chip);
    await expect
      .element(page.getByText("No connected environment offers a scratch folder."))
      .toBeVisible();
  });

  it("adds a project from the plus chip", async () => {
    await using _screen = await chips();
    await userEvent.click(page.getByRole("button", { name: "Add project" }));
    expect(harness.addProject).toHaveBeenCalledOnce();
  });
});
