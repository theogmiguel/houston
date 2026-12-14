// The Workflows surfaces in the real app shell against a fake server. Each test asserts what a
// person can do; with HOUSTON_CAPTURE_DIR set it also photographs the state in both themes:
//   HOUSTON_CAPTURE_DIR=/tmp/shots pnpm --filter @houston-app/web exec vp test run \
//     --project browser src/components/workflows/workflows.browser.test.tsx
import { scopeThreadRef, scopedThreadKey } from "@houston-app/client-runtime/environment";
import { ThreadId, type ScheduledTask } from "@houston-app/contracts";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  workflowCommands,
  failWorkflowCommand,
  failWorkflowStart,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";
import { openWorkflowRun } from "./workflowRunOpen";
import {
  ALL_FILES,
  FILE_BABYSIT,
  FILE_BROKEN,
  FILE_FROM_TERMINAL,
  FILE_LONG,
  FILE_MOVED,
  FILE_RELEASE,
  REQUEST_RELEASE,
  FILE_TRIAGE,
  FILE_UNREAD,
  DETAIL_UNPARSED,
  FILE_UNPARSED,
  QUESTION_SHIP,
  RUN_ASKING,
  RUN_COMPLETED,
  RUN_LONG,
  RUN_PAUSED,
  RUN_RUNNING,
  RUN_TRIGGER_PAUSED,
  RUN_WAITING,
  SCHEDULED_TASKS,
  workflowFixture,
  type WorkflowScenario,
} from "../../../test/workflowFixtures";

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
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const named = (name: string, title: string, turns = 2): FakeThread => ({
  ...threadWithHistory(name, turns),
  title,
});

function threads(): FakeThread[] {
  const startup = named("thread-startup", "Investigate slow startup");
  return [
    {
      ...startup,
      runs: [runningRun(startup.id, "thread-startup-run-live", 2, "thread-startup-user-0")],
    },
    named("thread-sidebar", "Refactor sidebar layout"),
    named("thread-release-notes", "Draft release notes for 2.13.2"),
    named("thread-release-verify", "Verify 2.13.2 installers"),
    named("thread-triage-classify", "Classify issue #812"),
    named("thread-flaky", "Fix flaky export test", 1),
    named("thread-bump-deps", "Bump dependencies"),
  ];
}

const WIDE = { width: 1400, height: 900 } as const;
const NARROW = { width: 720, height: 900 } as const;
const THREAD = `/${ENVIRONMENT_ID}/thread-startup`;
const OTHER_THREAD = `/${ENVIRONMENT_ID}/thread-sidebar`;
// Photographs wait for paint (theme class, diff viewer, scroll), which no DOM event announces.
// oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
const settle = (ms = 500) => new Promise((resolve) => setTimeout(resolve, ms));

async function photograph(name: string) {
  const picture = await page.screenshot({ base64: true });
  const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
  await commands.writeCapture(name, base64);
}

/** Photographs the open state in both themes when a capture directory is set; otherwise does nothing. */
async function shoot(name: string, narrow = false) {
  if ((await commands.captureDirectory()) === null) return;
  for (const theme of ["light", "dark"] as const) {
    setAppearanceMode(theme);
    // Colours and the diff viewer settle a frame after the class flips.
    await settle(900);
    await photograph(`${name}${narrow ? "-narrow" : ""}-${theme}`);
  }
  setAppearanceMode("light");
}

interface Opened {
  readonly narrow?: boolean;
  readonly scheduledTasks?: ReadonlyArray<ScheduledTask>;
  readonly scenario?: WorkflowScenario | null;
}

/** Opens `path` in the whole app with the fake server answering the workflow calls. */
/** The run each thread has open lives outside React; a test must not inherit the last one's. */
const closeOpenRun = () =>
  openWorkflowRun(
    scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("thread-startup"))),
    null,
  );

