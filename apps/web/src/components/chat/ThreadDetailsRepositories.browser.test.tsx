// A file of its own: the app keeps the project and its repository list for as long as it is connected.
import { SourceControlProviderKind, WS_METHODS } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { installFakeEnvironment, threadWithHistory } from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";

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
type FakeDriver = import("../../../test/fakeEnvironment").FakeDriver;

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const SECOND_ROOT = "/workspace/render/tools";

/** A clean checkout; only the second repository has a pull request for its branch. */
function vcsOf(cwd: string) {
  return {
    local: {
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: true,
      refName: "main",
      hasWorkingTreeChanges: false,
      workingTree: { rootPath: cwd, files: [], insertions: 0, deletions: 0 },
      branchChanges: null,
    },
    remote: {
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr:
        cwd === SECOND_ROOT
          ? {
              number: 99,
              title: "Second repository",
              url: "https://github.com/acme/tools/pull/99",
              baseRef: "main",
              headRef: "main",
              state: "open" as const,
              isDraft: false,
              updatedAt: "2026-03-17T19:12:28.000Z",
            }
          : null,
    },
  };
}

// Boots the whole app; on a loaded machine that has exceeded the default 15 s budget.
vi.setConfig({ testTimeout: 45_000 });

it("reads a second repository's branch pull request from that repository", async () => {
  const requested: Array<unknown> = [];
  const thread = threadWithHistory("two-repositories", 1);
  using _environment = installFakeEnvironment([thread], {
    project: {
      repositoryIdentity: {
        canonicalKey: "github.com/acme/render",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/acme/render.git",
        },
        provider: SourceControlProviderKind.make("github"),
        owner: "acme",
        name: "render",
      },
    },
    repositories: [
      { key: ".", root: "/workspace/render", branch: "main", detached: false, kind: "tracked" },
      { key: "tools", root: SECOND_ROOT, branch: "main", detached: false, kind: "discovered" },
    ],
    responses: {
      [WS_METHODS.subscribeVcsStatus]: (input: never) => {
        const { cwd } = input as { readonly cwd: string };
        return Stream.concat(
          Stream.succeed({ _tag: "snapshot" as const, ...vcsOf(cwd) }),
          Stream.never,
        );
      },
      [WS_METHODS.pullRequestsDetail]: (input: never) => {
        requested.push(input);
        return Effect.never;
      },
    },
  });
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1440, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/environment-render/two-repositories"] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1440px;";
  await using _screen = await render(<AppRoot router={router} />, { container, router: false });
  await userEvent.click(page.getByRole("button", { name: "Toggle thread details panel" }), {
    timeout: 20_000,
  });
  await userEvent.click(
    page.getByRole("group", { name: "Repositories" }).getByRole("button", { name: /tools/ }),
    { timeout: 20_000 },
  );
  await vi.waitFor(() =>
    expect(requested).toContainEqual(
      expect.objectContaining({ repository: "acme/tools", number: 99 }),
    ),
  );
});
