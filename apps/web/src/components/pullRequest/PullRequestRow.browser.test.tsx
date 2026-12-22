import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@houston-app/contracts";
import { expect, it } from "vite-plus/test";

import { render as renderUi } from "../../../test/render";
import type { EnvironmentPullRequestEntry } from "./pullRequestList.logic";
import { PullRequestRow } from "./PullRequestRow";

function pullRequest(
  overrides: Partial<EnvironmentPullRequestEntry> = {},
): EnvironmentPullRequestEntry {
  return {
    environmentId: EnvironmentId.make("environment"),
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    projectId: ProjectId.make("project"),
    projectTitle: "Houston",
    repository: "owner/repo",
    number: 12,
    title: "Add the status",
    url: "https://github.com/owner/repo/pull/12",
    author: { login: "octocat", name: null, avatarUrl: null },
    headBranch: "status",
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 2,
    deletions: 1,
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
    viewerReviewRequested: false,
    labels: [],
    checksState: "passing",
    ...overrides,
  };
}

async function renderRow(entry: EnvironmentPullRequestEntry) {
  return renderUi(
    <PullRequestRow
      entry={entry}
      selected={false}
      showProjectTitle
      showProvider={false}
      onSelect={() => {}}
      hostActions={new Set()}
      onActed={() => {}}
    />,
  );
}

it("says what an open pull request is waiting on", async () => {
  const failing = await renderRow(pullRequest({ checksState: "failing" }));
  await expect.element(failing.getByText("Checks failing")).toBeVisible();
  await failing.unmount();

  const conflicting = await renderRow(pullRequest({ mergeability: "conflicting" }));
  await expect.element(conflicting.getByText("Conflicts with the base branch")).toBeVisible();
  await conflicting.unmount();

  const review = await renderRow(pullRequest({ viewerReviewRequested: true }));
  await expect.element(review.getByText("Review requested")).toBeVisible();
  await review.unmount();

  const ready = await renderRow(pullRequest());
  await expect.element(ready.getByText("Ready to merge")).toBeVisible();
});

it("leaves a merged pull request without a waiting status", async () => {
  const screen = await renderRow(pullRequest({ state: "merged" }));
  expect(screen.container.querySelector("[data-testid='pull-request-waiting-on']")).toBeNull();
});
