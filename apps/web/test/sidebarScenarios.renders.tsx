// R3 render scenario: a 200-thread sidebar over 50 workspaces under ten shell updates emitted
// back-to-back, the minute tick, and one streaming thread. Counting rules follow
// renderScenarios.renders.tsx; the app harness is appScenarios.renders.tsx.
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { minuteTick } from "@houston-app/client-runtime/clock";
import type { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setThreadMemberships } from "~/layout/threadMembership";
import { useLayoutStore } from "~/layout/layoutStore";
import type { LayoutState } from "~/layout/layoutModel";
import { getRouter, type AppRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  assistantItem,
  emitShellThreadUpdate,
  emitThreadEvent,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { commitsSoFar, startCounting, stopCounting, type RenderReport } from "./renderCounter";
import { act, fakeTimers, render, type Screen } from "./render";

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

// 200 rows is the sidebar every R3 number is stated on; 4 per workspace over 50 workspaces.
const ROWS = 200;
const WORKSPACES = 50;
const ROWS_PER_WORKSPACE = ROWS / WORKSPACES;
const HISTORY_TURNS = 1;
const SHELL_UPDATES = 10;
// Just before a minute boundary: the minute clock's timer fires ~0.6 s after mount, and a
// jump across the boundary makes it notify inside the counted window.
const CLOCK_START = "2026-03-18T09:00:59.400Z";
const CLOCK_AFTER_TICK = "2026-03-18T09:01:00.100Z";

const THREAD_FIXTURES: FakeThread[] = Array.from({ length: ROWS }, (_, index) =>
  threadWithHistory(`rail-thread-${String(index).padStart(3, "0")}`, HISTORY_TURNS),
);

/** 50 workspaces of four chat tabs each; memberships match, so the rail draws every row. */
function sidebarLayout(): LayoutState {
  const workspaces = Array.from({ length: WORKSPACES }, (_, w) => {
    const tabs = Array.from({ length: ROWS_PER_WORKSPACE }, (_, slot) => {
      const thread = THREAD_FIXTURES[w * ROWS_PER_WORKSPACE + slot]!;
      return {
        id: thread.id,
        content: {
          kind: "chat" as const,
          target: { kind: "server" as const, threadRef: scopeThreadRef(ENVIRONMENT_ID, thread.id) },
        },
      };
    });
    return {
      id: `rail-w${w}`,
      name: `Rail workspace ${w + 1}`,
      cameraWidth: null,
      focusedPaneId: `rail-w${w}c0p0`,
      columns: [
        {
          id: `rail-w${w}c0`,
          width: 1,
          panes: [{ id: `rail-w${w}c0p0`, size: 1, activeTabId: tabs[0]!.id, tabs }],
        },
      ],
    };
  });
  return { workspaces, focusedWorkspaceId: "rail-w0" };
}

installFakeEnvironment(THREAD_FIXTURES);
await page.viewport(1400, 900);
// A returning user: the first-run gate would otherwise wait on onboarding evidence.
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

// Relative times and durations re-render on minute and second ticks of the wall clock, so a
// window that spans a tick counts extra renders. Only Date is frozen; timers run for real.
const frozenClock = () => fakeTimers({ toFake: ["Date"], now: new Date(CLOCK_START) });

const threadPath = (threadId: ThreadId) => `/${ENVIRONMENT_ID}/${threadId}`;

// vi.waitFor advances fake timers instead of sleeping, and with only Date faked that never
// yields to the real timers the app runs on. These windows wait on the wall clock.
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function quiet() {
  let seen = -1;
  for (let attempt = 0; attempt < 200; attempt++) {
    await wait(100);
    const now = commitsSoFar();
    if (now === seen) return;
    seen = now;
  }
  throw new Error("the tree never went quiet");
}

async function mountApp(path: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { screen, router };
}

function seedLayout() {
  useLayoutStore.getState().setLayoutFromServer(sidebarLayout());
  setThreadMemberships(
    THREAD_FIXTURES.map((thread) => {
      const index = Number(thread.id.split("-").at(-1));
      return {
        environmentId: ENVIRONMENT_ID,
        threadId: thread.id,
        workspaceId: `rail-w${Math.floor(index / ROWS_PER_WORKSPACE)}`,
        parentThreadId: null,
        railPosition: null,
      };
    }),
    true,
  );
}

async function openSidebar(): Promise<{ screen: Screen; router: AppRouter }> {
  seedLayout();
  const app = await mountApp(threadPath(THREAD_FIXTURES[0]!.id));
  for (let attempt = 0; attempt < 200; attempt++) {
    if (document.querySelectorAll("[data-thread-row]").length === ROWS) return app;
    await wait(100);
  }
  throw new Error("the rail never drew 200 rows");
}

async function report(scenario: string, counted: RenderReport) {
  await commands.writeRenderReport(
    scenario,
    JSON.stringify({ commits: null, renders: counted.renders, components: counted.components }),
  );
}

/** What the page looked like and what threw, for a run that reports zero renders. */
async function diagnose(stage: string, errors: ReadonlyArray<string>) {
  await commands.writeRenderReport(
    `app-sidebar-diagnose-${stage}`,
    JSON.stringify({
      rows: document.querySelectorAll("[data-thread-row]").length,
      sidebar: document.querySelectorAll("[data-thread-key]").length,
      errors,
      text: document.body.innerText.slice(0, 4000),
    }),
  );
}

/**
 * One window: ten shell updates for one thread and ten streaming deltas in another, emitted
 * back-to-back (no spacing between them); the cost is the wall time around each shell update.
 */
async function measureShellUpdates(streamThread: FakeThread, shellTarget: FakeThread) {
  await quiet();
  const live = runningRun(streamThread.id, "rail-live-run", HISTORY_TURNS + 1, "rail-live-user");
  await act(() => emitThreadEvent(streamThread.id, { type: "run.created", payload: live }));
  await quiet();
  const costs: number[] = [];
  let text = "";
  startCounting();
  for (let update = 0; update < SHELL_UPDATES; update++) {
    text += `word${update}\n\n`;
    await act(() =>
      emitThreadEvent(streamThread.id, {
        type: "turn-item.updated",
        payload: assistantItem(
          streamThread.id,
          live.id,
          "rail-live-assistant",
          HISTORY_TURNS + 1,
          text,
          true,
        ),
      }),
    );
    const started = performance.now();
    await act(() =>
      emitShellThreadUpdate(shellTarget.id, {
        itemCount: HISTORY_TURNS * 2 + update,
        visibleItemCount: HISTORY_TURNS * 2 + update,
      }),
    );
    costs.push(performance.now() - started);
  }
  await quiet();
  return { counted: stopCounting(), costs };
}

/** One window: the wall clock crosses a minute boundary. */
async function measureMinuteTick() {
  await quiet();
  const seen: string[] = [];
  const unsubscribe = minuteTick.subscribe(() => seen.push(minuteTick.getSnapshot()));
  startCounting();
  vi.setSystemTime(new Date(CLOCK_AFTER_TICK));
  try {
    for (let attempt = 0; attempt < 40 && seen.length === 0; attempt++) await wait(100);
    expect(seen.length).toBeGreaterThan(0);
  } finally {
    unsubscribe();
    console.log(`R3-MINUTE ticks=${JSON.stringify(seen)} now=${minuteTick.getSnapshot()}`);
  }
  await quiet();
  return stopCounting();
}

function median(values: ReadonlyArray<number>): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

it(
  "app-sidebar-many-threads",
  async () => {
    using _clock = frozenClock();
    const errors: string[] = [];
    const record = (event: ErrorEvent | PromiseRejectionEvent) => {
      const reason = "reason" in event ? event.reason : event.error;
      errors.push(String((reason as Error | undefined)?.stack ?? reason ?? event.type));
    };
    window.addEventListener("error", record);
    window.addEventListener("unhandledrejection", record);
    try {
      const { screen } = await openSidebar();
      await using _app = screen;
      await document.fonts.ready;
      await quiet();
      await diagnose("mounted", errors);

      const shell = await measureShellUpdates(THREAD_FIXTURES[0]!, THREAD_FIXTURES[120]!);
      await report("app-sidebar-shell-updates", shell.counted);
      await diagnose("shell", errors);
      const minute = await measureMinuteTick();
      await report("app-sidebar-minute-tick", minute);
      await diagnose("minute", errors);

      await commands.writeRenderReport(
        "app-sidebar-numbers",
        JSON.stringify({
          rows: ROWS,
          shellUpdates: {
            renders: shell.counted.renders,
            rows: shell.counted.components.ThreadCard ?? 0,
            groups: shell.counted.components.SidebarWorkspaceGroup ?? 0,
            costMsMedian: Number(median(shell.costs).toFixed(2)),
            costMsMax: Number(Math.max(...shell.costs).toFixed(2)),
            costMsSpread: Number((Math.max(...shell.costs) - Math.min(...shell.costs)).toFixed(2)),
          },
          minuteTick: {
            renders: minute.renders,
            rows: minute.components.ThreadCard ?? 0,
            times: minute.components.SidebarRowTime ?? 0,
          },
          errors,
        }),
      );

      // At most two rows per update: the pushed thread's row, and the streaming thread's own row
      // when the server bumps its shell. Any other row repainting means the rows lost their memo.
      expect(shell.counted.components.ThreadCard ?? 0).toBeLessThanOrEqual(SHELL_UPDATES * 2);
      // A minute tick must repaint only the labels whose text changes; these rows are a day old.
      expect(minute.components.ThreadCard ?? 0).toBe(0);
    } finally {
      window.removeEventListener("error", record);
      window.removeEventListener("unhandledrejection", record);
    }
  },
  // 200 rows on a loaded machine outlast the project's 60 s.
  180_000,
);
