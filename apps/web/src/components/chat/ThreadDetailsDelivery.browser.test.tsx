import {
  PlanId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  type ThreadPullRequestLink,
} from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
type FakeDriver = import("../../../test/fakeEnvironment").FakeDriver;

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const AT = "2026-03-17T19:12:28.000Z";
const TITLE = "feat(web): a calmer composer and tab strip";

interface Scenario {
  readonly name: string;
  /** Pull request numbers linked to the thread; the first is the current one. */
  readonly prs?: ReadonlyArray<number>;
  readonly detail?: Record<string, unknown>;
  readonly approved?: boolean;
  readonly unreadable?: string;
  readonly stack?: boolean;
  readonly local?: boolean;
  readonly branch?: string;
  readonly dirty?: boolean;
  readonly vcs?: { isRepo?: boolean; hasPrimaryRemote?: boolean; aheadCount?: number };
  /** The last run's task list: its second step is running, or every step is done as it works on. */
  readonly tasks?: "running" | "done";
}

const check = (name: string, status: string) => ({ name, status, description: null, url: null });
const passing = Array.from({ length: 14 }, (_, index) => check(`ci-${index}`, "success"));

const scenarios: ReadonlyArray<Scenario> = [
  { name: "ready", prs: [1], approved: true },
  {
    name: "failing",
    prs: [2],
    detail: { checks: [check("linux / test", "failure"), ...passing.slice(1)] },
  },
  {
    name: "pending",
    prs: [3],
    detail: { checks: [check("linux / test", "pending"), ...passing.slice(1)] },
  },
  { name: "draft", prs: [4], detail: { isDraft: true } },
  { name: "conflict", prs: [5], detail: { mergeability: "conflicting" } },
  { name: "merged", prs: [6], detail: { state: "merged", mergedAt: AT } },
  { name: "closed", prs: [7], detail: { state: "closed", closedAt: AT } },
  { name: "none", dirty: true },
  { name: "several", prs: [8, 9] },
  { name: "stack", prs: [11, 10], stack: true },
  { name: "no-remote", dirty: true, vcs: { hasPrimaryRemote: false } },
  { name: "signed-out", prs: [12], unreadable: "Sign in to GitHub with gh auth login." },
  { name: "not-git", vcs: { isRepo: false } },
  { name: "local", local: true, branch: "main", dirty: true },
  {
    name: "long",
    prs: [13],
    branch: "feat/a-very-long-branch-name-that-keeps-going-until-the-card-has-to-cut-it",
    dirty: true,
    detail: {
      title:
        "feat(web): a calmer composer and tab strip that also restores every draft after a restart",
    },
  },
  { name: "tasks", prs: [14], dirty: true, tasks: "running" },
  { name: "tasks-done", prs: [14], dirty: true, tasks: "done" },
  { name: "unpushed", prs: [15], vcs: { aheadCount: 2 } },
];

const threadId = (name: string) => ThreadId.make(`details-${name}`);
const cwdOf = (scenario: Scenario) =>
  scenario.local ? "/workspace/render" : `/worktrees/${scenario.name}`;
const branchOf = (scenario: Scenario) => scenario.branch ?? `feat/${scenario.name}`;

function link(scenario: Scenario, number: number): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "acme/render",
    number,
    url: `https://github.com/acme/render/pull/${number}`,
    source: "created",
    linkedAt: AT,
    snapshot: {
      state: (scenario.detail?.state as "open" | undefined) ?? "open",
      title: number === scenario.prs![0] ? TITLE : `Earlier layer ${number}`,
      headBranch: branchOf(scenario),
      baseBranch: "main",
      isDraft: scenario.detail?.isDraft === true,
      updatedAt: AT,
      syncedAt: AT,
    },
    stack: scenario.stack
      ? {
          kind: "native",
          id: "stack-1",
          number: 1,
          url: "https://github.com/acme/render/stacks/1",
          base: "main",
          layers: [...scenario.prs!]
            .sort((a, b) => a - b)
            .map((layer) => ({ number: layer, headBranch: `feat/${layer}`, state: "open" })),
        }
      : null,
  };
}

const scenarioByNumber = (number: number) =>
  scenarios.find((scenario) => scenario.prs?.includes(number))!;

