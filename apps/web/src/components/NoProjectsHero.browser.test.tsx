import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@houston-app/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import type { Houston1ImportStatuses } from "./settings/houston1Import.logic";
import { NoProjectsHero, providerStatusLine, tildePath } from "./NoProjectsHero";

const NO_HOUSTON_1: Houston1ImportStatuses = {
  tasks: { state: "unavailable" },
  issues: null,
  slack: null,
};

const state = vi.hoisted(() => ({ providers: [] as ServerProvider[] }));
const houston1 = vi.hoisted(() => ({
  value: {
    statuses: {
      tasks: { state: "unavailable" },
      issues: null,
      slack: null,
    } as Houston1ImportStatuses,
    steps: [] as string[],
    visible: false,
    description: "",
    busy: false,
    failure: null as string | null,
  },
  run: vi.fn(async () => {}),
}));
const addProject = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: (() => new Map()) as never,
  usePrimaryEnvironmentId: () => "local" as never,
  useEnvironments: (() => ({
    environments: [{ environmentId: "local", label: "Here", connection: { phase: "connected" } }],
  })) as never,
  useEnvironmentHttpBaseUrl: () => null,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => state.providers) as never,
}));
const folders = vi.hoisted(() => ({
  pending: false,
  error: null as string | null,
  candidates: [] as Array<{ path: string; title: string; lastActiveAt: string | null }>,
  result: { _tag: "Success" } as { _tag: string },
  create: vi.fn(),
  openThread: vi.fn(async () => null),
  scratch: null as string | null,
}));
vi.mock(import("../hooks/useScratchProject"), () => ({
  useScratchProject: (() => ({
    scratchEnvironmentId: () => folders.scratch,
    startScratchThread: async () => {},
  })) as never,
}));
vi.mock(import("../onboarding/useProjectScans"), () => ({
  useProjectScans: ((ids: ReadonlyArray<string>) =>
    ids.map((environmentId) => ({
      environmentId,
      data: folders.pending || folders.error ? null : { candidates: folders.candidates },
      error: folders.error,
      isPending: folders.pending,
      refresh: () => {},
    }))) as never,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentsWithScope: ((items: ReadonlyArray<{ environmentId: string }>) =>
    new Set(items.map((item) => item.environmentId))) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => async (input: unknown) => {
    folders.create(input);
    return folders.result;
  }) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  waitForProject: (async () => {}) as never,
}));
vi.mock(import("../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => folders.openThread) as never,
}));
vi.mock(import("./settings/useHouston1Import"), () => ({
  useHouston1Import: (() => ({ ...houston1.value, run: houston1.run })) as never,
}));
vi.mock(import("./AddProjectDialog"), () => ({
  openAddProjectDialog: (options?: unknown) => addProject.open(options),
}));

function resetHouston1(): void {
  houston1.value = {
    statuses: NO_HOUSTON_1,
    steps: [],
    visible: false,
    description: "",
    busy: false,
    failure: null,
  };
  houston1.run.mockClear();
}

function availableHouston1(workspaceCount: number): void {
  houston1.value = {
    statuses: {
      tasks: {
        state: "available",
        source: "/home/x/.houston/houston.db",
        taskCount: 3,
        workspaceCount,
      },
      issues: null,
      slack: null,
    },
    steps: ["tasks"],
    visible: true,
    description: `Houston can copy ${workspaceCount} ${workspaceCount === 1 ? "project" : "projects"} and 3 tasks from Houston 1.`,
    busy: false,
    failure: null,
  };
  houston1.run.mockClear();
}

function resetHeroState() {
  resetHouston1();
  addProject.open.mockClear();
  folders.pending = false;
  folders.error = null;
  folders.candidates = [];
  folders.result = { _tag: "Success" };
  folders.scratch = null;
  folders.create.mockClear();
  folders.openThread.mockClear();
}

function renderHero() {
  return render(<NoProjectsHero />, { router: "/" });
}

function provider(driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-30T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    ...overrides,
  };
}

const missing = (driver: string) =>
  provider(driver, {
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
  });

it("collapses the providers into one status line that opens provider settings", async () => {
  resetHeroState();
  state.providers = [
    provider("claudeAgent"),
    provider("codex"),
    missing("opencode"),
    missing("cursor"),
  ];
  await using _screen = await renderHero();

  const line = page.getByRole("button", { name: "Claude Code and Codex ready · 2 not installed" });
  await expect.element(line).toBeVisible();
  // No per-provider rows: the detail lives on the settings page the line opens.
  expect(page.getByText("1.0.0 · signed in").elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "How to install" }).elements()).toHaveLength(0);
});