async function open(path: string, ready: string | RegExp, options: Opened = {}) {
  closeOpenRun();
  const size = options.narrow ? NARROW : WIDE;
  await page.viewport(size.width, size.height);
  const environment = installFakeEnvironment(threads(), {
    projectTitle: "houston",
    ...(options.scheduledTasks === undefined ? {} : { scheduledTasks: options.scheduledTasks }),
    ...(options.scenario === null || options.scenario === undefined
      ? {}
      : { workflows: workflowFixture(options.scenario) }),
  });
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarShowNeedsYou: true,
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${size.height}px; width: ${size.width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect.element(page.getByText(ready).first(), { timeout: 8_000 }).toBeInTheDocument();
  await document.fonts.ready;
  return {
    router,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

/** The timeline keeps its newest row in view; a tall card is read from its top, so scroll there. */
async function showCardTop() {
  document.querySelector("[data-workflow-approval-card]")?.scrollIntoView({ block: "start" });
  await settle(300);
}

/** A run's line in the thread. Found by its label in the page: the timeline rows are not in the accessibility tree the role queries read. */
async function runLink(title: string): Promise<HTMLElement> {
  let found: HTMLElement | null = null;
  await vi.waitFor(
    () => {
      found = document.querySelector<HTMLElement>(
        `[data-workflow-run-link][aria-label="Open ${title}"]`,
      );
      if (found === null) throw new Error(`No run line labelled "Open ${title}"`);
    },
    { timeout: 8_000 },
  );
  return found!;
}

/** The settings page scrolls inside its dialog; the file list sits below the switches. */
async function scrollToFiles() {
  const heading = [...document.querySelectorAll("h2, h3")].find(
    (node) => node.textContent === "Workflow files",
  );
  heading?.scrollIntoView({ block: "start" });
  await settle(300);
}

const button = (name: string | RegExp, exact = false) =>
  page.getByRole("button", { name, exact }).first();

const TIMEOUT = { timeout: 40_000 };

/** Bounded: a missing element fails in seconds, not in the test's own timeout. */
const seen = (locator: ReturnType<typeof page.getByText>) =>
  expect.element(locator, { timeout: 6_000 }).toBeInTheDocument();

// First in the file: the app keeps its workflow subscriptions warm between tests, so only a
// test that runs before any other has them unanswered.
it("says so while the workflow files load", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", { scenario: null });
  await seen(page.getByText("Loading workflow files…").first());
  await shoot("settings-loading");
});

it("asks inside the thread, shows the change, and approves with one click", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [FILE_RELEASE, FILE_TRIAGE], runs: [] },
  });
  await seen(page.getByText(/Approving lets this file run any code/).first());
  await seen(page.getByText("Changes").first());
  await seen(page.getByText(/Starts\s+release/).first());
  await seen(page.getByText(/Reaches outside this machine/).first());
  await showCardTop();
  await shoot("thread-approval-diff");
  (await button("Approve and run release").element()).scrollIntoView({ block: "center" });
  await settle(300);
  await shoot("thread-approval-diff-actions");
  await button("Approve and run release").click();
  await vi.waitFor(() => {
    expect(workflowCommands).toEqual([
      {
        method: "approve",
        input: { name: "release.ts", hash: FILE_RELEASE.hash, code: REQUEST_RELEASE.code },
      },
    ]);
  });
});

it(
  "holds approval of a file with hidden characters until they are acknowledged",
  TIMEOUT,
  async () => {
    await using _app = await open(THREAD, "Workflow wants to run", {
      scenario: { files: [FILE_BABYSIT], runs: [] },
    });
    const approve = button("Approve and run pr-babysit");
    await expect.element(approve).toBeDisabled();
    await seen(page.getByText("I read the highlighted characters").first());
    await showCardTop();
    await shoot("thread-approval-hidden");
    await page.getByRole("checkbox").first().click();
    await expect.element(approve).toBeEnabled();
    await shoot("thread-approval-hidden-acknowledged");
    await button("Deny").click();
    await vi.waitFor(() => {
      expect(workflowCommands).toEqual([
        {
          method: "deny",
          input: { name: "pr-babysit.ts", code: requestOf(FILE_BABYSIT).code },
        },
      ]);
    });
  },
);

it("keeps a long file inside the card", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [FILE_LONG], runs: [] },
  });
  await seen(page.getByText("reconcile-lockfiles.ts").first());
  await showCardTop();
  await shoot("thread-approval-long");
});

it("draws the approval card at a narrow width", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    narrow: true,
    scenario: { files: [FILE_RELEASE], runs: [] },
  });
  await seen(button("Approve and run release"));
  await showCardTop();
  await shoot("thread-approval-diff", true);
});