function detailOf(number: number) {
  const scenario = scenarioByNumber(number);
  return {
    provider: "github",
    projectId: "project",
    repository: "acme/render",
    workspaceRoot: "/workspace/render",
    url: `https://github.com/acme/render/pull/${number}`,
    number,
    title: TITLE,
    body: "",
    author: null,
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    headBranch: branchOf(scenario),
    baseBranch: "main",
    changedFiles: 12,
    additions: 836,
    deletions: 202,
    createdAt: AT,
    updatedAt: AT,
    mergedAt: null,
    closedAt: null,
    labels: [],
    reviewRequests: [],
    checks: passing,
    capabilities: { actions: ["merge", "ready"], mergeMethods: ["merge", "squash"] },
    viewerPermissions: { actions: ["merge", "ready"] },
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    ...scenario.detail,
  };
}

function vcsOf(cwd: string) {
  const scenario = scenarios.find((candidate) => cwdOf(candidate) === cwd) ?? scenarios[0]!;
  const dirty = scenario.dirty === true;
  const changes = dirty ? { insertions: 18, deletions: 7 } : { insertions: 0, deletions: 0 };
  const isRepo = scenario.vcs?.isRepo !== false;
  return {
    local: {
      isRepo,
      hasPrimaryRemote: scenario.vcs?.hasPrimaryRemote !== false,
      isDefaultRef: branchOf(scenario) === "main",
      refName: isRepo ? branchOf(scenario) : null,
      hasWorkingTreeChanges: dirty,
      workingTree: {
        rootPath: cwd,
        files: dirty
          ? ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
              path,
              insertions: 6,
              deletions: 2,
              unstaged: true,
              status: "modified" as const,
            }))
          : [],
        ...changes,
      },
      branchChanges: isRepo ? { baseRef: "main", insertions: 836, deletions: 202 } : null,
    },
    remote: {
      hasUpstream: scenario.vcs?.hasPrimaryRemote !== false,
      aheadCount: scenario.vcs?.aheadCount ?? 0,
      behindCount: 0,
      aheadOfDefaultCount: scenario.prs ? 3 : 0,
      pr: scenario.prs
        ? {
            number: scenario.prs[0]!,
            title: TITLE,
            url: `https://github.com/acme/render/pull/${scenario.prs[0]}`,
            baseRef: "main",
            headRef: branchOf(scenario),
            state: (scenario.detail?.state as "open" | undefined) ?? "open",
            isDraft: scenario.detail?.isDraft === true,
            updatedAt: AT,
          }
        : null,
    },
  };
}

function threadOf(scenario: Scenario): FakeThread {
  const id = threadId(scenario.name);
  const history = threadWithHistory(id, 2);
  const todo = {
    id: TurnItemId.make(`${id}-todo`),
    threadId: id,
    runId: RunId.make(`${id}-run-1`),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 10,
    status: "completed" as const,
    title: null,
    startedAt: DateTime.makeUnsafe(AT),
    completedAt: DateTime.makeUnsafe(AT),
    updatedAt: DateTime.makeUnsafe(AT),
    type: "todo_list" as const,
    planId: PlanId.make(`${id}-plan`),
    steps: [
      { id: "1", text: "Rest the composer at one line", status: "completed" as const },
      { id: "2", text: "Show thread status on each tab", status: "running" as const },
      { id: "3", text: "Run the layout tests", status: "pending" as const },
    ],
  };
  return {
    ...history,
    title: scenario.name,
    branch: branchOf(scenario),
    ...(scenario.local ? {} : { worktreePath: cwdOf(scenario) }),
    ...(scenario.prs ? { pullRequests: scenario.prs.map((n) => link(scenario, n)) } : {}),
    ...(scenario.tasks === "done"
      ? {
          runs: [
            ...history.runs.slice(0, -1),
            runningRun(history.id, `${id}-run-1`, history.runs.length, `${id}-user-1`),
          ],
        }
      : {}),
    items: scenario.tasks
      ? [
          ...history.items,
          scenario.tasks === "running"
            ? todo
            : {
                ...todo,
                steps: todo.steps.map((step) => ({ ...step, status: "completed" as const })),
              },
        ]
      : history.items,
  };
}

const script = (id: string) => ({
  id,
  name: id,
  command: `pnpm ${id}`,
  icon: "play" as const,
  runOnWorktreeCreate: false,
});

