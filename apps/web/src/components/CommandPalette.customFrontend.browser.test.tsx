import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@houston-app/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { createLayoutState } from "../layout/layoutModel";
import { useLayoutStore } from "../layout/layoutStore";
import { primaryServerKeybindingsAtom } from "../state/server";
import { CommandPalette } from "./CommandPaletteShell";
// The shell loads its body on demand; loading it here keeps a cold transform out of the polls.
import "./CommandPalette";

const state = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<unknown>,
  discovery: null as unknown,
  providers: new Map() as ReadonlyMap<string, ReadonlyArray<unknown>>,
  activeDraftThread: null as unknown,
  queueSnapshot: null as unknown,
  customFrontendActive: false,
}));
vi.mock("~/lib/customFrontend", () => ({
  isRunningCustomFrontend: () => state.customFrontendActive,
}));

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: unknown) =>
    atom === primaryServerKeybindingsAtom ? DEFAULT_RESOLVED_KEYBINDINGS : [],
}));
vi.mock("../hooks/useTheme", () => ({
  useRenderedAppearance: () => "light",
  useTheme: () => ({ theme: "t3-chat", resolvedTheme: "light", appearanceMode: "light" }),
}));
vi.mock("../hooks/useCustomThemes", () => ({ useCustomThemes: () => [] }));
vi.mock("../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../hooks/useSettings")>()),
  useClientSettings: () => DEFAULT_CLIENT_SETTINGS,
}));
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => "local",
    scratchWorkspaceRootFor: () => "/home/user/.houston/v2/scratch",
    startScratchThread: async () => undefined,
  }),
}));
const openAddProjectDialog = vi.hoisted(() => vi.fn());
vi.mock("./AddProjectDialog", async (original) => ({
  ...(await original<typeof import("./AddProjectDialog")>()),
  openAddProjectDialog,
}));
vi.mock("../hooks/useNewProject", () => ({ useNewProject: () => async () => undefined }));
vi.mock("../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: state.activeDraftThread,
    activeThread: null,
    defaultProjectRef: null,
    handleNewThread: async () => undefined,
  }),
  useNewThreadHandler: () => async () => undefined,
}));
vi.mock("../hooks/useOpenPanelPullRequestUrl", () => ({ useOpenPanelPullRequestUrl: () => null }));
vi.mock("../connection/useDesktopLocalBootstraps", () => ({ useDesktopLocalBootstraps: () => [] }));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success", value: undefined }),
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => async () => ({ _tag: "Success", value: undefined }),
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "local",
        label: "Local",
        connection: { phase: "connected" },
        entry: { target: { _tag: "PrimaryConnectionTarget" } },
        serverConfig: {
          environment: {
            platform: { os: "linux" },
            capabilities: { projectCloneTracking: true, triage: true, mcpApprovalCodes: true },
          },
          settings: {
            addProjectBaseDirectory: "/workspace/",
            providerInstances: {},
            projectSettingsOverrides: {},
          },
          newProjectsRoot: "/workspace/projects/",
        },
      },
    ],
  }),
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentProviders: () => state.providers,
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => state.projects,
  useThreadShells: () => [],
  useVisibleThreadShells: () => [],
  useServerConfigs: () => new Map(),
  waitForProject: async () => undefined,
}));
vi.mock("../state/queries", async (original) => ({
  ...(await original<typeof import("../state/queries")>()),
  useThreadSearch: (_environmentIds: unknown, query: string) => ({
    matches: [],
    query,
    isPending: false,
  }),
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/tasks", async (original) => {
  const [actual, { EMPTY_TASKS_SNAPSHOT }] = await Promise.all([
    original<typeof import("../state/tasks")>(),
    import("@houston-app/client-runtime/state/tasks"),
  ]);
  return { ...actual, useAllTasksSnapshot: () => EMPTY_TASKS_SNAPSHOT };
});
vi.mock("../state/filesystem", async (original) => ({
  ...(await original<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../state/query", async (original) => ({
  ...(await original<typeof import("../state/query")>()),
  useEnvironmentQuery: () => ({ data: state.discovery, isLoading: false }),
}));
vi.mock("../state/mergeQueue", () => ({
  mergeQueueEnvironment: {},
  useMergeQueueEntry: () => ({ entry: null, snapshot: null, error: null, isPending: false }),
  useMergeQueueSnapshot: () => ({
    snapshot: state.queueSnapshot,
    error: null,
    isPending: false,
    refresh: () => undefined,
  }),
}));
vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
}));

