// R4 scenario: streamed thread deltas while the document is hidden (visibility mocked)
// must not commit React work; showing the document catches up in one pass to the latest
// state, and the same deltas while visible are the baseline each window is compared to.
// Counting rules follow appScenarios.renders.tsx.
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  assistantItem,
  emitThreadEvent,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  userItem,
  type FakeDriver,
} from "./fakeEnvironment";
import { loadEmptyLayout } from "./loadedLayout";
import { commitsSoFar, startCounting, stopCounting, type RenderReport } from "./renderCounter";
import { act, fakeTimers, render } from "./render";

vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const HISTORY_TURNS = 20;
const STREAM_DELTAS = 30;
const WARM = threadWithHistory("thread-hidden-warm", HISTORY_TURNS);
const LIVE = threadWithHistory("thread-hidden-live", HISTORY_TURNS);

installFakeEnvironment([WARM, LIVE]);
// The fake environment answers no layout stream (see loadedLayout.ts), so AppRoot's
// sidebar would otherwise stay on its loading state and never show these threads.
loadEmptyLayout();
await page.viewport(1400, 900);
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

const frozenClock = () =>
  fakeTimers({ toFake: ["Date"], now: new Date("2026-03-18T09:00:30.000Z") });

async function quiet() {
  let seen = -1;
  await vi.waitFor(
    () => {
      const now = commitsSoFar();
      const settled = now === seen;
      seen = now;
      expect(settled).toBe(true);
    },
    { interval: 100, timeout: 60_000 },
  );
}

const threadPath = (threadId: string) => `/${ENVIRONMENT_ID}/${threadId}`;

async function mountApp(path: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { screen, router };
}

async function openThread(threadId: string) {
  const app = await mountApp(threadPath(threadId));
  await expect
    .element(page.getByText(`Answer ${HISTORY_TURNS - 1} for ${threadId}.`), { timeout: 120_000 })
    .toBeVisible();
  await quiet();
  return app;
}

/** Mock the document hidden/visible and dispatch visibilitychange, as the OS would. */
function setVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  Object.defineProperty(document, "hidden", { value: state === "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

function clearVisibilityMock() {
  // Remove the own properties so the prototype getters answer again.
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (document as unknown as Record<string, unknown>).hidden;
}

it("warm up", async () => {
  using _clock = frozenClock();
  const { screen } = await openThread(WARM.id);
  await using _app = screen;
  await document.fonts.ready;
  await quiet();
}, 180_000);

it("hidden-window-stream", async () => {
  using _clock = frozenClock();
  await using _app = (await openThread(LIVE.id)).screen;
  const live = runningRun(LIVE.id, "hidden-live-run", HISTORY_TURNS + 1, "hidden-live-user");
  await act(async () => {
    await emitThreadEvent(LIVE.id, { type: "run.created", payload: live });
    await emitThreadEvent(LIVE.id, {
      type: "turn-item.updated",
      payload: userItem(LIVE.id, live.id, "hidden-live-user", HISTORY_TURNS * 2, "Continue"),
    });
  });
  await expect
    .element(page.getByText("Continue", { exact: true }), { timeout: 30_000 })
    .toBeVisible();
  await quiet();

  const stream = async (from: number, to: number) => {
    let text = "";
    for (let delta = 0; delta < from; delta++) text += `word${delta}\n\n`;
    for (let delta = from; delta < to; delta++) {
      text += `word${delta}\n\n`;
      await act(() =>
        emitThreadEvent(LIVE.id, {
          type: "turn-item.updated",
          payload: assistantItem(
            LIVE.id,
            live.id,
            "hidden-live-assistant",
            HISTORY_TURNS * 2 + 1,
            text,
            true,
          ),
        }),
      );
    }
  };

  const summarize = (label: string, counted: RenderReport) =>
    console.log(
      `R4MEASURE ${label} commits=${counted.commits} renders=${counted.renders} ` +
        `AssistantTimelineRow=${counted.components.AssistantTimelineRow ?? 0} ` +
        `MarkdownParagraph=${counted.components.MarkdownParagraph ?? 0} ` +
        `ChatView=${counted.components.ChatView ?? 0}`,
    );

  try {
    // Hidden window: 30 deltas.
    setVisibility("hidden");
    await quiet();
    startCounting();
    await stream(0, STREAM_DELTAS);
    await quiet();
    const hidden = stopCounting();
    summarize("hidden", hidden);
    const hiddenTextPresent = document.body.innerText.includes(`word${STREAM_DELTAS - 1}`);
    console.log(`R4MEASURE hidden-dom-has-last=${hiddenTextPresent}`);

    // Show the window: the catch-up must land in one commit pass, not 30.
    startCounting();
    setVisibility("visible");
    await expect
      .element(page.getByText(`word${STREAM_DELTAS - 1}`, { exact: false }), { timeout: 30_000 })
      .toBeVisible();
    await quiet();
    const catchUp = stopCounting();
    summarize("catchup", catchUp);

    // Visible baseline: the next 30 deltas.
    startCounting();
    await stream(STREAM_DELTAS, STREAM_DELTAS * 2);
    await quiet();
    const visible = stopCounting();
    summarize("visible", visible);

    expect(visible.components.AssistantTimelineRow).toBe(STREAM_DELTAS);
    // While hidden the DOM still shows the pre-stream state: no commit landed the deltas.
    expect(hiddenTextPresent).toBe(false);
    // No streaming-row work while hidden, and one catch-up pass on show.
    expect(hidden.components.AssistantTimelineRow ?? 0).toBeLessThanOrEqual(1);
    expect(hidden.components.MarkdownParagraph ?? 0).toBe(0);
    // Catch-up has no per-delta replay (not 30 commits): the only cost left is the thread's
    // fixed resubscribe-on-visibility resync, which also runs for a live (never-hidden) thread
    // and so is independent of both R4 and the buffered delta count.
    expect(catchUp.components.AssistantTimelineRow ?? 0).toBeLessThanOrEqual(HISTORY_TURNS + 1);
    expect(hidden.renders).toBeLessThan(visible.renders / 10);

    await commands.writeRenderReport(
      "hidden-window-stream",
      JSON.stringify({
        hidden: { commits: hidden.commits, renders: hidden.renders, components: hidden.components },
        catchUp: {
          commits: catchUp.commits,
          renders: catchUp.renders,
          components: catchUp.components,
        },
        visible: {
          commits: visible.commits,
          renders: visible.renders,
          components: visible.components,
        },
        hiddenDomHasLastDelta: hiddenTextPresent,
      }),
    );
  } finally {
    clearVisibilityMock();
  }
}, 180_000);