it("says when a provider needs attention instead of reporting everything ready", async () => {
  resetHeroState();
  state.providers = [
    provider("claudeAgent"),
    provider("codex", { auth: { status: "unauthenticated" } }),
  ];
  await using _screen = await renderHero();

  await expect.element(page.getByText("Claude Code ready · 1 needs attention")).toBeVisible();
});

it("describes the status line for every mix of provider states", () => {
  resetHeroState();
  expect(providerStatusLine([])).toBe("No providers found");
  expect(providerStatusLine([provider("claudeAgent"), provider("codex"), provider("grok")])).toBe(
    "3 providers ready",
  );
  expect(providerStatusLine([missing("opencode")])).toBe("1 not installed");
});

const found = (name: string, lastActiveAt: string | null = null) => ({
  path: `/home/someone/dev/${name}`,
  title: name,
  lastActiveAt,
});
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-first-run-folder]")];

it("lists the newest folders found on this machine, their home shortened", async () => {
  resetHeroState();
  folders.candidates = [
    found("old", "2026-01-01T00:00:00.000Z"),
    found("new", "2026-10-01T00:00:00.000Z"),
    found("a"),
    found("b"),
    found("c"),
  ];
  await using _screen = await renderHero();

  await expect.element(page.getByText("Pick a folder to work in")).toBeVisible();
  expect(rows()).toHaveLength(4);
  expect(rows()[0]!.textContent).toContain("new~/dev/new");
  expect(rows()[1]!.textContent).toContain("old");
});

it("adds a picked folder and opens a new thread in it", async () => {
  resetHeroState();
  folders.candidates = [found("atlas")];
  await using _screen = await renderHero();

  await userEvent.click(rows()[0]!);
  await vi.waitFor(() => expect(folders.openThread).toHaveBeenCalledOnce());
  expect(folders.create).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: "local",
      input: expect.objectContaining({ title: "atlas", workspaceRoot: "/home/someone/dev/atlas" }),
    }),
  );
});

it("says which folder could not be added", async () => {
  resetHeroState();
  folders.candidates = [found("atlas")];
  folders.result = AsyncResult.fail(new Error("Permission denied.")) as never;
  await using _screen = await renderHero();

  await userEvent.click(rows()[0]!);
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not add /home/someone/dev/atlas. Permission denied.");
  expect(folders.openThread).not.toHaveBeenCalled();
});

it("holds the list's place while scanning, and drops it on nothing found or an error", async () => {
  resetHeroState();
  folders.pending = true;
  let placeholderHeight = 0;
  {
    await using _screen = await renderHero();
    const placeholder = page.getByLabelText("Looking for folders");
    await expect.element(placeholder).toBeVisible();
    expect(document.querySelectorAll("[data-first-run-skeleton]")).toHaveLength(4);
    placeholderHeight = placeholder.element().getBoundingClientRect().height;
  }
  {
    folders.pending = false;
    folders.candidates = [1, 2, 3, 4].map((n) => ({
      path: `/work/p${n}`,
      title: `p${n}`,
      lastActiveAt: null,
    }));
    await using _screen = await renderHero();
    const list = page.getByRole("group", { name: "Folders on this machine" });
    await expect.element(list).toBeVisible();
    // Nothing moves when the folders arrive.
    expect(list.element().getBoundingClientRect().height).toBe(placeholderHeight);
    folders.candidates = [];
  }
  for (const error of [null, "The scan failed."]) {
    folders.pending = false;
    folders.error = error;
    await using _screen = await renderHero();
    await expect.element(page.getByRole("button", { name: "Choose a folder" })).toBeVisible();
    expect(page.getByLabelText("Looking for folders").query()).toBeNull();
    expect(rows()).toHaveLength(0);
  }
});

it("offers No project only when a scratch folder exists", async () => {
  resetHeroState();
  folders.scratch = "local";
  await using _screen = await renderHero();
  await expect.element(page.getByRole("button", { name: "No project" })).toBeVisible();
});

it("shortens only the home directory", () => {
  expect(tildePath("/Users/x/work/a")).toBe("~/work/a");
  expect(tildePath("C:\\Users\\x\\work")).toBe("~\\work");
  expect(tildePath("/srv/home/a")).toBe("/srv/home/a");
});