it("says so while a requested file is read", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [FILE_UNREAD], runs: [] },
  });
  await seen(page.getByText("Loading the file…").first());
  await showCardTop();
  await shoot("thread-approval-loading");
});

it("says why a requested file cannot be read", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [FILE_BROKEN], runs: [] },
  });
  await seen(page.getByText(/Could not read broken\.ts/).first());
  await showCardTop();
  await shoot("thread-approval-error");
});

it(
  "shows no file and offers no approval when the file read is not the one the request covers",
  TIMEOUT,
  async () => {
    await using _app = await open(THREAD, "Workflow wants to run", {
      scenario: { files: [FILE_MOVED], runs: [] },
    });
    await seen(page.getByText(/this request covers/).first());
    expect(page.getByRole("button", { name: /^Approve/ }).elements()).toHaveLength(0);
    expect(page.getByText(/Approving lets this file run any code/).elements()).not.toHaveLength(0);
    expect(page.getByText("Changes").elements()).toHaveLength(0);
    await showCardTop();
    await shoot("thread-approval-moved");
  },
);

it("lists the runs an agent started as children of its thread", TIMEOUT, async () => {
  await using _app = await open(THREAD, /Triage #812/, {
    scenario: {
      files: [FILE_TRIAGE],
      runs: [RUN_ASKING, RUN_WAITING, RUN_RUNNING, RUN_PAUSED, RUN_COMPLETED],
    },
  });
  await runLink("Triage #812 · export test is flaky");
  await seen(page.getByText(/2 agents/).first());
  await shoot("thread-children");
});

const RUN_STATES = [
  ["running", "Triage #815 · docs build fails", "classify"],
  ["waiting-on-thread", "Triage #812 · export test is flaky", "export-settled"],
  ["asking", "Release 2.13.2", "Ship 2.13.2?"],
  ["paused", "Nightly dependency bump", "Resume now"],
  ["completed", "Triage #809 · typo in onboarding copy", "label"],
] as const;

it.each(RUN_STATES)(
  "opens a %s run in place of the conversation",
  TIMEOUT,
  async (state, link, ready) => {
    await using _app = await open(THREAD, new RegExp(`^${link}`), {
      scenario: {
        files: [FILE_TRIAGE],
        runs: [RUN_ASKING, RUN_WAITING, RUN_RUNNING, RUN_PAUSED, RUN_COMPLETED],
      },
    });
    (await runLink(link)).click();
    await seen(page.getByText(ready).first());
    await settle();
    await shoot(`run-${state}`);
  },
);

it("shows a run with very long names and an error", TIMEOUT, async () => {
  await using _app = await open(THREAD, /Nightly dependency bump across/, {
    scenario: { files: [FILE_TRIAGE], runs: [RUN_LONG] },
  });
  await shoot("thread-run-long");
  (await runLink(RUN_LONG.title)).click();
  await seen(button("Resume"));
  await settle();
  await shoot("run-long");
});

it("shows the run detail at a narrow width", TIMEOUT, async () => {
  await using _app = await open(THREAD, /Triage #812/, {
    narrow: true,
    scenario: { files: [FILE_TRIAGE], runs: [RUN_WAITING] },
  });
  (await runLink("Triage #812 · export test is flaky")).click();
  await seen(page.getByText("export-settled").first());
  await settle();
  await shoot("run-waiting", true);
});

it("answers a run's question from the run", TIMEOUT, async () => {
  await using _app = await open(THREAD, /^Release 2\.13\.2/, {
    scenario: { files: [FILE_TRIAGE], runs: [RUN_ASKING], questions: [QUESTION_SHIP] },
  });
  (await runLink("Release 2.13.2")).click();
  await seen(page.getByText("Ship 2.13.2?").first());
  await button("ship", true).click();
  await vi.waitFor(() => {
    expect(workflowCommands).toEqual([
      {
        method: "answer",
        input: { runId: RUN_ASKING.runId, name: "confirm-ship", choice: "ship" },
      },
    ]);
  });
});

