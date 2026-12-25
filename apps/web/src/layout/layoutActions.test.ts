import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

const environmentId = EnvironmentId.make("local");
const parentRef = scopeThreadRef(environmentId, ThreadId.make("parent"));
const subagentRef = scopeThreadRef(environmentId, ThreadId.make("subagent"));

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readThreadLineage: ((ref: typeof subagentRef) =>
    ref.threadId === subagentRef.threadId
      ? { parentThreadId: parentRef.threadId, relationshipToParent: "subagent" }
      : null) as never,
}));

const confirmTerminalClose = vi.hoisted(() =>
  vi.fn<(labels: readonly string[]) => Promise<boolean>>(),
);
vi.mock(import("../lib/terminalCloseConfirm"), () => ({
  confirmTerminalClose: confirmTerminalClose as never,
  isTerminalCloseConfirmPending: () => false,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

const toastAdd = vi.hoisted(() => vi.fn());
vi.mock(import("../components/ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: toastAdd } };
});

import { useClosedViewStore } from "../closedViewStore";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import {
  closeLayoutTabByUser,
  closeLayoutTabsByUser,
  closeOtherLayoutTabsByUser,
  createLayoutNewTabContent,
  registerLayoutSurfaceCloser,
} from "./layoutActions";
import {
  THREAD_TERMINAL_SURFACE_ID,
  createLayoutState,
  findLayoutTab,
  isBlankLayoutWorkspace,
  selectFocusedTab,
  type LayoutTabContent,
} from "./layoutModel";
import {
  runInNewLayoutTab,
  subscribeLayoutThreadsClosedByUser,
  useLayoutStore,
} from "./layoutStore";

const parent: LayoutTabContent = { kind: "chat", target: { kind: "server", threadRef: parentRef } };
const subagent: LayoutTabContent = {
  kind: "chat",
  target: { kind: "server", threadRef: subagentRef },
};
const other: LayoutTabContent = {
  kind: "chat",
  target: { kind: "server", threadRef: scopeThreadRef(environmentId, ThreadId.make("other")) },
};

function setup(contents: ReadonlyArray<LayoutTabContent>) {
  const original = useLayoutStore.getState().layout;
  useLayoutStore.setState({ layout: createLayoutState() });
  for (const content of contents) {
    useLayoutStore.getState().openTab(content, { placement: "active-pane", position: "end" });
  }
  const closed: unknown[] = [];
  const unsubscribe = subscribeLayoutThreadsClosedByUser((targets) => closed.push(...targets));
  return {
    closed,
    tabOf: (content: LayoutTabContent) =>
      findLayoutTab(useLayoutStore.getState().layout, (tab) => tab.content === content)?.tab,
    chats: () =>
      useLayoutStore
        .getState()
        .layout.workspaces.filter((workspace) => !isBlankLayoutWorkspace(workspace))
        .flatMap((workspace) => workspace.columns)
        .flatMap((column) => column.panes)
        .flatMap((pane) => pane.tabs.map((tab) => tab.content)),
    [Symbol.dispose]: () => {
      unsubscribe();
      useLayoutStore.setState({ layout: original });
    },
  };
}

describe("closeLayoutTabByUser", () => {
  it("returns a subagent's tab to its parent thread without closing or settling the parent", () => {
    using layout = setup([other, subagent]);
    const subagentTab = layout.tabOf(subagent)!;
    closeLayoutTabByUser(subagentTab.id);
    expect(selectFocusedTab(useLayoutStore.getState().layout)).toEqual({
      ...subagentTab,
      content: parent,
    });
    expect(layout.chats()).toEqual([other, parent]);
    expect(layout.closed).toEqual([]);
  });

  it("closes a subagent's tab onto the parent's own tab when the parent is already open", () => {
    using layout = setup([parent, other, subagent]);
    const parentTab = layout.tabOf(parent)!;
    closeLayoutTabByUser(layout.tabOf(subagent)!.id);
    expect(selectFocusedTab(useLayoutStore.getState().layout)?.id).toBe(parentTab.id);
    expect(layout.chats()).toEqual([parent, other]);
    expect(layout.closed).toEqual([]);
  });

  it("closes a subagent's tab outright when closing the others", async () => {
    using layout = setup([other, subagent]);
    await closeOtherLayoutTabsByUser(layout.tabOf(other)!.id);
    expect(layout.chats()).toEqual([other]);
  });

  it.each([{ contents: [subagent, other] }, { contents: [parent, subagent, other] }])(
    "closes a background subagent tab without opening or focusing its parent: $contents",
    ({ contents }) => {
      using layout = setup(contents);
      const focused = selectFocusedTab(useLayoutStore.getState().layout);
      closeLayoutTabByUser(layout.tabOf(subagent)!.id);
      expect(selectFocusedTab(useLayoutStore.getState().layout)).toBe(focused);
      expect(layout.chats()).toEqual(contents.filter((content) => content !== subagent));
    },
  );
});

describe("runInNewLayoutTab", () => {
  it("keeps a later new tab request when an earlier one settles", async () => {
    vi.useFakeTimers();
    try {
      let finishFirst = () => {};
      const first = runInNewLayoutTab(
        () => new Promise<void>((resolve) => (finishFirst = resolve)),
      );
      // The first route rendered and took its request.
      useLayoutStore.getState().clearNewTabRequest();
      void runInNewLayoutTab(() => new Promise<void>(() => {}));
      finishFirst();
      await first;
      vi.runAllTimers();
      expect(useLayoutStore.getState().newTabRequest).not.toBeNull();
    } finally {
      vi.useRealTimers();
      useLayoutStore.getState().clearNewTabRequest();
    }
  });
});

describe("closeLayoutTabByUser: surfaces", () => {
  const surface: LayoutTabContent = {
    kind: "surface",
    threadRef: scopeThreadRef(environmentId, ThreadId.make("owner")),
    surfaceId: "diff",
  };

  it("hands a surface tab to the registered closer, which closes its tab itself", () => {
    using layout = setup([other, surface]);
    const calls: unknown[] = [];
    const unregister = registerLayoutSurfaceCloser((threadRef, surfaceId, options) => {
      calls.push({ threadRef, surfaceId, options });
    });
    try {
      closeLayoutTabByUser(layout.tabOf(surface)!.id, { bulk: true });
    } finally {
      unregister();
    }
    expect(calls).toEqual([
      { threadRef: surface.threadRef, surfaceId: "diff", options: { bulk: true } },
    ]);
    expect(layout.chats()).toEqual([other, surface]);
  });

  it("closes a surface tab directly while no closer is registered", () => {
    using layout = setup([other, surface]);
    closeLayoutTabByUser(layout.tabOf(surface)!.id);
    expect(layout.chats()).toEqual([other]);
  });
});

describe("closeOtherLayoutTabsByUser: terminals", () => {
  const terminalThreadRef = scopeThreadRef(environmentId, ThreadId.make("terminal-owner"));
  const terminalTabs: LayoutTabContent[] = [
    { kind: "surface", threadRef: terminalThreadRef, surfaceId: THREAD_TERMINAL_SURFACE_ID },
    {
      kind: "surface",
      threadRef: scopeThreadRef(environmentId, ThreadId.make("terminal-owner-2")),
      surfaceId: THREAD_TERMINAL_SURFACE_ID,
    },
  ];
  const closedSurfaces: unknown[] = [];

  const withTerminals = () => {
    for (const content of terminalTabs) {
      if (content.kind !== "surface") continue;
      useTerminalUiStateStore
        .getState()
        .ensureTerminal(content.threadRef, "default", { open: true, active: true });
    }
    closedSurfaces.length = 0;
    const unregister = registerLayoutSurfaceCloser((threadRef, surfaceId, options) => {
      closedSurfaces.push({ threadRef, surfaceId, options });
    });
    return {
      [Symbol.dispose]: () => {
        unregister();
        for (const content of terminalTabs) {
          if (content.kind === "surface") {
            useTerminalUiStateStore.getState().clearTerminalUiState(content.threadRef);
          }
        }
      },
    };
  };

  it("asks once for every sibling terminal and closes them when confirmed", async () => {
    using _terminals = withTerminals();
    using layout = setup([other, ...terminalTabs]);
    confirmTerminalClose.mockReset().mockResolvedValue(true);

    await closeOtherLayoutTabsByUser(layout.tabOf(other)!.id);

    expect(confirmTerminalClose).toHaveBeenCalledOnce();
    expect(confirmTerminalClose.mock.calls[0]![0]).toHaveLength(2);
    expect(closedSurfaces).toHaveLength(2);
  });

  it("closes no sibling when the terminal confirmation is declined", async () => {
    using _terminals = withTerminals();
    using layout = setup([other, ...terminalTabs]);
    confirmTerminalClose.mockReset().mockResolvedValue(false);

    await closeOtherLayoutTabsByUser(layout.tabOf(other)!.id);

    expect(confirmTerminalClose).toHaveBeenCalledOnce();
    expect(closedSurfaces).toEqual([]);
    expect(layout.chats()).toEqual([other, ...terminalTabs]);
  });

  it("does not ask when no sibling runs a terminal", async () => {
    using _terminals = withTerminals();
    using layout = setup([other, subagent]);
    confirmTerminalClose.mockReset().mockResolvedValue(true);

    await closeOtherLayoutTabsByUser(layout.tabOf(other)!.id);

    expect(confirmTerminalClose).not.toHaveBeenCalled();
  });
});

describe("closeLayoutTabsByUser", () => {
  const third: LayoutTabContent = {
    kind: "chat",
    target: { kind: "server", threadRef: scopeThreadRef(environmentId, ThreadId.make("third")) },
  };

  it("closes the group in one update and remembers the active tab last, so it reopens first", async () => {
    using layout = setup([other, third, parent]);
    useClosedViewStore.setState({ entries: [] });
    const ids = [parent, other, third].map((content) => layout.tabOf(content)!.id);
    useLayoutStore.getState().focusTab(layout.tabOf(other)!.id);

    expect(await closeLayoutTabsByUser(ids)).toBe(true);

    const closed = useClosedViewStore.getState().entries.map((entry) => entry.threadRef.threadId);
    expect(closed[0]).toBe(ThreadId.make("other"));
    expect(closed).toHaveLength(3);
    useClosedViewStore.setState({ entries: [] });
  });

  it("closes only the named tabs and keeps the others", async () => {
    using layout = setup([other, third, parent]);
    await closeLayoutTabsByUser([layout.tabOf(other)!.id, layout.tabOf(third)!.id]);
    expect(layout.chats()).toEqual([parent]);
    useClosedViewStore.setState({ entries: [] });
  });

  it("asks once for the group's terminals and closes nothing when declined", async () => {
    const terminals: LayoutTabContent[] = [
      {
        kind: "surface",
        threadRef: scopeThreadRef(environmentId, ThreadId.make("t-1")),
        surfaceId: THREAD_TERMINAL_SURFACE_ID,
      },
      {
        kind: "surface",
        threadRef: scopeThreadRef(environmentId, ThreadId.make("t-2")),
        surfaceId: THREAD_TERMINAL_SURFACE_ID,
      },
    ];
    for (const content of terminals) {
      if (content.kind === "surface") {
        useTerminalUiStateStore
          .getState()
          .ensureTerminal(content.threadRef, "default", { open: true, active: true });
      }
    }
    const closedSurfaces: unknown[] = [];
    const unregister = registerLayoutSurfaceCloser((threadRef, surfaceId, options) => {
      closedSurfaces.push({ threadRef, surfaceId, options });
    });
    try {
      using layout = setup([other, ...terminals]);
      const ids = terminals.map((content) => layout.tabOf(content)!.id);
      confirmTerminalClose.mockReset().mockResolvedValue(false);
      expect(await closeLayoutTabsByUser(ids)).toBe(false);
      expect(confirmTerminalClose).toHaveBeenCalledOnce();
      expect(confirmTerminalClose.mock.calls[0]![0]).toHaveLength(2);
      expect(closedSurfaces).toEqual([]);

      confirmTerminalClose.mockReset().mockResolvedValue(true);
      expect(await closeLayoutTabsByUser(ids)).toBe(true);
      expect(confirmTerminalClose).toHaveBeenCalledOnce();
      expect(closedSurfaces).toHaveLength(2);
    } finally {
      unregister();
      for (const content of terminals) {
        if (content.kind === "surface") {
          useTerminalUiStateStore.getState().clearTerminalUiState(content.threadRef);
        }
      }
    }
  });
});

describe("closeLayoutTabByUser: reopening", () => {
  it("remembers a closed chat with its pane and position for the reopen shortcut", () => {
    using layout = setup([other, parent]);
    useClosedViewStore.setState({ entries: [] });
    const tab = layout.tabOf(parent)!;
    const location = findLayoutTab(
      useLayoutStore.getState().layout,
      (candidate) => candidate.id === tab.id,
    )!;
    closeLayoutTabByUser(tab.id);
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "chat", threadRef: parentRef, paneId: location.pane.id, index: location.tabIndex },
    ]);
    useClosedViewStore.setState({ entries: [] });
  });
});

