import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
} from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { ScheduledTasksSection } from "./ScheduledTasksSettings";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const task: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: ThreadId.make("older-thread"),
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

// Stands in for the thread family read the editor makes when the shell lacks the bound thread.
const threadFamilyRead = {
  snapshotSequence: 1,
  threads: [{ id: task.threadId, title: "Fix login bug" }],
};

const state = vi.hoisted(() => ({
  connected: true,
  tasksLoaded: true,
  secondary: false,
  noEnvironments: false,
  steerDelivery: false,
  lastRunNote: undefined as string | undefined,
  hiddenByScope: false,
  upserts: 0,
}));
const secondaryId = EnvironmentId.make("secondary");
const permissions = new Map<string, Atom.Writable<boolean>>();

function setup() {
  state.connected = true;
  state.tasksLoaded = true;
  state.secondary = false;
  state.noEnvironments = false;
  state.steerDelivery = false;
  state.lastRunNote = undefined;
  state.hiddenByScope = false;
  state.upserts = 0;
  permissions.clear();
  permissions.set(environmentId, Atom.make(true));
  permissions.set(secondaryId, Atom.make(true));
  permissions.set("", Atom.make(false));
}

function secondaryEnvironment() {
  return { ...environment(), environmentId: secondaryId, label: "Secondary" };
}

function environment() {
  return {
    environmentId,
    label: "Laptop",
    connection: { phase: state.connected ? "connected" : "disconnected" },
    serverConfig: state.connected
      ? {
          environment: {
            platform: "linux",
            capabilities: {
              oneTimeSchedules: true,
              ...(state.steerDelivery
                ? { scheduledTaskThreadModes: true, scheduledTaskDelivery: true }
                : {}),
            },
          },
        }
      : null,
  };
}

vi.mock(import("./SettingsScopeContext"), async (original) => {
  const scope = () => {
    const entry = environment();
    const environments = state.noEnvironments
      ? []
      : state.secondary
        ? [entry, secondaryEnvironment()]
        : [entry];
    return {
      scope: {
        kind: state.hiddenByScope ? "project" : "all",
        label: "All",
        members: [],
        environmentIds: [environmentId],
      },
      environments,
      connectedEnvironments: state.connected
        ? environments.filter((candidate) => candidate.connection.phase === "connected")
        : [],
      environment: entry,
      target: null,
      targets: [],
    };
  };
  return {
    ...(await original()),
    useSettingsScope: scope as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();

  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        permissionAtom: (id: string | null) => permissions.get(id ?? "")!,
      },
    },
  };
});
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () => {
    state.upserts += 1;
    return { _tag: "Success" };
  }) as never,
}));
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: (() => threadFamilyRead) as never },
  };
});
// Mirrors the real query: a null request (disconnected environment) has no data.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data:
      request === null || request === threadFamilyRead
        ? request
        : {
            tasks:
              state.tasksLoaded || state.hiddenByScope
                ? [
                    state.lastRunNote === undefined
                      ? task
                      : { ...task, lastRunNote: state.lastRunNote },
                  ]
                : [],
          },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId) =>
    id === secondaryId ? secondaryEnvironment() : environment()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: projectId, environmentId, title: "Project" }]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
}));

