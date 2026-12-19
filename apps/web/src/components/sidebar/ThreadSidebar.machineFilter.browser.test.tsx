import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { render } from "../../../test/render";
import {
  createLayoutState,
  normalizeLayout,
  openLayoutTab,
  type LayoutState,
} from "../../layout/layoutModel";
import { useLayoutStore } from "../../layout/layoutStore";
import { createLayoutWorkspaceNamed, listLayoutWorkspaces } from "../../layout/layoutWorkspaces";
import { setThreadMemberships } from "../../layout/threadMembership";
import { useUiStateStore } from "../../uiStateStore";
import { SidebarProvider } from "../ui/sidebar";
import { TooltipProvider } from "../ui/tooltip";
import { ThreadSidebar } from "./ThreadSidebar";

interface FixtureProject {
  id: string;
  environmentId: string;
  title: string;
  workspaceRoot: string;
  archivedAt: null;
}

const fixtures = vi.hoisted(() => ({
  projects: [] as FixtureProject[],
  threads: [] as unknown[],
  connected: ["env-1", "env-2"] as string[],
  labels: { "env-1": "laptop", "env-2": "vps" } as Record<string, string>,
}));

const LOCAL: FixtureProject = {
  id: "project-1",
  environmentId: "env-1",
  title: "Houston",
  workspaceRoot: "/work/houston",
  archivedAt: null,
};
const REMOTE: FixtureProject = {
  id: "project-2",
  environmentId: "env-2",
  title: "Remote api",
  workspaceRoot: "/srv/api",
  archivedAt: null,
};

const providerEntries = vi.hoisted(() => new Map());

vi.mock(import("./sidebarProviderEntries"), async (original) => ({
  ...(await original()),
  sidebarProviderEntriesAtom: { providerEntriesProbe: true } as never,
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: { readonly providerEntriesProbe?: true }) =>
    atom?.providerEntriesProbe === true ? providerEntries : []) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "env-1") as never,
  useEnvironmentMachines: (() => new Map()) as never,
  useConnectedEnvironmentIds: (() => fixtures.connected) as never,
  useEnvironments: (() => ({
    environments: fixtures.connected.map((environmentId) => ({
      environmentId,
      label: fixtures.labels[environmentId],
    })),
  })) as never,
}));

vi.mock(import("../../state/olderSettledShelf"), async (original) => ({
  ...(await original()),
  useOlderSettledShelf: (() => ({
    environments: new Map(),
    visibleCount: 0,
    pages: new Map(),
    grow: () => {},
    isListed: () => true,
    unloadedCount: () => 0,
    loading: false,
    failed: false,
    retry: () => {},
  })) as never,
  useOlderSettledShelfGrowth: () => {},
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
  useProjects: () => fixtures.projects as never,
  useQuietThreadShells: () => fixtures.threads as never,
}));

vi.mock(import("./SidebarChrome"), async (original) => ({
  ...(await original()),
  SidebarChromeHeader: (() => <></>) as never,
}));

vi.mock(import("./SidebarUpdatesButton"), async (original) => ({
  ...(await original()),
  SidebarUpdatesButton: (() => null) as never,
}));
vi.mock(import("./SidebarUpdatePill"), async (original) => ({
  ...(await original()),
  SidebarUpdateArchitectureWarning: () => <></>,
}));

vi.mock(import("../../hooks/useSidebarProjectGroups"), () => ({
  useSidebarProjectGroups: () =>
    fixtures.projects.map((project) => {
      const ref = { environmentId: project.environmentId, projectId: project.id };
      return {
        ...project,
        projectKey: `${project.environmentId}:${project.id}`,
        displayName: project.title,
        memberProjects: [{ ...project, environmentLabel: fixtures.labels[project.environmentId] }],
        memberProjectRefs: [ref],
        pinned: false,
        archived: false,
      };
    }) as never,
}));

function thread(id: string, environmentId: string, projectId: string): EnvironmentThreadShell {
  return {
    id,
    environmentId,
    projectId,
    title: id,
    branch: "main",
    pullRequests: [],
    branchPullRequest: null,
    providerInstanceId: "claude",
    snoozedUntil: null,
    settledOverride: null,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    autoSettleDisabledAt: null,
    lastVisitedAt: null,
    unsettledAt: null,
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: id,
      sideChat: false,
    },
  } as unknown as EnvironmentThreadShell;
}

