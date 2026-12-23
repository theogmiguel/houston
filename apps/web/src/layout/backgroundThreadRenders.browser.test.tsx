import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import {
  EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  ThreadId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import { Profiler, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../test/render";
import { useLauncherProjects } from "../components/chat/useLauncherProjects";
import { toastManager } from "../components/ui/toast";
import { useAutoCloseOnMergeToast } from "../hooks/useAutoCloseOnMergeToast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useCloseTabsOfClosedThreads } from "./closedThreadTabs";
import { LayoutOnboarding } from "./LayoutOnboarding";
import { LayoutOverview } from "./LayoutOverview";
import { findLayoutChatForThread } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import { useLayoutTabLabel } from "./useLayoutTabLabel";

const harness = vi.hoisted(() => ({
  publish: (_snapshot: unknown) => {},
}));

// The real shell atoms over a snapshot the test publishes, in place of a server connection.
vi.mock(import("../state/threads"), async (original) => {
  const [actual, { Atom }, { createEnvironmentThreadShellAtoms }] = await Promise.all([
    original(),
    import("effect/reactivity"),
    import("@houston-app/client-runtime/state/threads"),
  ]);
  const snapshotAtom = Atom.make<OrchestrationV2ShellSnapshot | null>(null).pipe(Atom.keepAlive);
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([["env-1", { enabled: true }]]),
  });
  harness.publish = (snapshot) =>
    appAtomRegistry.set(snapshotAtom, snapshot as OrchestrationV2ShellSnapshot);
  return {
    ...actual,
    environmentThreadShells: createEnvironmentThreadShellAtoms({
      catalogValueAtom: catalogValueAtom as never,
      snapshotAtom: () => snapshotAtom,
      hiddenThreadTagsAtom: () => Atom.make(null),
    }),
  };
});

vi.mock(import("../state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return { ...(await original()), allEnvironmentShellsBootstrappedAtom: Atom.make(true) };
});

const environmentId = EnvironmentId.make("env-1");
const openId = ThreadId.make("thread-open");
const otherId = ThreadId.make("thread-other");
const openRef = scopeThreadRef(environmentId, openId);
const at = DateTime.makeUnsafe("2026-03-18T09:00:00.000Z");

function shell(id: ThreadId, patch: Partial<OrchestrationV2ThreadShell> = {}) {
  return {
    id,
    projectId: "project-1",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: "run-1",
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: at,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: at,
    deletedAt: null,
    ...patch,
  } as unknown as OrchestrationV2ThreadShell;
}

let threads: ReadonlyArray<OrchestrationV2ThreadShell> = [];

function update(id: ThreadId, patch: Partial<OrchestrationV2ThreadShell>) {
  threads = threads.map((thread) => (thread.id === id ? { ...thread, ...patch } : thread));
  harness.publish({ threads, projects: [], archivedThreads: [] });
}

/** What the server changes several times a second while a run streams. */
function streamTick(id: ThreadId, tick: number) {
  update(id, {
    itemCount: 1 + tick,
    visibleItemCount: 1 + tick,
    updatedAt: DateTime.makeUnsafe(Date.parse("2026-03-18T09:00:00.000Z") + tick * 1000),
  });
}

/** Mounts `children` and returns how many times React has committed them since. */
async function mountCounting(children: ReactNode) {
  let commits = 0;
  const screen = await render(
    <RegistryContext value={appAtomRegistry}>
      <Profiler id="probe" onRender={() => (commits += 1)}>
        {children}
      </Profiler>
    </RegistryContext>,
  );
  commits = 0;
  return { screen, commits: () => commits };
}

function LayoutHostSubscriptions() {
  useCloseTabsOfClosedThreads();
  useAutoCloseOnMergeToast();
  const tabLabel = useLayoutTabLabel();
  const tab = useLayoutStore(
    (state) => findLayoutChatForThread(state.layout, openRef)?.tab ?? null,
  );
  return <span data-title="">{tab === null ? "closed" : tabLabel(tab).title}</span>;
}

function LauncherOrder() {
  useLauncherProjects(null);
  return null;
}

function ChatTabLauncherState() {
  useLauncherProjects(null, { ordered: false });
  return null;
}

/** Two listed threads, with a chat tab for the open one only. */
function openSession(): Disposable {
  threads = [shell(openId), shell(otherId)];
  harness.publish({ threads, projects: [], archivedThreads: [] });
  useLayoutStore.getState().reset();
  useLayoutStore.getState().openTab({
    kind: "chat",
    target: { kind: "server", threadRef: openRef },
  });
  return { [Symbol.dispose]: () => useLayoutStore.getState().reset() };
}

describe("updates to a thread that is not on screen", () => {
  it("do not re-render the layout host, which still follows its own tabs' threads", async () => {
    using _session = openSession();
    const probe = await mountCounting(<LayoutHostSubscriptions />);
    await using screen = probe.screen;
    const title = () => screen.container.querySelector("[data-title]")?.textContent;

    await act(async () => update(otherId, { title: "Renamed elsewhere" }));
    expect(probe.commits()).toBe(0);

    update(openId, { title: "Renamed here" });
    await vi.waitFor(() => expect(title()).toBe("Renamed here"));

    update(openId, { settledOverride: "settled" });
    await vi.waitFor(() => expect(title()).toBe("closed"));
  });

  it("still announces a thread that auto-close closed on merge", async () => {
    using _session = openSession();
    using added = vi.spyOn(toastManager, "add");
    const probe = await mountCounting(<LayoutHostSubscriptions />);
    await using _screen = probe.screen;

    await act(async () =>
      update(otherId, {
        settledOverride: "settled",
        pullRequests: [
          {
            number: 7,
            repository: "acme/notes",
            host: "github.com",
            snapshot: { state: "merged" },
          },
        ] as never,
      }),
    );
    await vi.waitFor(() =>
      expect(added).toHaveBeenCalledWith(expect.objectContaining({ title: `Closed “${otherId}”` })),
    );
    expect(probe.commits()).toBe(0);
  });

  it("do not re-render the layout tour or the overview", async () => {
    using _session = openSession();
    const probe = await mountCounting(
      <>
        <LayoutOnboarding />
        <LayoutOverview />
      </>,
    );
    await using _screen = probe.screen;

    await act(async () => update(otherId, { title: "Renamed elsewhere" }));
    expect(probe.commits()).toBe(0);
  });

  it("do not re-order the launcher's projects while a run streams", async () => {
    using _session = openSession();
    update(otherId, { status: "running", activityRunStatus: "running" });
    const probe = await mountCounting(<LauncherOrder />);
    await using _screen = probe.screen;

    await act(async () => streamTick(otherId, 1));
    expect(probe.commits()).toBe(0);
  });

  it("do not reach a chat tab, which lists no projects", async () => {
    using _session = openSession();
    const probe = await mountCounting(<ChatTabLauncherState />);
    await using _screen = probe.screen;

    await act(async () => update(otherId, { title: "Renamed elsewhere" }));
    expect(probe.commits()).toBe(0);
  });
});