it("lists what waits on a person under Needs you", TIMEOUT, async () => {
  await using _app = await open(OTHER_THREAD, "Needs you", {
    scenario: {
      files: [FILE_RELEASE, FILE_TRIAGE],
      runs: [RUN_ASKING, RUN_TRIGGER_PAUSED],
      questions: [QUESTION_SHIP],
    },
  });
  await seen(page.getByText("Ship 2.13.2?").first());
  await shoot("needs-you");
  await button(/Ship 2\.13\.2\?/).click();
  await seen(page.getByText("hold", { exact: true }).first());
  await shoot("needs-you-question");
});

it(
  "reviews a request from a terminal in Settings on the machine that holds it",
  TIMEOUT,
  async () => {
    await using app = await open(OTHER_THREAD, "Needs you", {
      scenario: { files: [FILE_FROM_TERMINAL], runs: [] },
    });
    await button(/deploy\.ts/).click();
    await button("Review in settings").click();
    await vi.waitFor(() => {
      expect(app.router.state.location.pathname).toBe("/settings/automations");
      expect(app.router.state.location.search).toMatchObject({
        workflowFile: "deploy.ts",
        machine: ENVIRONMENT_ID,
      });
    });
  },
);

it(
  "says why resuming a run from Needs you failed, in the server's own words",
  TIMEOUT,
  async () => {
    await using _app = await open(OTHER_THREAD, "Needs you", {
      scenario: { files: [FILE_TRIAGE], runs: [RUN_TRIGGER_PAUSED] },
    });
    failWorkflowCommand("resume", "The run is already running.");
    await button(/Nightly dependency bump/)
      .first()
      .click();
    await button("Resume now").click();
    await seen(page.getByText("Could not resume the run").first());
    await seen(page.getByText("The run is already running.", { exact: true }).first());
  },
);

it("shows Needs you at a narrow width", TIMEOUT, async () => {
  await using _app = await open(OTHER_THREAD, /Refactor sidebar layout/, {
    narrow: true,
    scenario: {
      files: [FILE_RELEASE, FILE_TRIAGE],
      runs: [RUN_ASKING],
      questions: [QUESTION_SHIP],
    },
  });
  await button("Toggle main sidebar").click();
  await settle(600);
  await seen(page.getByText("Ship 2.13.2?").first());
  await shoot("needs-you", true);
});

it("lists the workflow files with how each stands, in Settings", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    scenario: { files: ALL_FILES, runs: [] },
  });
  await seen(page.getByText("Changed, needs review").first());
  await seen(page.getByText("Approval revoked").first());
  await seen(page.getByText("Not approved").first());
  // The triggers come from a second query; they are part of the state being photographed.
  await seen(page.getByText(/webhook release/).first());
  await shoot("settings-populated");
  await scrollToFiles();
  await shoot("settings-populated-files");
  await button("Revoke").click();
  await seen(page.getByText(/Runs that already started keep going until they end/).first());
  await shoot("settings-revoke-confirm");
  await page.getByRole("button", { name: "Revoke", exact: true }).last().click();
  await vi.waitFor(() => {
    expect(workflowCommands.map((entry) => entry.method)).toEqual(["revoke"]);
  });
});

it("shows Settings approval the run it starts and the whole input", TIMEOUT, async () => {
  const marker = "END-OF-INPUT";
  const request = {
    ...REQUEST_RELEASE,
    thenStart: { workflow: "release", input: { notes: "x".repeat(1500), tag: marker } },
  };
  await using _app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [{ ...FILE_RELEASE, pendingRequest: request }], runs: [] },
  });
  await button(/^Review/).click();
  await seen(page.getByText(/Starts/).first());
  await expect.element(page.getByText(new RegExp(marker))).toBeInTheDocument();
  await settle();
  await shoot("settings-review-starts");
  await button("Approve and run release", true).click();
  await vi.waitFor(() => {
    expect(workflowCommands.map((entry) => entry.method)).toEqual(["approve"]);
  });
});

it("shows the thread card the whole input, however long", TIMEOUT, async () => {
  const marker = "END-OF-INPUT";
  const request = {
    ...REQUEST_RELEASE,
    thenStart: { workflow: "release", input: { notes: "x".repeat(1500), tag: marker } },
  };
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [{ ...FILE_RELEASE, pendingRequest: request }], runs: [] },
  });
  await expect.element(page.getByText(new RegExp(marker))).toBeInTheDocument();
});