const usageLimits = {
  checkedAt: AT,
  windows: [
    { id: "session", kind: "session" as const, label: "Session", usedPercent: 61 },
    { id: "week", kind: "weekly" as const, label: "Week", usedPercent: 34 },
  ],
};

function install(
  limits: typeof usageLimits = usageLimits,
  runAction: () => unknown = () => Stream.never,
) {
  return installFakeEnvironment(scenarios.map(threadOf), {
    project: { scripts: [script("dev"), script("test")] },
    usageLimits: limits,
    scheduledTasks: [
      {
        id: ScheduledTaskId.make("check-ci"),
        title: "Check CI",
        enabled: true,
        threadId: threadId("ready"),
        projectId: "project",
        schedule: { type: "interval", everyMs: 900_000 },
        // oxlint-disable-next-line houston/no-wall-clock-in-tests -- the row reads the time left, never asserted
        nextRunAt: new Date(Date.now() + 12 * 60_000).toISOString(),
        lastRunStatus: "succeeded",
        lastRunError: null,
        runCount: 1,
      } as never,
    ],
    responses: {
      [WS_METHODS.subscribeVcsStatus]: (input: never) => {
        const { cwd } = input as { readonly cwd: string };
        return Stream.concat(
          Stream.succeed({ _tag: "snapshot" as const, ...vcsOf(cwd) }),
          Stream.never,
        );
      },
      [WS_METHODS.vcsRefreshStatus]: (input: never) => {
        const { cwd } = input as { readonly cwd: string };
        return Effect.succeed({ ...vcsOf(cwd).local, ...vcsOf(cwd).remote });
      },
      [WS_METHODS.gitRunStackedAction]: runAction,
      [WS_METHODS.subscribeDiscoveredLocalServers]: () =>
        Stream.concat(
          Stream.succeed({
            scannedAt: AT,
            servers: [
              {
                host: "localhost",
                port: 5173,
                url: "http://localhost:5173",
                processName: "vite",
                pid: 41,
                terminal: null,
                agent: { threadId: threadId("ready") },
              },
            ],
          }),
          Stream.never,
        ),
      [WS_METHODS.pullRequestsDetail]: (input: never) => {
        const { number } = input as { readonly number: number };
        const unreadable = scenarioByNumber(number).unreadable;
        return unreadable === undefined
          ? Effect.succeed(detailOf(number))
          : Effect.fail({
              _tag: "PullRequestUnavailableError",
              requirement: unreadable,
              message: unreadable,
            });
      },
      [WS_METHODS.pullRequestsActivity]: (input: never) => {
        const { number } = input as { readonly number: number };
        return Effect.succeed({
          comments: scenarioByNumber(number).approved
            ? [
                {
                  id: "review-1",
                  author: { login: "marina" },
                  body: "",
                  createdAt: AT,
                  reviewState: "APPROVED",
                },
              ]
            : [],
          commits: [],
        });
      },
    },
  });
}

type Settings = Partial<typeof DEFAULT_CLIENT_SETTINGS>;

async function open(
  name: string,
  {
    width = 1440,
    height = 900,
    theme = "dark",
    settings = {},
  }: { width?: number; height?: number; theme?: "dark" | "light"; settings?: Settings } = {},
) {
  loadEmptyLayout();
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    threadPanelPresentationByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
    pendingMaximizeThreadKey: null,
  });
  localStorage.setItem("houston:theme", theme);
  document.documentElement.classList.toggle("dark", theme === "dark");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...settings,
  });
  await page.viewport(width, height);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/environment-render/details-${name}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${height}px; width: ${width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  const toggle = await vi.waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(
        width < 640
          ? '[data-phone-thread-bar] [aria-label="Thread details"]'
          : '[aria-label="Toggle thread details panel"]',
      );
      expect(found).not.toBeNull();
      return found!;
    },
    { timeout: 20_000 },
  );
  if (toggle.getAttribute("aria-pressed") !== "true") await userEvent.click(toggle);
  await vi.waitFor(() => expect(document.querySelector("[data-details-group]")).not.toBeNull(), {
    timeout: 10_000,
  });
  return screen;
}