type Bridge = Record<string, unknown>;

function installBridge(bridge: Bridge | undefined) {
  const target: { hostBridge?: unknown } = window;
  const original = target.hostBridge;
  target.hostBridge = bridge;
  return {
    [Symbol.dispose]() {
      if (original === undefined) delete target.hostBridge;
      else target.hostBridge = original;
    },
  };
}

async function search(query: string): Promise<void> {
  await act(() => openCommandPalette({ query }));
  await expect
    .element(page.getByPlaceholder("Search commands, projects, and threads..."))
    .toHaveValue(query);
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="command-item"]'));
const rowNamed = (text: string) => rows().find((row) => row.textContent?.includes(text));

describe("command palette custom frontend", () => {
  const resetState = () => {
    useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
    useLayoutStore.setState({ layout: createLayoutState() });
    state.projects = [];
    state.customFrontendActive = false;
  };

  it("offers nothing on a host without the picker", async () => {
    resetState();
    using _bridge = installBridge({ isCustomFrontend: () => false });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    // The control row proves the list rendered before its absence means anything.
    await search("usage");
    await expect.poll(() => rowNamed("Open usage")).toBeDefined();
    await search("custom frontend");
    await expect.poll(() => rowNamed("Open usage")).toBeUndefined();
    expect(rowNamed("Custom frontend")).toBeUndefined();
    await search("restore bundled");
    await expect.poll(() => rowNamed("Open usage")).toBeUndefined();
    expect(rowNamed("Restore bundled frontend")).toBeUndefined();
  });

  it("lists Configure… and a disabled Restore in root search on the bundled frontend", async () => {
    resetState();
    const chooseCustomFrontend = vi.fn(() => Promise.resolve());
    const restoreBundledFrontend = vi.fn(() => Promise.resolve());
    using _bridge = installBridge({
      isCustomFrontend: () => false,
      chooseCustomFrontend,
      restoreBundledFrontend,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    await search("custom frontend");
    await expect.poll(() => rowNamed("Custom frontend")).toBeDefined();
    await search("restore bundled");
    // Listed but inert: a disabled row is not a selectable command item.
    const restoreText = page.getByText("Custom frontend: Restore bundled frontend");
    await expect.element(restoreText).toBeInTheDocument();
    expect(restoreText.element().closest('[data-slot="command-item"]')).toBeNull();
    await userEvent.click(restoreText);

    await search("configure");
    await expect.poll(() => rowNamed("Configure")).toBeDefined();
    await userEvent.click(rowNamed("Configure")!);
    await expect.poll(() => chooseCustomFrontend.mock.calls.length).toBe(1);
    expect(restoreBundledFrontend).not.toHaveBeenCalled();
  });

  it("enables Restore while a custom frontend runs and restores on selection", async () => {
    resetState();
    state.customFrontendActive = true;
    const restoreBundledFrontend = vi.fn(() => Promise.resolve());
    using _bridge = installBridge({
      isCustomFrontend: () => true,
      chooseCustomFrontend: () => Promise.resolve(),
      restoreBundledFrontend,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    await search("restore bundled");
    await expect.poll(() => rowNamed("Restore bundled frontend")).toBeDefined();
    await userEvent.click(rowNamed("Restore bundled frontend")!);
    await expect.poll(() => restoreBundledFrontend.mock.calls.length).toBe(1);
  });
});