it("says when there are no workflow files", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [], runs: [] },
  });
  await seen(page.getByText(/No workflow files yet/).first());
  await shoot("settings-empty");
});

it("reviews a file from Settings and approves it", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [FILE_BABYSIT, FILE_RELEASE], runs: [] },
  });
  await button(/^Review/).click();
  await seen(page.getByText(/Approving lets this file run any code/).first());
  await settle();
  await shoot("settings-review");
  await page.getByRole("checkbox").first().click();
  await button("Approve and run pr-babysit", true).click();
  await vi.waitFor(() => {
    expect(workflowCommands).toEqual([
      {
        method: "approve",
        input: {
          name: "pr-babysit.ts",
          hash: FILE_BABYSIT.hash,
          code: FILE_BABYSIT.pendingRequest?.code,
        },
      },
    ]);
  });
});

const requestOf = (file: typeof FILE_RELEASE) => file.pendingRequest!;

it("says in Settings that the run an approval asked for did not start", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [FILE_BABYSIT], runs: [] },
  });
  failWorkflowStart("The workflow pr-babysit is not registered.");
  await button(/^Review/).click();
  await seen(page.getByText(/Approving lets this file run any code/).first());
  await page.getByRole("checkbox").first().click();
  await button("Approve and run pr-babysit", true).click();
  await seen(page.getByText("Approved, but the run did not start").first());
  await seen(page.getByText("The workflow pr-babysit is not registered.").first());
  await shoot("settings-review-start-problem");
});

it(
  "shows what is wrong with a file that cannot be read and offers no approval",
  TIMEOUT,
  async () => {
    await using _app = await open("/settings/automations", "Run workflows", {
      scenario: { files: [FILE_UNPARSED], runs: [], details: { "unparsed.ts": DETAIL_UNPARSED } },
    });
    await button(/^Review/).click();
    await seen(page.getByText(/does not parse: line 12/).first());
    await expect.element(button(/^Approve/)).toBeDisabled();
    await shoot("settings-review-unparsed");
  },
);

it("refuses a click on a request the agent replaced and starts nothing", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [FILE_RELEASE], runs: [] },
  });
  failWorkflowCommand(
    "approve",
    "The request for release.ts was replaced by a newer one. Ask for the approval again.",
  );
  await button("Approve and run release").click();
  await seen(page.getByText(/This request expired, was replaced or was withdrawn/).first());
  await showCardTop();
  await shoot("thread-approval-expired");
  expect(workflowCommands).toEqual([
    {
      method: "approve",
      input: { name: "release.ts", hash: FILE_RELEASE.hash, code: requestOf(FILE_RELEASE).code },
    },
  ]);
});

it("offers no approval for a request whose file changed since it was asked", TIMEOUT, async () => {
  const stale = { ...FILE_RELEASE, pendingRequest: { ...requestOf(FILE_RELEASE), stale: true } };
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [stale], runs: [] },
  });
  await seen(page.getByText(/The file changed since the agent asked/).first());
  expect(page.getByRole("button", { name: /^Approve/ }).elements()).toHaveLength(0);
  await showCardTop();
  await shoot("thread-approval-stale");
  await button("Dismiss").click();
  await vi.waitFor(() => {
    expect(workflowCommands).toEqual([
      { method: "deny", input: { name: "release.ts", code: requestOf(FILE_RELEASE).code } },
    ]);
  });
});

it("approves and denies from the keyboard", TIMEOUT, async () => {
  await using _app = await open(THREAD, "Workflow wants to run", {
    scenario: { files: [FILE_RELEASE], runs: [] },
  });
  const approve = button("Approve and run release");
  await expect.element(approve).toBeEnabled();
  (approve.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(workflowCommands.map((entry) => entry.method)).toEqual(["approve"]);
  });
  const deny = button("Deny");
  (deny.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(workflowCommands.map((entry) => entry.method)).toEqual(["approve", "deny"]);
  });
});