const delivery = () => document.querySelector<HTMLElement>("[data-thread-details-delivery]");
const primary = () =>
  delivery()?.querySelector<HTMLButtonElement>('[aria-label="Git actions"] button') ?? null;

async function expectDelivery(text: string, button?: string) {
  await vi.waitFor(
    () => {
      expect(delivery()?.textContent).toContain(text);
      if (button !== undefined) expect(primary()?.textContent).toBe(button);
    },
    { timeout: 10_000 },
  );
}

const captureDirectory = await commands.captureDirectory();

async function capture(name: string) {
  if (!captureDirectory) return;
  // oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
  await new Promise((resolve) => setTimeout(resolve, 700));
  const picture = await page.screenshot({ base64: true });
  const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
  await commands.writeCapture(name, base64);
}

const expected: Record<string, readonly [string, string?]> = {
  ready: ["14 checks pass, approved by marina", "Merge"],
  failing: ["1 of 14 checks fail: linux / test", "Fix in this thread"],
  pending: ["1 of 14 checks running", "Merge"],
  draft: ["Draft, 14 checks pass", "Ready for review"],
  conflict: ["Conflicts with main", "Resolve conflicts"],
  merged: ["Merged into main", "Settle thread"],
  closed: ["Closed without merging", "Open pull request"],
  none: ["3 files changed on feat/none", "Commit, push and open PR"],
  several: ["14 checks pass", "Merge"],
  stack: ["14 checks pass", "Merge"],
  "no-remote": ["No remote yet", "Commit"],
  "not-git": ["Not a git repository", "Initialize Git"],
  local: ["3 files changed on main"],
  long: ["14 checks pass", "Commit and push"],
  tasks: ["14 checks pass", "Commit and push"],
  unpushed: ["14 checks pass", "Push"],
};

it.each(Object.entries(expected))(
  "says what is left to deliver: %s",
  async (name, [text, button]) => {
    using _environment = install();
    await using _screen = await open(name);
    await expectDelivery(text, button);
    await capture(`${name}-dark`);
  },
);

it("says what the host needs when it cannot be read", async () => {
  using _environment = install();
  await using _screen = await open("signed-out");
  await vi.waitFor(
    () => expect(document.body.textContent).toContain("Sign in to GitHub with gh auth login."),
    { timeout: 10_000 },
  );
  await capture("signed-out-dark");
});

it("shows the running git action in place of the buttons", async () => {
  using _environment = install();
  await using _screen = await open("tasks");
  await expectDelivery("14 checks pass", "Commit and push");
  await userEvent.click(primary()!);
  await vi.waitFor(() => expect(primary()).toBeNull());
  await capture("action-progress-dark");
});

it("keeps the button after a git action fails", async () => {
  using _environment = install(usageLimits, () =>
    Stream.fail({ _tag: "GitManagerError", message: "remote rejected the push" }),
  );
  await using _screen = await open("unpushed");
  await expectDelivery("14 checks pass", "Push");
  await userEvent.click(primary()!);
  await expect.element(page.getByText("Action failed")).toBeVisible();
  await expectDelivery("14 checks pass", "Push");
  await capture("action-failed-dark");
});

it("asks before merging", async () => {
  using _environment = install();
  await using _screen = await open("ready");
  await expectDelivery("14 checks pass", "Merge");
  await userEvent.click(primary()!);
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await capture("merge-confirm-dark");
});

it("does not merge while checks run, and says why", async () => {
  using _environment = install();
  await using _screen = await open("pending");
  await expectDelivery("1 of 14 checks running", "Merge");
  expect(primary()!.getAttribute("aria-disabled")).toBe("true");
  await userEvent.hover(primary()!);
  await expect.element(page.getByText("Checks are still running.")).toBeVisible();
  await capture("pending-reason-dark");
});

it("writes the failing checks into this thread's composer", async () => {
  using _environment = install();
  await using _screen = await open("failing");
  await expectDelivery("checks fail", "Fix in this thread");
  await userEvent.click(primary()!);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-chat-composer-form="true"]')?.textContent).toContain(
      "linux / test",
    ),
  );
  await capture("failing-composer-dark");
});

