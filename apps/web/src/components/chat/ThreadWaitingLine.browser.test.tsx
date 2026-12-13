import {
  EnvironmentId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@houston-app/contracts";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@houston-app/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { makeThreadFixture } from "../../test-fixtures";
import { fakeTimers, render } from "../../../test/render";
import { ThreadWaitingLine } from "./ThreadWaitingLine";

const openThread = vi.hoisted(() => vi.fn());
const childThreads = vi.hoisted(() => ({ current: [] as unknown[] }));

vi.mock("~/threads/threadOpenContext", () => ({ useThreadOpen: () => openThread }));
vi.mock("~/state/entities", () => ({
  useThreadShell: () => null,
  useThreadShells: () => childThreads.current,
}));
vi.mock("~/state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/server")>();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make([
    { instanceId: "codex", driver: "codex", displayName: "Codex" },
  ] as never);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, providersValueAtom: () => providers },
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-waiting");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("environment-other");
const NOW_ISO = "2026-03-18T09:00:30.000Z";
const NOW = Date.parse(NOW_ISO);
// The line's clock ticks by the minute, at the start of the current one.
const MINUTE_NOW = Math.floor(NOW / 60_000) * 60_000;
/** Full fake timers, then a fixed system time: what the repo's clock tests do. */
function frozenClock(): Disposable {
  const timers = fakeTimers();
  vi.setSystemTime(new Date(NOW_ISO));
  return timers;
}

function shellOf(
  patch: Partial<OrchestrationV2ThreadShell>,
  environmentId = ENVIRONMENT_ID,
): EnvironmentThreadShell {
  return presentThreadShell(environmentId, {
    ...makeThreadFixture({ environmentId }).source,
    ...patch,
  });
}

function childShell(
  id: string,
  title: string,
  environmentId = ENVIRONMENT_ID,
): EnvironmentThreadShell {
  return shellOf(
    {
      id: ThreadId.make(id),
      title,
      latestRunId: RunId.make(`${id}-run`),
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: DateTime.makeUnsafe(
        new Date(NOW - (10 * 60_000 + 30_000)).toISOString(),
      ),
    },
    environmentId,
  );
}

const SUBAGENTS = shellOf({
  pendingBackgroundTasks: [
    { taskId: "task-1", kind: "subagent", childThreadId: ThreadId.make("child-1") },
    { taskId: "task-2", kind: "subagent", childThreadId: ThreadId.make("child-2") },
  ],
});

function setFormat(timestampFormat: "12-hour" | "24-hour" | "locale") {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, timestampFormat });
}

it("shows a question's age in one line", async () => {
  using _clock = frozenClock();
  await using screen = await render(
    <ThreadWaitingLine
      thread={shellOf({
        pendingRuntimeRequest: {
          id: "request-1" as never,
          kind: "user_input",
          createdAt: DateTime.makeUnsafe(new Date(MINUTE_NOW - 42 * 60_000).toISOString()),
        },
      })}
    />,
    { router: false },
  );
  const line = screen.container.querySelector("[data-thread-waiting-line]");
  expect(line?.textContent).toContain("Question for you");
  expect(line?.textContent).toContain("42 min");
});

it("names another thread the run waits on", async () => {
  using _clock = frozenClock();
  await using screen = await render(
    <ThreadWaitingLine thread={shellOf({ blockedOnThreadWait: true })} />,
    { router: false },
  );
  expect(screen.container.querySelector("[data-thread-waiting-line]")?.textContent).toBe(
    "Waiting on another thread",
  );
});

it.each(["24-hour", "12-hour"] as const)(
  "formats a held limit in the %s setting",
  async (format) => {
    using _clock = frozenClock();
    setFormat(format);
    const reset = new Date(NOW);
    reset.setHours(16, 10, 0, 0);
    const runId = RunId.make("run-limit");
    await using screen = await render(
      <ThreadWaitingLine
        thread={shellOf({
          latestRunId: runId,
          status: "failed",
          lastErrorClass: "usage_limit",
          usageLimitResetAt: reset.toISOString(),
          limitRecovery: {
            runId,
            resetAt: reset.toISOString(),
            autoResume: true,
          },
        })}
      />,
      { router: false },
    );
    const text = screen.container.querySelector("[data-thread-waiting-line]")?.textContent ?? "";
    expect(text).toContain("Held · Codex limit resets");
    if (format === "24-hour") expect(text).toContain("16:10");
    else expect(text).toMatch(/4:10\s*PM/i);
  },
);