const LOCAL_THREADS = ["local-a", "local-b"];
const REMOTE_THREADS = ["remote-a", "remote-b"];

/**
 * "Mixed" holds one thread from each machine, "Laptop only" and "VPS only" hold threads from
 * one machine each. The last chat opened is focused, so a local thread is the open one.
 */
function seed(options: { connected?: string[]; projects?: FixtureProject[] } = {}): Disposable {
  localStorage.clear();
  useUiStateStore.setState({ sidebarMachineScopeId: null, sidebarProjectScopeKeys: [] });
  fixtures.connected = options.connected ?? ["env-1", "env-2"];
  fixtures.projects = options.projects ?? [LOCAL, REMOTE];
  fixtures.threads = [
    thread("local-a", "env-1", "project-1"),
    thread("local-b", "env-1", "project-1"),
    thread("remote-a", "env-2", "project-2"),
    thread("remote-b", "env-2", "project-2"),
  ];
  const spec = [
    { name: "VPS only", chats: [["env-2", "remote-b"]] },
    {
      name: "Mixed",
      chats: [
        ["env-1", "local-a"],
        ["env-2", "remote-a"],
      ],
    },
    { name: "Laptop only", chats: [["env-1", "local-b"]] },
  ] as const;
  let layout: LayoutState = createLayoutState();
  for (const entry of spec) {
    layout = createLayoutWorkspaceNamed(layout, entry.name).state;
    for (const [environmentId, id] of entry.chats) {
      layout = openLayoutTab(layout, {
        kind: "chat",
        target: {
          kind: "server",
          threadRef: scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(id)),
        },
      });
    }
  }
  layout = normalizeLayout(layout);
  useLayoutStore.setState({ layout });
  const workspaceId = (name: string) =>
    listLayoutWorkspaces(layout).find((workspace) => workspace.name === name)!.id;
  setThreadMemberships(
    spec.flatMap((entry) =>
      entry.chats.map(([environmentId, threadId]) => ({
        environmentId,
        threadId,
        railPosition: null,
        workspaceId: workspaceId(entry.name),
        parentThreadId: null,
      })),
    ),
    true,
  );
  return {
    [Symbol.dispose]: () => {
      setThreadMemberships([], false);
      localStorage.clear();
      useUiStateStore.setState({ sidebarMachineScopeId: null, sidebarProjectScopeKeys: [] });
      useLayoutStore.getState().reset();
    },
  };
}

function RailHarness() {
  return (
    <TooltipProvider delay={0}>
      <SidebarProvider>
        <ThreadSidebar />
      </SidebarProvider>
    </TooltipProvider>
  );
}

const rows = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-thread-key]")]
    .map((row) => row.dataset.threadKey!.split(":")[1]!)
    .toSorted();
const workspaceNames = (container: HTMLElement) =>
  [
    ...container.querySelectorAll<HTMLElement>("[data-workspace-heading] [data-workspace-name]"),
  ].map((element) => element.textContent);

const rowsIn = (container: HTMLElement, workspaceName: string) => {
  const heading = [...container.querySelectorAll<HTMLElement>("[data-workspace-name]")].find(
    (element) => element.textContent === workspaceName,
  );
  const root = heading?.closest<HTMLElement>("[data-workspace-key]");
  return [...(root?.querySelectorAll<HTMLElement>("[data-thread-key]") ?? [])].map(
    (row) => row.dataset.threadKey!.split(":")[1],
  );
};

async function openFilterMenu(name: string | RegExp = "Filter by machine or project") {
  await userEvent.click(page.getByRole("button", { name }).element());
}