describe("ScheduledTasksSection", () => {
  it("creates on a permitted secondary and reacts to permission changes", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSection />
      </RegistryContext.Provider>,
    );
    const create = screen.getByRole("button", { name: "New task" });
    await expect.element(create).toBeEnabled();
    await act(() => registry.set(permissions.get(secondaryId)!, false));
    await expect.element(create).toBeDisabled();
    await act(() => registry.set(permissions.get(secondaryId)!, true));
    await expect.element(create).toBeEnabled();
    await create.click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Secondary");
  });

  it("keeps the permitted representative as the creation target", async () => {
    setup();
    state.secondary = true;
    await using screen = await render(<ScheduledTasksSection />);
    await screen.getByRole("button", { name: "New task" }).click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Laptop");
  });

  it("disables creation without a connected target", async () => {
    setup();
    state.connected = false;
    await using screen = await render(<ScheduledTasksSection />);
    await expect.element(screen.getByRole("button", { name: "New task" })).toBeDisabled();
  });

  it("keeps a linked task's unsaved edits across a disconnect and reconnect", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSection taskId={task.id} />);
    await expect.element(page.getByRole("dialog").getByText("Fix login bug")).toBeVisible();
    const name = page.getByRole("dialog").getByRole("textbox", { name: "Name" });
    await expect.element(name).toHaveValue("Review issues");
    await userEvent.fill(name, "Review stale issues");

    state.connected = false;
    await screen.rerender(<ScheduledTasksSection taskId={task.id} />);

    await expect.element(name).toHaveValue("Review stale issues");

    state.connected = true;
    await screen.rerender(<ScheduledTasksSection taskId={task.id} />);
    await expect.element(name).toHaveValue("Review stale issues");
  });

  it("keeps an editor the user opened when the linked task loads later", async () => {
    setup();
    state.tasksLoaded = false;
    await using screen = await render(<ScheduledTasksSection taskId={task.id} />);
    await userEvent.click(page.getByRole("button", { name: "New task" }));
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Name" });
    await userEvent.fill(name, "My draft");

    state.tasksLoaded = true;
    await screen.rerender(<ScheduledTasksSection taskId={task.id} />);

    await expect.element(dialog.getByRole("heading", { name: "New task" })).toBeInTheDocument();
    await expect.element(name).toHaveValue("My draft");
  });

  it("offers steer delivery only for a task that continues one conversation", async () => {
    setup();
    state.steerDelivery = true;
    await using _screen = await render(<ScheduledTasksSection taskId={task.id} />);
    const dialog = page.getByRole("dialog");
    const delivery = dialog.getByLabelText("When the thread is busy");
    await expect.element(delivery).toHaveTextContent("Wait for the turn to finish");
    await userEvent.click(delivery);
    await userEvent.click(page.getByRole("option", { name: "Steer into the running turn" }));
    await expect.element(delivery).toHaveTextContent("Steer into the running turn");

    await userEvent.click(dialog.getByLabelText("Destination"));
    await userEvent.click(page.getByRole("option", { name: "One thread, fresh session each run" }));
    await expect.element(dialog.getByLabelText("When the thread is busy")).not.toBeInTheDocument();
  });

  it("hides delivery on a server that predates it", async () => {
    setup();
    await using _screen = await render(<ScheduledTasksSection taskId={task.id} />);
    await expect.element(page.getByRole("dialog").getByLabelText("Name")).toBeVisible();
    await expect
      .element(page.getByRole("dialog").getByLabelText("When the thread is busy"))
      .not.toBeInTheDocument();
  });

  it("shows what the last run did beside its status", async () => {
    setup();
    state.lastRunNote =
      "Queued behind the running turn: provider opencode_main cannot steer an active turn.";
    await using screen = await render(<ScheduledTasksSection />);
    await expect
      .element(screen.getByText(/provider opencode_main cannot steer an active turn/))
      .toBeVisible();
  });

  it("shows the page empty state when no environment is available", async () => {
    setup();
    state.noEnvironments = true;
    await using screen = await render(<ScheduledTasksSection />);
    await expect.element(screen.getByText("No environments available")).toBeVisible();
    await expect
      .element(screen.getByText("Connect an environment to manage scheduled tasks."))
      .toBeVisible();
  });

  it("explains a scheduled task when the environment has none", async () => {
    setup();
    state.tasksLoaded = false;
    await using screen = await render(<ScheduledTasksSection />);
    await expect.element(screen.getByText("No scheduled tasks yet")).toBeVisible();
    await expect.element(screen.getByText(/A task runs a prompt on a schedule/)).toBeVisible();
    await expect.element(screen.getByText("Start from an example")).toBeVisible();
  });

  it("keeps the filter message, without starters, when the selection hides every task", async () => {
    setup();
    state.hiddenByScope = true;
    await using screen = await render(<ScheduledTasksSection />);
    await expect
      .element(screen.getByText("No tasks match this environment and project selection."))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Start from an example");
  });

  it("opens the editor prefilled from a starter without creating the task", async () => {
    setup();
    state.tasksLoaded = false;
    await using screen = await render(<ScheduledTasksSection />);
    const tile = screen.getByText("Watch flaky tests").element().closest("div");
    if (tile === null) throw new Error("expected the flaky-test starter tile");
    const useTemplate = tile.querySelector("button");
    if (useTemplate === null) throw new Error("expected a Use template button");
    await userEvent.click(useTemplate);

    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByRole("textbox", { name: "Name" }))
      .toHaveValue("Watch flaky tests");
    await expect
      .element(dialog.getByRole("textbox", { name: "Prompt" }))
      .toHaveValue(expect.stringContaining("Rerun the test suite"));
    expect(state.upserts).toBe(0);
  });
});