it("fits the first screen in a 390px window without sideways scrolling", async () => {
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
  };
  resetHeroState();
  state.providers = [provider("claudeAgent")];
  folders.candidates = [found("a-folder-with-a-very-long-name-that-cannot-fit-a-phone")];
  await using _screen = await renderHero();

  const main = document.querySelector<HTMLElement>("main")!;
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth + 1);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1);
  for (const row of rows()) {
    const box = row.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(window.innerWidth + 1);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  }
});

it("keeps Add folder the dominant action above the status line", async () => {
  resetHeroState();
  state.providers = [provider("claudeAgent"), missing("opencode")];
  await using _screen = await renderHero();

  const add = page.getByRole("button", { name: "Choose a folder" }).element();
  const line = page.getByRole("button", { name: /Claude Code ready/ }).element();
  expect(add.getBoundingClientRect().bottom).toBeLessThan(line.getBoundingClientRect().top);
  expect(getComputedStyle(add).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
});

it("puts the network note and setup behind an info button instead of on the page", async () => {
  resetHeroState();
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  expect(page.getByText(/Houston sends nothing/).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "Set up Houston" }).elements()).toHaveLength(0);

  await userEvent.click(page.getByRole("button", { name: "Where your prompts go" }));
  const note = page.getByText(/Houston sends nothing/);
  await expect.element(note).toBeVisible();
  const style = getComputedStyle(note.element());
  expect(style.fontSize).toBe("12px");
  expect(style.fontFamily).not.toContain("JetBrains");
  await expect.element(page.getByRole("button", { name: "Set up Houston" })).toBeVisible();
});

it("leaves one focal action: logo, title, one line, two buttons and the status line", async () => {
  resetHeroState();
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  const main = document.querySelector<HTMLElement>("main")!;
  // Add folder, Clone a repository, the status line and the info button; no scratch target here.
  expect(main.querySelectorAll("button")).toHaveLength(4);
});

it("offers to import Houston 1 projects from the first screen", async () => {
  resetHeroState();
  availableHouston1(2);
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  const button = page.getByRole("button", { name: "Import 2 projects and 3 tasks from Houston 1" });
  await expect.element(button).toBeVisible();
  // The button says what is copied; no sentence repeats it.
  expect(page.getByText(/Houston can copy/).elements()).toHaveLength(0);

  const importButton = button.element();
  const addFolder = page.getByRole("button", { name: "Choose a folder" }).element();
  expect(getComputedStyle(addFolder).backgroundColor).not.toBe(
    getComputedStyle(importButton).backgroundColor,
  );
  // Its own row, under the folder actions.
  expect(importButton.getBoundingClientRect().top).toBeGreaterThan(
    addFolder.getBoundingClientRect().bottom,
  );

  await userEvent.click(button);
  expect(houston1.run).toHaveBeenCalledOnce();
});

it("says project in the singular for one Houston 1 project", async () => {
  resetHeroState();
  availableHouston1(1);
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  await expect
    .element(page.getByRole("button", { name: "Import 1 project and 3 tasks from Houston 1" }))
    .toBeVisible();
});

it("hides the import while it runs and says so", async () => {
  resetHeroState();
  availableHouston1(2);
  houston1.value = { ...houston1.value, busy: true };
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  const button = page.getByRole("button", { name: "Importing…" });
  await expect.element(button).toBeVisible();
  expect(button.element().hasAttribute("disabled")).toBe(true);
});

it("does not offer the import when Houston 1 has no projects", async () => {
  resetHeroState();
  availableHouston1(0);
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  expect(page.getByRole("button", { name: /from Houston 1/ }).elements()).toHaveLength(0);
});

it("shows the server's message when the Houston 1 import fails", async () => {
  resetHeroState();
  availableHouston1(2);
  houston1.value = { ...houston1.value, failure: "Houston 1's database is locked." };
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Houston 1's database is locked.");
});

it("opens the folder and clone flows directly", async () => {
  resetHeroState();
  state.providers = [provider("claudeAgent")];
  await using _screen = await renderHero();

  await userEvent.click(page.getByRole("button", { name: "Choose a folder" }));
  expect(addProject.open).toHaveBeenLastCalledWith({ action: "open-folder" });

  await userEvent.click(page.getByRole("button", { name: "Clone a repository" }));
  expect(addProject.open).toHaveBeenLastCalledWith({ action: "clone" });
});

it("leaves the header breadcrumb slot empty", async () => {
  resetHeroState();
  state.providers = [provider("claudeAgent")];
  await using screen = await renderHero();

  const header = screen.container.querySelector("header")!;
  expect(header.textContent).toBe("");
});
