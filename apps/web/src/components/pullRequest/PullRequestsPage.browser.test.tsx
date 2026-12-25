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
import {
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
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

const mergeable = {
  provider: "github",
  host: "github.com",
  projectId: PROJECT_ID,
  projectTitle: "Houston",
  repository: "owner/repo",
  number: 1,
  title: "Line the tabs up",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "theo", name: null, avatarUrl: null },
  headBranch: "feature",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  viewerReviewRequested: false,
  labels: [],
  checksState: "passing",
  reviewDecision: "approved",
};

it("gives the open pull request a body with height beside the list", async () => {
  const entry = mergeable;
  const capabilities = {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: false, comment: false },
  };
  using _environment = installFakeEnvironment([threadWithHistory("thread-list", 2)], {
    pullRequests: { entries: [entry as never], viewers: { "github.com": "theo" } },
    responses: {
      "pullRequests.detail": () =>
        Effect.succeed({
          ...entry,
          workspaceRoot: "/workspace",
          body: "Description of the change.",
          changedFiles: 1,
          mergedAt: null,
          closedAt: null,
          reviewers: [],
          checks: [],
          mergeCapabilities: { merge: false, squash: false, rebase: false },
          capabilities,
          viewerPermissions: {
            actions: [],
            comment: false,
            resolve: false,
            verdicts: [],
            requestReviewers: false,
          },
        }),
    },
  });
  await using screen = await openPullRequests();

  await screen.getByRole("button", { name: /Line the tabs up/ }).click();
  const description = screen.getByText("Description of the change.");
  await expect.element(description, { timeout: 20_000 }).toBeInTheDocument();
  await vi.waitFor(() => {
    let scroller: HTMLElement | null = description.element() as HTMLElement;
    while (scroller !== null && getComputedStyle(scroller).overflowY !== "auto") {
      scroller = scroller.parentElement;
    }
    expect(scroller!.clientHeight).toBeGreaterThan(300);
  });
});