it("asks before cancelling a run, and cancels once confirmed", TIMEOUT, async () => {
  await using _app = await open(THREAD, /Triage #815/, {
    scenario: { files: [FILE_TRIAGE], runs: [RUN_RUNNING] },
  });
  (await runLink("Triage #815 · docs build fails")).click();
  await seen(page.getByText("classify").first());
  await button("Cancel", true).click();
  await seen(page.getByText(/The run ends now and cannot be resumed/).first());
  expect(workflowCommands).toEqual([]);
  await shoot("run-cancel-confirm");
  await button("Cancel run", true).click();
  await vi.waitFor(() => {
    expect(workflowCommands.map((entry) => entry.method)).toEqual(["cancel"]);
  });
});

it(
  "shows a switched-off file as Off and a changed one with Revoke and its switch",
  TIMEOUT,
  async () => {
    await using _app = await open("/settings/automations", "Run workflows", {
      scenario: { files: ALL_FILES, runs: [] },
    });
    await seen(page.getByText("Changed, needs review").first());
    await seen(page.getByText("Off", { exact: true }).first());
    expect(page.getByRole("switch", { name: "Run release.ts" }).elements()).toHaveLength(1);
    expect(page.getByRole("switch", { name: "Run old-cleanup.ts" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: /^Review/ }).elements().length).toBeGreaterThan(0);
  },
);

it("reaches a run from its file in Settings and puts it in the address", TIMEOUT, async () => {
  await using app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [FILE_TRIAGE], runs: [RUN_COMPLETED] },
  });
  await button(/Triage #809/).click();
  await vi.waitFor(() => {
    expect(app.router.state.location.search).toMatchObject({ workflowRun: RUN_COMPLETED.runId });
  });
  await seen(page.getByText("label").first());
  await shoot("settings-run-dialog");
  await page.getByRole("button", { name: /close/i }).first().click();
  await vi.waitFor(() => {
    expect(app.router.state.location.search).not.toHaveProperty("workflowRun");
  });
});

it("says so while the scheduled tasks load, above the workflow files", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [FILE_TRIAGE], runs: [] },
  });
  await seen(page.getByText(/Loading scheduled tasks/).first());
  await seen(page.getByText("triage.ts").first());
  await shoot("automations-tasks-loading");
});

it("lists scheduled tasks and workflow files on one page", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    scheduledTasks: SCHEDULED_TASKS,
    scenario: { files: ALL_FILES, runs: [RUN_COMPLETED] },
  });
  await seen(page.getByText("Review open issues every morning").first());
  await seen(page.getByText("Changed, needs review").first());
  await shoot("automations-both");
});

it("draws the Automations page at a narrow width", TIMEOUT, async () => {
  await using _app = await open("/settings/automations", "Run workflows", {
    narrow: true,
    scenario: { files: ALL_FILES, runs: [RUN_COMPLETED] },
  });
  await seen(page.getByText("Changed, needs review").first());
  await shoot("settings-populated", true);
});

it("keeps the file under review in the address and clears it on close", TIMEOUT, async () => {
  await using app = await open("/settings/automations", "Run workflows", {
    scenario: { files: [FILE_BABYSIT], runs: [] },
  });
  await button(/^Review/).click();
  await vi.waitFor(() => {
    expect(app.router.state.location.search).toMatchObject({ workflowFile: "pr-babysit.ts" });
  });
  await page
    .getByRole("button", { name: /close|cancel/i })
    .first()
    .click();
  await vi.waitFor(() => {
    expect(app.router.state.location.search).not.toHaveProperty("workflowFile");
  });
});

it("opens a run from a link to the thread", TIMEOUT, async () => {
  await using _app = await open(`${THREAD}?workflowRun=${RUN_RUNNING.runId}`, /Triage #815/, {
    scenario: { files: [FILE_TRIAGE], runs: [RUN_RUNNING] },
  });
  await seen(page.getByText("classify").first());
  await settle();
  await shoot("run-deep-link");
});

it.each([
  ["/settings/scheduled-tasks?taskId=task-1", { taskId: "task-1" }],
  ["/settings/workflows?workflowFile=release.ts", { workflowFile: "release.ts" }],
])("sends the old address %s to Automations with its search", TIMEOUT, async (path, search) => {
  await using app = await open(path, "Run workflows", {
    scenario: { files: [FILE_RELEASE], runs: [] },
  });
  expect(app.router.state.location.pathname).toBe("/settings/automations");
  expect(app.router.state.location.search).toMatchObject(search);
});
