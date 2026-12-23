// Loads before react-dom so React reports its commits to the counter.
import { commitsSoFar, startCounting, stopCounting } from "../../test/renderCounter";

import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { loadEmptyLayout } from "../../test/loadedLayout";
import { useLayoutStore } from "./layoutStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { liveEnvironmentThreadDetails } from "~/state/threads";

// The socket is the only fake layer: the client runtime hands every connection the in-process session.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
type FakeDriver = import("../../test/fakeEnvironment").FakeDriver;

// The fake server leaves most requests unanswered, which would raise the slow-request toast.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const TURNS = 12;
const APP_BOOT_TEST_TIMEOUT_MS = 60_000;
const bodyOf = (tab: HTMLElement) => tab.closest<HTMLElement>("[data-layout-pane-body]")!;
/** The app's own settling after a switch is over once no commit lands between two polls. */
async function quiet(): Promise<void> {
  let commits = -1;
  await vi.waitFor(
    () => {
      const before = commits;
      commits = commitsSoFar();
      expect(commits).toBe(before);
    },
    { interval: 500, timeout: 10_000 },
  );
}

/** The tab's text in the commit that brings it back on screen, before that commit is painted. */
function textWhenShown(tab: HTMLElement): Promise<string> {
  return new Promise((resolve) => {
    const body = bodyOf(tab);
    const observer = new MutationObserver(() => {
      if (body.hasAttribute("inert")) return;
      observer.disconnect();
      resolve(tab.textContent!);
    });
    observer.observe(body, { attributes: true, attributeFilter: ["inert"] });
  });
}

const tabOf = (container: HTMLElement, threadId: string) =>
  [...container.querySelectorAll<HTMLElement>("[data-layout-chat-tab]")].find(
    (tab) =>
      tab.textContent!.includes(`${threadId}: question 0`) ||
      tab.textContent!.includes(`Answer ${TURNS - 1} for ${threadId}.`),
  );
const scrollerOf = (tab: HTMLElement) =>
  tab.querySelector<HTMLElement>(".messages-timeline-scroll")!;
const fromEnd = (scroller: HTMLElement) =>
  scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

/** A front chat and a chat with a running turn, as two tabs of one pane, the running one shown. */
async function boot(name: string) {
  const front = `${name}-front`;
  const busy = `${name}-busy`;
  const environment = installFakeEnvironment([
    threadWithHistory(front, TURNS),
    threadWithHistory(busy, TURNS),
  ]);
  loadEmptyLayout();
  await page.viewport(1200, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${front}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1200px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await vi.waitFor(
    () => expect(container.textContent).toContain(`Answer ${TURNS - 1} for ${front}.`),
    {
      timeout: 20_000,
    },
  );
  const open = (threadId: string) =>
    useLayoutStore.getState().openTab({
      kind: "chat",
      target: {
        kind: "server",
        threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(threadId)),
      },
    });
  open(busy);
  await vi.waitFor(
    () => expect(container.textContent).toContain(`Answer ${TURNS - 1} for ${busy}.`),
    {
      timeout: 20_000,
    },
  );
  const id = ThreadId.make(busy);
  const ref = scopeThreadRef(ENVIRONMENT_ID, id);
  const live = runningRun(id, `${busy}-live`, TURNS + 1, `${busy}-live-user`);
  await emitThreadEvent(id, { type: "run.created", payload: live });
  await emitThreadEvent(id, {
    type: "turn-item.updated",
    payload: userItem(id, live.id, `${busy}-live-user`, TURNS * 2, "Continue"),
  });
  let reply = "";
  const stream = async (from: number, to: number) => {
    for (let line = from; line <= to; line++) {
      reply += `line ${line} of the reply.\n\n`;
      await emitThreadEvent(id, {
        type: "turn-item.updated",
        payload: assistantItem(id, live.id, `${busy}-reply`, TURNS * 2 + 1, reply, true),
      });
      // The client has applied the delta, whether or not anything draws it.
      await vi.waitFor(() =>
        expect(
          appAtomRegistry
            .get(liveEnvironmentThreadDetails.threadAtom(ref))
            ?.projection.turnItems.find((item) => item.id === `${busy}-reply`),
        ).toMatchObject({ text: reply }),
      );
    }
  };
  await stream(1, 3);
  const tab = tabOf(container, busy)!;
  await vi.waitFor(() => expect(tab.textContent).toContain("line 3 of the reply."));
  // Follow the reply's end, as after pressing the button under the timeline.
  tab.querySelector<HTMLElement>("[data-scroll-to-end]")!.click();
  await vi.waitFor(() => expect(fromEnd(scrollerOf(tab))).toBeLessThan(2), { timeout: 10_000 });
  return {
    container,
    tab,
    stream,
    show: () => open(busy),
    hide: async () => {
      open(front);
      await vi.waitFor(() => expect(bodyOf(tab).hasAttribute("inert")).toBe(true));
    },
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      useLayoutStore.getState().reset();
      environment[Symbol.dispose]();
    },
  };
}

it(
  "a hidden streaming chat renders nothing and shows the latest reply at the end when shown",
  async () => {
    await using app = await boot("follow");
    expect(fromEnd(scrollerOf(app.tab))).toBeLessThan(2);
    await app.hide();

    await quiet();
    startCounting();
    await app.stream(4, 30);
    expect(stopCounting().components).toEqual({});
    expect(app.tab.textContent).not.toContain("line 4 of the reply.");

    const shown = textWhenShown(app.tab);
    app.show();
    expect(await shown).toContain("line 30 of the reply.");
    await vi.waitFor(() => expect(fromEnd(scrollerOf(app.tab))).toBeLessThan(2));
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a chat scrolled up keeps its place through being hidden",
  async () => {
    await using app = await boot("anchored");
    const scroller = scrollerOf(app.tab);
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
    scroller.scrollTop -= 600;
    await vi.waitFor(() => expect(fromEnd(scroller)).toBeGreaterThan(500));
    const place = scroller.scrollTop;
    await app.hide();
    await app.stream(4, 30);

    const shown = textWhenShown(app.tab);
    app.show();
    await shown;
    expect(scrollerOf(app.tab).scrollTop).toBe(place);
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);