describe("ThreadSidebar machine filter", () => {
  it("shows every machine's threads until a machine is chosen", async () => {
    using _seed = seed();
    await using screen = await render(<RailHarness />);

    expect(rows(screen.container)).toEqual([...LOCAL_THREADS, ...REMOTE_THREADS].toSorted());
    expect(
      page
        .getByRole("button", { name: "Filter by machine or project" })
        .element()
        .getAttribute("data-project-filter"),
    ).toBe("off");
  });

  it("hides the other machine's threads, rollups and workspaces and marks the filter", async () => {
    using _seed = seed();
    await using screen = await render(<RailHarness />);

    await openFilterMenu();
    await userEvent.click(page.getByRole("menuitem", { name: "vps" }).element());

    await vi.waitFor(() => expect(rows(screen.container)).toEqual(REMOTE_THREADS));
    expect(workspaceNames(screen.container)).toEqual(["VPS only", "Mixed", "Laptop only"]);
    expect(rowsIn(screen.container, "VPS only")).toEqual(["remote-b"]);
    expect(rowsIn(screen.container, "Mixed")).toEqual(["remote-a"]);
    expect(rowsIn(screen.container, "Laptop only")).toEqual([]);
    const trigger = page.getByRole("button", { name: "Filter: vps" }).element();
    expect(trigger.getAttribute("data-project-filter")).toBe("active");
    expect(useUiStateStore.getState().sidebarMachineScopeId).toBe("env-2");
  });

  it("narrows the project list to the chosen machine and clears projects that no longer apply", async () => {
    using _seed = seed();
    useUiStateStore.setState({ sidebarProjectScopeKeys: ["env-1:project-1"] });
    await using screen = await render(<RailHarness />);
    expect(rows(screen.container)).toEqual(LOCAL_THREADS);

    await openFilterMenu("Filter by project: Houston");
    await userEvent.click(page.getByRole("menuitem", { name: "vps" }).element());

    await vi.waitFor(() => expect(rows(screen.container)).toEqual(REMOTE_THREADS));
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([]);
    expect(document.querySelector("[data-project-filter-item='env-1:project-1']")).toBeNull();
    expect(document.querySelector("[data-project-filter-item='env-2:project-2']")).not.toBeNull();
  });

  it("returns every thread from All machines", async () => {
    using _seed = seed();
    useUiStateStore.setState({ sidebarMachineScopeId: "env-1" });
    await using screen = await render(<RailHarness />);
    expect(rows(screen.container)).toEqual(LOCAL_THREADS);

    await openFilterMenu("Filter: This computer");
    await userEvent.click(page.getByRole("menuitem", { name: "All machines" }).element());

    await vi.waitFor(() =>
      expect(rows(screen.container)).toEqual([...LOCAL_THREADS, ...REMOTE_THREADS].toSorted()),
    );
    expect(useUiStateStore.getState().sidebarMachineScopeId).toBeNull();
  });

  it("falls back to all machines when the stored machine is gone", async () => {
    using _seed = seed();
    useUiStateStore.setState({ sidebarMachineScopeId: "env-gone" });
    await using screen = await render(<RailHarness />);

    expect(rows(screen.container)).toEqual([...LOCAL_THREADS, ...REMOTE_THREADS].toSorted());
    expect(page.getByRole("button", { name: "Filter by machine or project" })).toBeTruthy();
  });

  it("widens the filter when the open thread is on another machine", async () => {
    using _seed = seed();
    useUiStateStore.setState({ sidebarMachineScopeId: "env-2" });
    await using screen = await render(<RailHarness />);

    await vi.waitFor(() => expect(useUiStateStore.getState().sidebarMachineScopeId).toBeNull());
    expect(rows(screen.container)).toEqual([...LOCAL_THREADS, ...REMOTE_THREADS].toSorted());
  });

  it("changes nothing with one machine connected, even with a stale stored machine", async () => {
    using _seed = seed({
      connected: ["env-1"],
      projects: [LOCAL, { ...LOCAL, id: "project-3", title: "Notes" }],
    });
    useUiStateStore.setState({ sidebarMachineScopeId: "env-2" });
    await using screen = await render(<RailHarness />);

    await openFilterMenu("Filter by project");
    expect(document.querySelector("[data-machine-filter-item]")).toBeNull();
    expect(page.getByRole("menuitem", { name: /All projects/ }).element()).toBeVisible();
    expect(rows(screen.container)).toEqual(["local-a", "local-b"]);
  });
});
