// Ahead of every other import: React reports commits only to a hook that exists when
// react-dom initializes.
import { commitsSoFar, startCounting, stopCounting } from "../../test/renderCounter";

import { createMemoryHistory } from "@tanstack/react-router";
import type { OrchestrationV2ThreadShell, ThreadId } from "@houston-app/contracts";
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
  emitShellThreadUpdate,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../test/loadedLayout";
import { act, render } from "../../test/render";

// The socket is the only fake layer: the client runtime hands every connection the in-process session.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The fake server leaves most requests unanswered, which would raise the slow-request toast.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Booting the whole app has exceeded the default 15 s budget on a loaded CI runner.
const APP_BOOT_TEST_TIMEOUT_MS = 45_000;

/** Waits until a whole polling interval passes without a commit. */
async function quiet() {
  let seen = -1;
  await vi.waitFor(
    () => {
      const now = commitsSoFar();
      const settled = now === seen;
      seen = now;
      expect(settled).toBe(true);
    },
    { interval: 250, timeout: 15_000 },
  );
}

it(
  "a thread update re-renders only the parts of the chat that show it",
  async () => {
    const open = threadWithHistory("rows-open", 3);
    const hidden = threadWithHistory("rows-hidden", 1);
    using _environment = installFakeEnvironment([open, hidden]);
    loadEmptyLayout();
    await page.viewport(1400, 900);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${open.id}`] }),
    );
    await router.load();
    const container = document.createElement("div");
    container.style.cssText = "height: 900px; width: 1400px;";
    await using _screen = await render(<AppRoot router={router} />, { container, router: false });
    await expect.element(page.getByText(`Answer 2 for ${open.id}.`)).toBeVisible();
    await quiet();

    /**
     * The fewest renders any of the updates cost, so a lazy mount landing during one adds
     * nothing, while a component that renders for every update still shows.
     */
    const rendersFor = async (
      threadId: ThreadId,
      patches: ReadonlyArray<Partial<OrchestrationV2ThreadShell>>,
    ) => {
      const windows: Array<Readonly<Record<string, number>>> = [];
      for (const patch of patches) {
        startCounting();
        await act(() => emitShellThreadUpdate(threadId, patch));
        await quiet();
        windows.push(stopCounting().components);
      }
      const fewest = (name: string) => Math.min(...windows.map((counts) => counts[name] ?? 0));
      return {
        chat: fewest("ChatView"),
        composer: fewest("ChatComposer"),
        userRows: fewest("UserTimelineRow"),
        assistantRows: fewest("AssistantTimelineRow"),
        sidebar: fewest("ThreadCard"),
      };
    };

    // The sidebar count shows the update reached the app, so the zeros are not vacuous.
    const offScreen = await rendersFor(
      hidden.id,
      [100, 101, 102].map((count) => ({ itemCount: count, visibleItemCount: count })),
    );
    expect(offScreen.sidebar).toBeGreaterThan(0);
    expect(offScreen).toMatchObject({ chat: 0, composer: 0, userRows: 0, assistantRows: 0 });

    // The open chat renders for its own thread's update; its rows have nothing new to show.
    const onScreen = await rendersFor(
      open.id,
      ["Renamed", "Renamed again", "Renamed once more"].map((title) => ({ title })),
    );
    expect(onScreen.chat).toBeGreaterThan(0);
    expect(onScreen).toMatchObject({ userRows: 0, assistantRows: 0 });
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);
