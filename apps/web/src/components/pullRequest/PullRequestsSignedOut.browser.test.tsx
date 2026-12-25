import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import * as Effect from "effect/Effect";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { installFakeEnvironment, threadWithHistory } from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
type FakeDriver = import("../../../test/fakeEnvironment").FakeDriver;
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

async function openPullRequests() {
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1280, 800);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/pull-requests"] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 800px; width: 1280px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });

  return Object.assign(screen, { router });
}

it("says why no source could be read and links to the source control settings", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-list", 2)], {
    responses: {
      "pullRequests.list": () =>
        Effect.succeed({
          viewers: {},
          providers: [
            {
              host: "github.com",
              kind: "github",
              searchesOnHost: true,
              projectCount: 1,
              configured: false,
              detail: "Run gh auth login to read pull requests.",
            },
          ],
          entries: [],
          errors: [],
          truncated: false,
          nextCursors: {},
        }),
    },
  });
  await using screen = await openPullRequests();
  await expect
    .element(screen.getByText("Run gh auth login to read pull requests."), { timeout: 10_000 })
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("No pull requests");
  await screen.getByRole("button", { name: "Source control settings" }).click();
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe("/settings/source-control"),
  );
});