it("truncates the sidebar sentence, keeping the full text as its name and tooltip", async () => {
  using _clock = frozenClock();
  setFormat("24-hour");
  const reset = new Date(NOW);
  reset.setDate(reset.getDate() + 1);
  reset.setHours(16, 10, 0, 0);
  const runId = RunId.make("run-limit");
  await using screen = await render(
    <ThreadWaitingLine
      thread={shellOf({
        latestRunId: runId,
        status: "failed",
        lastErrorClass: "usage_limit",
        usageLimitResetAt: reset.toISOString(),
        limitRecovery: { runId, resetAt: reset.toISOString(), autoResume: true },
      })}
      variant="sidebar"
      className="w-40"
    />,
    { router: false },
  );
  const sentence = "Held · Codex limit resets tomorrow at 16:10";
  const line = screen.container.querySelector<HTMLElement>("[data-thread-waiting-line]");
  expect(line?.textContent).toBe(sentence);
  expect(line!.lastElementChild!.scrollWidth).toBeGreaterThan(line!.lastElementChild!.clientWidth);
  await expect.element(page.elementLocator(line!)).toHaveAccessibleName(sentence);
  // The reset time is cut off at this width: the tooltip is how a sighted reader reaches it.
  await userEvent.hover(line!);
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(sentence),
  );
});

it("truncates a sidebar row with children, whose trigger keeps the full sentence", async () => {
  await using _screen = await render(
    <ThreadWaitingLine thread={SUBAGENTS} variant="sidebar" className="w-24" />,
    { router: false },
  );
  const trigger = await waitForTrigger("Waiting on 2 subagents");
  expect(trigger.textContent).toBe("Waiting on 2 subagents");
  expect(trigger.lastElementChild!.scrollWidth).toBeGreaterThan(
    trigger.lastElementChild!.clientWidth,
  );
});

/** The child list's trigger arrives with its lazily loaded popover. */
async function waitForTrigger(name: string): Promise<HTMLElement> {
  await vi.waitFor(() => {
    expect(page.getByRole("button", { name }).element()).toBeTruthy();
  });
  return page.getByRole("button", { name }).element() as HTMLElement;
}

it("lists every waiting child with its own name, state and elapsed time", async () => {
  using _clock = frozenClock();
  const first = childShell("child-1", "Review the auth flow");
  const second = childShell("child-2", "Check the migration");
  childThreads.current = [first, second];
  await using _screen = await render(<ThreadWaitingLine thread={SUBAGENTS} />, { router: false });

  await userEvent.click(await waitForTrigger("Waiting on 2 subagents"));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-waiting-child]").length).toBe(2));
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-waiting-child]"));
  expect(rows.map((row) => row.textContent)).toEqual([
    "Review the auth flowWorking · 10m",
    "Check the migrationWorking · 10m",
  ]);
  await expect
    .element(page.elementLocator(rows[0]!))
    .toHaveAccessibleName("Review the auth flow, Working, 10m");

  await userEvent.click(rows[0]!);
  expect(openThread).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT_ID,
    threadId: "child-1",
  });
});

it("opens a child in the child's own environment", async () => {
  using _clock = frozenClock();
  childThreads.current = [childShell("child-1", "Review the auth flow", OTHER_ENVIRONMENT_ID)];
  await using _screen = await render(
    <ThreadWaitingLine
      thread={shellOf({
        pendingBackgroundTasks: [
          { taskId: "task-1", kind: "subagent", childThreadId: ThreadId.make("child-1") },
        ],
      })}
    />,
    { router: false },
  );

  await userEvent.click(await waitForTrigger("Waiting on 1 subagent"));
  await vi.waitFor(() => expect(document.querySelectorAll("[data-waiting-child]").length).toBe(1));
  const [row] = Array.from(document.querySelectorAll<HTMLElement>("[data-waiting-child]"));
  await userEvent.click(row!);
  expect(openThread).toHaveBeenCalledWith({
    environmentId: OTHER_ENVIRONMENT_ID,
    threadId: "child-1",
  });
});

it("shows nothing when the thread does not wait", async () => {
  using _clock = frozenClock();
  await using screen = await render(<ThreadWaitingLine thread={shellOf({})} />, { router: false });
  expect(screen.container.querySelector("[data-thread-waiting-line]")).toBeNull();
});