describe("closeLayoutTabByUser: drafts", () => {
  const draftId = DraftId.make("draft-1");
  const draftRef = scopeThreadRef(environmentId, ThreadId.make("draft-thread"));
  const draftContent: LayoutTabContent = {
    kind: "chat",
    target: { kind: "draft", draftId },
  };
  const seedDraft = (prompt: string) => {
    useComposerDraftStore.setState({
      draftsByThreadKey: prompt.length === 0 ? {} : { [draftId]: { prompt } as never },
      draftThreadsByThreadKey: {
        [draftId]: {
          environmentId,
          projectId: "project-1",
          threadId: draftRef.threadId,
          logicalProjectKey: "local:project-1",
          createdAt: "2026-11-19T00:00:00.000Z",
          runtimeMode: "default",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          envMode: "local",
          startFromOrigin: false,
        } as never,
      },
    });
  };
  const clearDrafts = () =>
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });

  it("remembers a closed draft's id, keeps its text and offers to reopen it", () => {
    using _drafts = { [Symbol.dispose]: clearDrafts };
    using layout = setup([draftContent]);
    seedDraft("hello");
    toastAdd.mockClear();
    const tab = layout.tabOf(draftContent)!;

    closeLayoutTabByUser(tab.id);

    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "chat", draftId, threadRef: draftRef },
    ]);
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe("hello");
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Draft closed",
        actionProps: expect.objectContaining({ children: "Reopen" }),
      }),
    );
    useClosedViewStore.setState({ entries: [] });
  });

  it("closes an empty draft silently", () => {
    using _drafts = { [Symbol.dispose]: clearDrafts };
    using layout = setup([draftContent]);
    seedDraft("");
    toastAdd.mockClear();

    closeLayoutTabByUser(layout.tabOf(draftContent)!.id);

    expect(toastAdd).not.toHaveBeenCalled();
    expect(useClosedViewStore.getState().entries).toMatchObject([{ draftId }]);
    useClosedViewStore.setState({ entries: [] });
  });

  it("recovers a draft's id from the thread ref when the tab carries only that", () => {
    using _drafts = { [Symbol.dispose]: clearDrafts };
    const serverDraft: LayoutTabContent = {
      kind: "chat",
      target: { kind: "server", threadRef: draftRef },
    };
    using layout = setup([serverDraft]);
    seedDraft("hello");
    toastAdd.mockClear();

    closeLayoutTabByUser(layout.tabOf(serverDraft)!.id);

    expect(useClosedViewStore.getState().entries).toMatchObject([{ draftId, threadRef: draftRef }]);
    expect(toastAdd).toHaveBeenCalledOnce();
    useClosedViewStore.setState({ entries: [] });
  });
});

describe("createLayoutNewTabContent", () => {
  it("offers the surfaces of the thread the named pane shows, not the focused one", () => {
    using layout = setup([parent]);
    const parentPane = layout.tabOf(parent)!;
    useLayoutStore.getState().openTab(other, { placement: "new-column", position: "end" });
    const parentPaneId = findLayoutTab(
      useLayoutStore.getState().layout,
      (tab) => tab.id === parentPane.id,
    )!.pane.id;
    expect(createLayoutNewTabContent(parentPaneId)).toMatchObject({
      kind: "launcher",
      context: parent.target,
    });
    expect(createLayoutNewTabContent(null)).toMatchObject({
      kind: "launcher",
      context: other.target,
    });
  });

  it("creates a launcher with no context for a pane that does not exist", () => {
    using _layout = setup([parent]);
    expect(createLayoutNewTabContent("gone")).toMatchObject({ kind: "launcher", context: null });
  });
});
