import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and compiling it on first load outlasts a test's budget.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";

// Each wrapper runs only when ChatComposer builds a new element for the control it wraps.
const renders = vi.hoisted(() => ({ addMenu: vi.fn(), controlsBar: vi.fn() }));

vi.mock(import("./ComposerAddMenu"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ComposerAddMenu: (props: Parameters<typeof actual.ComposerAddMenu>[0]) => {
      renders.addMenu();
      return <actual.ComposerAddMenu {...props} />;
    },
  };
});

vi.mock(import("./ComposerControlsBar"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ComposerControlsBar: ((props) => {
      renders.controlsBar();
      return <actual.ComposerControlsBar {...props} />;
    }) as typeof actual.ComposerControlsBar,
  };
});

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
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
  "typing in the composer leaves the add menu and the controls bar alone",
  async () => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    loadEmptyLayout();
    await page.viewport(1440, 900);
    const draftId = DraftId.make("draft-typing");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make("thread-typing"),
      });

    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    await userEvent.click(editor);
    // The first characters change what the composer offers, so the menu may render for them.
    await userEvent.type(editor, "abc");
    expect(renders.addMenu).toHaveBeenCalled();
    expect(renders.controlsBar).toHaveBeenCalled();
    renders.addMenu.mockClear();
    renders.controlsBar.mockClear();

    await userEvent.type(editor, "defghij");

    await expect.element(editor).toHaveTextContent("abcdefghij");
    expect(renders.addMenu).not.toHaveBeenCalled();
    expect(renders.controlsBar).not.toHaveBeenCalled();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);
