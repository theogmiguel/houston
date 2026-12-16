import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@houston-app/contracts";
import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { SidebarProjectFolderHeader } from "./SidebarProjectFolderHeader";

const environmentId = EnvironmentId.make("env-1");

const group: SidebarProjectSnapshot = {
  id: ProjectId.make("project-1"),
  environmentId,
  title: "Houston",
  workspaceRoot: "/repos/houston",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-09-07T00:00:00.000Z",
  updatedAt: "2026-09-07T00:00:00.000Z",
  projectKey: "env-1:/repos/houston",
  displayName: "Houston",
  groupedProjectCount: 1,
  environmentPresence: "local-only",
  allRemoteMembersAreDesktopLocal: false,
  allRemoteMembersAreWsl: false,
  memberProjects: [],
  memberProjectRefs: [],
  remoteEnvironmentLabels: [],
  pinned: false,
  archived: false,
};

it("turns the chevron and reveals its action on their motion roles", async () => {
  await using screen = await render(
    <ul>
      <SidebarProjectFolderHeader
        group={group}
        collapsed={false}
        hiddenThreads={[]}
        onToggle={() => {}}
        onNewThread={() => {}}
        onContextMenu={() => {}}
      />
    </ul>,
    { router: false },
  );

  const chevron = getComputedStyle(screen.container.querySelector("button > svg")!);
  expect(chevron.transitionProperty).toContain("transform");
  expect(chevron.transitionDuration).toBe("0.2s");
  expect(chevron.transitionTimingFunction).toBe("cubic-bezier(0.2, 0, 0, 1)");

  const reveal = [...screen.container.querySelectorAll<HTMLElement>("span")].find((span) =>
    span.className.includes("right-6"),
  );
  if (reveal === undefined) throw new Error("The folder header has no action reveal span.");
  const revealStyle = getComputedStyle(reveal);
  expect(revealStyle.transitionProperty).toBe("opacity");
  expect(revealStyle.transitionDuration).toBe("0.1s");
  expect(revealStyle.transitionTimingFunction).toBe("cubic-bezier(0.2, 0, 0, 1)");
});

it("only re-renders when a visited thread belongs to the folder", async () => {
  const initial = useUiStateStore.getState();
  using _store = {
    [Symbol.dispose]: () => useUiStateStore.setState(initial, true),
  };
  useUiStateStore.setState({ threadLastVisitedAtById: {} });
  const threadId = ThreadId.make("folder-thread");
  const hiddenThreads = [
    {
      id: threadId,
      environmentId,
      lastVisitedAt: null,
      runtime: null,
      latestRun: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      blockedOnThreadWait: false,
    } as EnvironmentThreadShell,
  ];
  const onRender = vi.fn();
  await using _screen = await render(
    <Profiler id="folder-header" onRender={onRender}>
      <ul>
        <SidebarProjectFolderHeader
          group={group}
          collapsed
          hiddenThreads={hiddenThreads}
          onToggle={() => {}}
          onNewThread={() => {}}
          onContextMenu={() => {}}
        />
      </ul>
    </Profiler>,
    { router: false },
  );
  const before = onRender.mock.calls.length;

  await act(() => {
    useUiStateStore
      .getState()
      .markThreadVisited("other-environment:other-thread", "2026-12-15T12:00:00.000Z");
  });
  expect(onRender).toHaveBeenCalledTimes(before);

  await act(() => {
    useUiStateStore
      .getState()
      .markThreadVisited(
        scopedThreadKey(scopeThreadRef(environmentId, threadId)),
        "2026-12-15T12:00:01.000Z",
      );
  });
  expect(onRender.mock.calls.length).toBeGreaterThan(before);
});