it("keeps the git actions and the new-thread fix in the menu", async () => {
  using _environment = install();
  await using _screen = await open("failing");
  await expectDelivery("checks fail", "Fix in this thread");
  const trigger = page.getByRole("button", { name: "Git action options" });
  expect(trigger.element().matches(":disabled")).toBe(false);
  await userEvent.click(trigger, { timeout: 5_000 });
  await expect.element(page.getByRole("menuitem", { name: "Fix in a new thread" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Commit" })).toBeVisible();
  await capture("menu-dark");
});

it("lists the agent's tasks with the running step marked", async () => {
  using _environment = install();
  await using _screen = await open("tasks");
  const tasks = page.getByRole("list", { name: "Tasks" });
  await expect.element(tasks).toBeVisible();
  expect(tasks.element().querySelector('[aria-current="step"]')?.textContent).toContain(
    "Show thread status on each tab",
  );
});

it("says the current task above the composer only while the details do not list it", async () => {
  using _environment = install();
  await using _screen = await open("tasks");
  await expect.element(page.getByRole("list", { name: "Tasks" })).toBeVisible();
  const line = () => document.querySelector("[data-composer-task-status]");
  expect(line()).toBeNull();
  await page.getByRole("button", { name: "Toggle thread details panel" }).click();
  await vi.waitFor(() => expect(line()?.textContent).toContain("Show thread status on each tab"));
});

it("says nothing above the composer once every task is done", async () => {
  using _environment = install();
  await using _screen = await open("tasks-done");
  await expect.element(page.getByRole("list", { name: "Tasks" })).toBeVisible();
  await page.getByRole("button", { name: "Toggle thread details panel" }).click();
  await expect.element(page.getByRole("list", { name: "Tasks" })).not.toBeInTheDocument();
  expect(document.querySelector("[data-composer-task-status]")).toBeNull();
});

it("lists scripts, the server and the next automation run", async () => {
  using _environment = install();
  await using _screen = await open("ready");
  await expect.element(page.getByRole("button", { name: "Run dev" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Run test" })).toBeVisible();
  await expect.element(page.getByText("localhost:5173")).toBeVisible();
  await expect.element(page.getByText("Check CI")).toBeVisible();
});

it("leaves no stray hairline when groups are hidden", async () => {
  using _environment = install();
  await using _screen = await open("tasks", {
    settings: { threadDetailsItems: { branch: false, gitActions: false, changes: false } },
  });
  const groups = [...document.querySelectorAll<HTMLElement>("[data-details-group]")].filter(
    (group) => group.getBoundingClientRect().height > 0,
  );
  expect(getComputedStyle(groups[0]!).borderTopWidth).toBe("0px");
  expect(getComputedStyle(groups[1]!).borderTopWidth).toBe("1px");
  await capture("groups-hidden-dark");
});

it("offers to choose what to show when everything is hidden", async () => {
  using _environment = install();
  const hidden = Object.fromEntries(
    [
      "environment",
      "workspace",
      "openIn",
      "scripts",
      "branch",
      "gitActions",
      "changes",
      "servers",
      "automations",
      "lineage",
      "sideChats",
      "usage",
      "context",
      "memory",
    ].map((id) => [id, false]),
  );
  await using _screen = await open("ready", { settings: { threadDetailsItems: hidden } });
  await expect.element(page.getByText("Choose what to show")).toBeVisible();
  await capture("everything-hidden-dark");
});

it.runIf(captureDirectory)("captures limits, themes and narrow layouts", async () => {
  {
    using _environment = install({
      checkedAt: AT,
      windows: [
        { ...usageLimits.windows[0]!, usedPercent: 2 },
        { ...usageLimits.windows[1]!, usedPercent: 100 },
      ],
    });
    await using _screen = await open("ready");
    await expectDelivery("14 checks pass");
    await capture("limits-dark");
  }
  using _environment = install();
  for (const name of ["ready", "failing", "none", "merged", "tasks"]) {
    await using _screen = await open(name, { theme: "light" });
    await expectDelivery(expected[name]![0]);
    await capture(`${name}-light`);
  }
  for (const [label, width, height] of [
    ["phone", 390, 844],
    ["narrow", 1100, 800],
    ["wide", 1920, 1080],
  ] as const) {
    for (const name of ["ready", "long", "tasks"]) {
      await using _screen = await open(name, { width, height });
      await expectDelivery(expected[name]![0]);
      await capture(`${name}-${label}`);
    }
  }
});
