import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  emitShellThreadUpdate,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../test/loadedLayout";
import { render } from "../../test/render";
import * as DateTime from "effect/DateTime";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Boots the whole app; on a loaded 4-vCPU CI runner that has exceeded the default 15 s budget.
const APP_BOOT_TEST_TIMEOUT_MS = 45_000;

it(
  "a new draft does not load its reserved thread before the server lists it",
  async () => {
    using _environment = installFakeEnvironment([]);
    using fetchSpy = vi.spyOn(globalThis, "fetch");
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    loadEmptyLayout();
    await page.viewport(1440, 900);
    const draftId = DraftId.make("draft-27443");
    const threadId = ThreadId.make("thread-27443");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    const threadRequests = fetchSpy.mock.calls
      .map(([input]) => String(input instanceof Request ? input.url : input))
      .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
    // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
    expect(threadRequests).toEqual([]);
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "draws a waiting thread's line in the pane tab bar beside the details toggle",
  async () => {
    using _environment = installFakeEnvironment([threadWithHistory("wait-pane", 1)]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    loadEmptyLayout();
    await page.viewport(1440, 900);
    const threadId = ThreadId.make("wait-pane");
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();

    await emitShellThreadUpdate(threadId, {
      pendingRuntimeRequest: {
        id: "wait-request" as never,
        kind: "user_input",
        createdAt: DateTime.makeUnsafe("2026-03-18T08:18:30.000Z"),
        blocking: true,
      },
    });

    const bar = document.querySelector<HTMLElement>("[data-layout-bar-pane]");
    expect(bar).not.toBeNull();
    const actions = bar!.querySelector<HTMLElement>("[data-layout-bar-actions]");
    expect(actions).not.toBeNull();
    await vi.waitFor(() =>
      expect(actions!.querySelector<HTMLElement>("[data-thread-waiting-line]")).not.toBeNull(),
    );
    const line = actions!.querySelector<HTMLElement>("[data-thread-waiting-line]")!;
    await expect.element(page.elementLocator(line)).toBeVisible();
    expect(line.textContent).toContain("Question for you");
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);
