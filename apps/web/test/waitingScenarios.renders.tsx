// E11 S1 capture scenarios: the waiting line on the sidebar row and the pane tab bar, its
// subagent list, and the background bar, mounting the whole AppRoot against fakeEnvironment.ts.
// Screenshots are written only with VITE_HOUSTON_CAPTURES=1 and an absolute VITE_E11_CAPTURE_DIR;
// VITE_E11_CAPTURE_LABEL names them before or after the change.
import { createMemoryHistory } from "@tanstack/react-router";
import { RunId, type OrchestrationV2ThreadShell, type ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { afterAll, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  emitShellThreadUpdate,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { loadEmptyLayout } from "./loadedLayout";
import { render } from "./render";

// The socket is the only fake layer: client-runtime's driver hands every connection the
// in-process session. A string path, since a typed import pulls client-runtime's sources
// into this project, and imports inside, since the factory runs before this file's own.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The fake server leaves most requests unanswered, which would raise the slow-request toast
// 15s of wall clock after each one, at a different point in every run.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// One parent per scenario: a mounted shell keeps every earlier patch, and one waiting reason
// would hide the next.
const NAMES = [
  "wait-nothing",
  "wait-subagents",
  "wait-list",
  "wait-question",
  "wait-limit",
  "wait-limit12",
  "wait-memory",
] as const;
const PARENTS = NAMES.map((name) => threadWithHistory(name, 1));
const CHILD_ONE = { ...threadWithHistory("wait-child-one", 1), subagentOf: PARENTS[1]!.id };
const CHILD_TWO = { ...threadWithHistory("wait-child-two", 1), subagentOf: PARENTS[1]!.id };
const ALL_THREADS = [...PARENTS, CHILD_ONE, CHILD_TWO];

installFakeEnvironment(ALL_THREADS);
loadEmptyLayout();
await page.viewport(1400, 900);

const NOW = new Date("2026-03-18T09:00:00.000Z");
const minutesAgo = (count: number) => new Date(NOW.getTime() - count * 60_000).toISOString();
const resetAt = (() => {
  const date = new Date(NOW);
  date.setHours(16, 10, 0, 0);
  return date.toISOString();
})();

// A frozen clock: every age and every reset is the same in every run, and stays in the
// future of the render. Only Date is faked, so the app's own scheduling still runs.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(NOW);
afterAll(() => void vi.useRealTimers());

function settings(timestampFormat: "12-hour" | "24-hour") {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    timestampFormat,
  });
}
settings("24-hour");

const capturesEnabled = import.meta.env.VITE_HOUSTON_CAPTURES === "1";
const captureDir = import.meta.env.VITE_E11_CAPTURE_DIR as string | undefined;
const captureLabel = (import.meta.env.VITE_E11_CAPTURE_LABEL as string | undefined) ?? "after";

/** Lets the shell update reach the UI before the capture; the before tree has no line to wait for. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 1_000));

async function shot(name: string) {
  if (!capturesEnabled || captureDir === undefined) return;
  await page.screenshot({ path: `${captureDir}/${name}-${captureLabel}.png` });
}

async function shotElement(selector: string, name: string) {
  if (!capturesEnabled || captureDir === undefined) return;
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) return;
  await page.screenshot({
    element: page.elementLocator(element),
    path: `${captureDir}/${name}-${captureLabel}.png`,
  });
}

async function mountApp(threadId: ThreadId) {
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect.element(page.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
  return screen;
}

function patch(threadId: ThreadId, shell: Partial<OrchestrationV2ThreadShell>) {
  return emitShellThreadUpdate(threadId, shell);
}

/** A child whose run is live, so its row shows a state and an elapsed time. */
function patchRunningChild(child: FakeThread) {
  return patch(child.id, {
    latestRunId: RunId.make(`${child.id}-live-run`),
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: DateTime.makeUnsafe(minutesAgo(10)),
  });
}

const SUBAGENTS: OrchestrationV2ThreadShell["pendingBackgroundTasks"] = [
  {
    taskId: "task-1",
    kind: "subagent",
    description: "Review the auth flow",
    childThreadId: CHILD_ONE.id,
  },
  {
    taskId: "task-2",
    kind: "subagent",
    description: "Check the migration",
    childThreadId: CHILD_TWO.id,
  },
];

/** The active thread's sidebar row line, or the pane tab bar's, so a capture cannot claim what it does not show. */
const sidebarLine = () =>
  document.querySelector<HTMLElement>('[data-thread-current] [data-waiting-surface="sidebar"]');
const paneLine = () =>
  document.querySelector<HTMLElement>("[data-layout-bar-pane] [data-thread-waiting-line]");
const childRows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-waiting-child]"));

it("01 nothing waiting", async () => {
  await using _app = await mountApp(PARENTS[0]!.id);
  expect(sidebarLine()).toBeNull();
  expect(paneLine()).toBeNull();
  await shot("01-nothing-waiting");
});

it("02 two waiting subagents", async () => {
  await using _app = await mountApp(PARENTS[1]!.id);
  await patchRunningChild(CHILD_ONE);
  await patchRunningChild(CHILD_TWO);
  await patch(PARENTS[1]!.id, { pendingBackgroundTasks: SUBAGENTS });
  await settle();
  expect(sidebarLine()?.textContent).toContain("Waiting on 2 subagents");
  expect(paneLine()?.textContent).toContain("Waiting on 2 subagents");
  await shot("02-two-subagents");
  await shotElement("[data-layout-bar-pane]", "02-pane-tab-bar");
});

it("03 subagent list from the sidebar row", async () => {
  await using _app = await mountApp(PARENTS[2]!.id);
  await patchRunningChild(CHILD_ONE);
  await patchRunningChild(CHILD_TWO);
  await patch(PARENTS[2]!.id, { pendingBackgroundTasks: SUBAGENTS });
  await settle();
  const line = sidebarLine();
  expect(line).not.toBeNull();
  await page.elementLocator(line!).click();
  await settle();
  expect(childRows().map((row) => row.textContent)).toEqual([
    "Thread wait-child-oneWorking · 10m",
    "Thread wait-child-twoWorking · 10m",
  ]);
  await shot("03-subagent-list");
});

it("04 pending question", async () => {
  await using _app = await mountApp(PARENTS[3]!.id);
  await patch(PARENTS[3]!.id, {
    pendingRuntimeRequest: {
      id: "wait-question" as never,
      kind: "user_input",
      createdAt: DateTime.makeUnsafe(minutesAgo(42)),
      blocking: true,
    },
  });
  await settle();
  expect(sidebarLine()?.textContent).toBe("Question for you · 42 min");
  expect(paneLine()?.textContent).toBe("Question for you · 42 min");
  await shot("04-question");
  await shotElement("[data-layout-bar-pane]", "04-pane-tab-bar");
});

it("05 limit hold", async () => {
  await using _app = await mountApp(PARENTS[4]!.id);
  const runId = "wait-limit-run" as never;
  await patch(PARENTS[4]!.id, {
    latestRunId: runId,
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: resetAt,
    limitRecovery: { runId, resetAt, autoResume: true },
  });
  await settle();
  expect(sidebarLine()?.textContent).toBe("Held · Codex limit resets 16:10");
  await shot("05-limit-hold");
});

it("05b limit hold in a 12-hour clock", async () => {
  settings("12-hour");
  await using _app = await mountApp(PARENTS[5]!.id);
  const runId = "wait-limit12-run" as never;
  await patch(PARENTS[5]!.id, {
    latestRunId: runId,
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: resetAt,
    limitRecovery: { runId, resetAt, autoResume: true },
  });
  await settle();
  expect(sidebarLine()?.textContent).toBe("Held · Codex limit resets 4:10 PM");
  await shot("05b-limit-hold-12-hour");
  settings("24-hour");
});

it("06 memory hold", async () => {
  await using _app = await mountApp(PARENTS[6]!.id);
  await patch(PARENTS[6]!.id, {
    pendingStartHold: { kind: "load", message: "A run uses too much memory to start now." },
  } as Partial<OrchestrationV2ThreadShell>);
  await settle();
  expect(sidebarLine()?.textContent).toBe("Queued · memory");
  await shot("06-memory-hold");
});
