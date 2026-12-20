import { scopeThreadRef, scopedThreadKey } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock(import("../lib/terminalCloseConfirm"), () => ({
  confirmTerminalClose: async () => true,
  isTerminalCloseConfirmPending: () => false,
}));
// A desktop-sized window: a phone shows one pane, so there surfaces are always tabs of the chat's pane.
vi.mock(import("../mobile/usePhone"), async (original) => ({
  ...(await original()),
  isPhoneViewport: () => false,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

import { render } from "../../test/render";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { closeThreadSurface, registerSurfaceResourceServices } from "./closeThreadSurface";
import {
  HIDDEN_COMPANIONS_STORAGE_KEY,
  migratePersistedHiddenCompanions,
  useHiddenCompanionsStore,
} from "./hiddenCompanions";
import { useLayoutBehaviorStore } from "./layoutBehavior";
import { closeLayoutTabByUser, registerLayoutSurfaceCloser } from "./layoutActions";
import { buildLayout } from "./layoutFixtures";
import {
  findLayoutSurfaceTabs,
  findLayoutTab,
  THREAD_TERMINAL_SURFACE_ID,
  type LayoutState,
} from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import {
  holdLayoutSurfacePlacement,
  openLayoutSurfaceAt,
  useLayoutSurfaceSync,
} from "./surfaceSync";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("t1"));

function SyncHost() {
  useLayoutSurfaceSync();
  return null;
}

function seed(shape: string[][][][]) {
  useLayoutStore.getState().reset();
  useLayoutStore.getState().setLayoutFromServer(buildLayout(shape));
  useRightPanelStore.setState({ byThreadKey: {} });
  useTerminalUiStateStore.getState().clearTerminalUiState(threadRef);
  useHiddenCompanionsStore.setState({ byThreadKey: {} });
}

const layout = (): LayoutState => useLayoutStore.getState().layout;
const surfaceIds = () =>
  findLayoutSurfaceTabs(layout(), threadRef).flatMap(({ tab }) =>
    tab.content.kind === "surface" ? [tab.content.surfaceId] : [],
  );

describe("surfaceSync", () => {
  // Runs first: the adoption of surfaces left open happens once per page load.
  it("turns surfaces that were open before the layout showed tabs into tabs", async () => {
    seed([[[["t1"]]]]);
    useRightPanelStore.getState().open(threadRef, "diff");
    useTerminalUiStateStore.getState().setTerminalOpen(threadRef, true);
    expect(surfaceIds()).toEqual([]);

    await using _host = await render(<SyncHost />);

    await vi.waitFor(() => {
      expect(surfaceIds()).toContain("diff");
      expect(surfaceIds()).toContain(THREAD_TERMINAL_SURFACE_ID);
    });
    expect(findLayoutTab(layout(), (tab) => tab.id === "t1")).not.toBeNull();
  });

  it("opens a surface as a tab beside its chat tab", async () => {
    seed([[[["t1"]]]]);
    await using _host = await render(<SyncHost />);

    useRightPanelStore.getState().open(threadRef, "diff");

    await vi.waitFor(() => expect(surfaceIds()).toEqual(["diff"]));
    expect(findLayoutTab(layout(), (tab) => tab.id === "t1")).not.toBeNull();
  });

  it("opens a surface in a stacked pane beside the pane it was dropped on", async () => {
    seed([[[["t1", "t2"]]]]);
    await using _host = await render(<SyncHost />);
    const chat = findLayoutTab(layout(), (tab) => tab.id === "t1")!;

    openLayoutSurfaceAt(
      threadRef,
      { kind: "split", paneId: chat.pane.id, side: "down", exact: true },
      () => useRightPanelStore.getState().open(threadRef, "diff"),
    );

    await vi.waitFor(() => expect(surfaceIds()).toEqual(["diff"]));
    const surface = findLayoutSurfaceTabs(layout(), threadRef)[0]!;
    expect(surface.pane.id).not.toBe(chat.pane.id);
    expect(surface.column.id).toBe(chat.column.id);
    expect(layout().workspaces[0]!.columns).toHaveLength(1);
  });

  it("places a slow open where it was asked, however long it takes and whatever opens meanwhile", async () => {
    vi.useFakeTimers();
    try {
      seed([[[["t1"]], [["t2"]]]]);
      await using _host = await render(<SyncHost />);
      const chat = findLayoutTab(layout(), (tab) => tab.id === "t1")!;
      const target = findLayoutTab(layout(), (tab) => tab.id === "t2")!;

      // A browser open starts here and adds its surface only once the server answers.
      const place = openLayoutSurfaceAt(
        threadRef,
        { kind: "pane", paneId: target.pane.id },
        () => holdLayoutSurfacePlacement(threadRef),
      );
      // Another open of the thread runs, with its own place, before the slow one finishes.
      openLayoutSurfaceAt(threadRef, { kind: "beside" }, () =>
        useRightPanelStore.getState().open(threadRef, "files"),
      );
      expect(surfaceIds()).toEqual(["files"]);
      const files = findLayoutSurfaceTabs(layout(), threadRef)[0]!;
      expect(files.pane.id).not.toBe(target.pane.id);

      await vi.advanceTimersByTimeAsync(60_000);
      place(() => useRightPanelStore.getState().open(threadRef, "diff"));

      const diff = findLayoutSurfaceTabs(layout(), threadRef).find(
        ({ tab }) => tab.content.kind === "surface" && tab.content.surfaceId === "diff",
      )!;
      expect(diff.pane.id).toBe(target.pane.id);
      expect(diff.pane.id).not.toBe(chat.pane.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no placement behind for an open that adds nothing", async () => {
    seed([[[["t1"]], [["t2"]]]]);
    await using _host = await render(<SyncHost />);
    const target = findLayoutTab(layout(), (tab) => tab.id === "t2")!;

    openLayoutSurfaceAt(threadRef, { kind: "pane", paneId: target.pane.id }, () => undefined);
    useRightPanelStore.getState().open(threadRef, "diff");

    const diff = findLayoutSurfaceTabs(layout(), threadRef)[0]!;
    expect(diff.pane.id).not.toBe(target.pane.id);
  });

  it("keeps a surface tab when its chat tab closes", async () => {
    seed([[[["t1", "t2"]]]]);
    await using _host = await render(<SyncHost />);
    useRightPanelStore.getState().open(threadRef, "diff");
    await vi.waitFor(() => expect(surfaceIds()).toEqual(["diff"]));

    useLayoutStore.getState().closeTab("t1");

    expect(findLayoutTab(layout(), (tab) => tab.id === "t1")).toBeNull();
    expect(surfaceIds()).toEqual(["diff"]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).isOpen,
    ).toBe(true);
  });

  it("ends the terminal's sessions when its tab closes", async () => {
    seed([[[["t1"]]]]);
    const closeTerminalSession = vi.fn();
    using _services = {
      [Symbol.dispose]: registerSurfaceResourceServices({
        closeTerminalSession,
        releaseSurface: vi.fn(),
      }),
    };
    using _closer = { [Symbol.dispose]: registerLayoutSurfaceCloser(closeThreadSurface) };
    await using _host = await render(<SyncHost />);
    useTerminalUiStateStore
      .getState()
      .ensureTerminal(threadRef, "default", { open: true, active: true });
    await vi.waitFor(() => expect(surfaceIds()).toEqual([THREAD_TERMINAL_SURFACE_ID]));
    const terminalTab = findLayoutSurfaceTabs(layout(), threadRef)[0]!.tab;

    closeLayoutTabByUser(terminalTab.id);

    await vi.waitFor(() => expect(surfaceIds()).toEqual([]));
    expect(closeTerminalSession).toHaveBeenCalledWith(threadRef, "default");
  });

  it("keeps one tab per surface when the store opens it again", async () => {
    seed([[[["t1"]]]]);
    await using _host = await render(<SyncHost />);
    useRightPanelStore.getState().open(threadRef, "diff");
    await vi.waitFor(() => expect(surfaceIds()).toEqual(["diff"]));

    useRightPanelStore.getState().open(threadRef, "diff");
    useRightPanelStore.getState().open(threadRef, "files");

    await vi.waitFor(() => expect(surfaceIds().toSorted()).toEqual(["diff", "files"]));
  });

  it("points a folder's tab at the file that replaced it", async () => {
    seed([[[["t1"]]]]);
    await using _host = await render(<SyncHost />);
    useRightPanelStore.getState().open(threadRef, "files");
    await vi.waitFor(() => expect(surfaceIds()).toEqual(["files"]));
    const tabId = findLayoutSurfaceTabs(layout(), threadRef)[0]!.tab.id;

    useRightPanelStore.getState().navigateFolder(threadRef, "files", "src/a.ts", "src");

    await vi.waitFor(() => expect(surfaceIds()).toHaveLength(1));
    expect(surfaceIds()[0]).not.toBe("files");
    expect(findLayoutSurfaceTabs(layout(), threadRef)[0]!.tab.id).toBe(tabId);
  });

  describe("companions follow their thread's chat", () => {
    const refOf = (id: string) => scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(id));
    const surfacesOf = (id: string) =>
      findLayoutSurfaceTabs(layout(), refOf(id)).flatMap(({ tab }) =>
        tab.content.kind === "surface" ? [tab.content.surfaceId] : [],
      );
    const panelOf = (id: string) =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refOf(id));
    const terminalOpen = (id: string) =>
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey[scopedThreadKey(refOf(id))]
        ?.terminalOpen === true;
    const focus = (tabId: string) => useLayoutStore.getState().focusTab(tabId);
    const tabOf = (id: string, surfaceId: string) =>
      findLayoutSurfaceTabs(layout(), refOf(id)).find(
        ({ tab }) => tab.content.kind === "surface" && tab.content.surfaceId === surfaceId,
      )!;

    async function openDiff(id: string) {
      useRightPanelStore.getState().open(refOf(id), "diff");
      await vi.waitFor(() => expect(surfacesOf(id)).toEqual(["diff"]));
    }

    /** Chats t1 and t2 as tabs of one pane, each with a diff open, t1 showing. */
    async function twoChatsEachWithADiff() {
      seed([[[["t1", "t2"]]]]);
      const host = await render(<SyncHost />);
      await openDiff("t1");
      focus("t2");
      await openDiff("t2");
      focus("t1");
      return host;
    }

    it("hides the previous chat's side pane and shows the next one's when its tab is focused", async () => {
      await using _host = await twoChatsEachWithADiff();

      focus("t2");

      expect(surfacesOf("t1")).toEqual([]);
      expect(surfacesOf("t2")).toEqual(["diff"]);
      expect(panelOf("t1").isOpen).toBe(false);
      expect(panelOf("t1").surfaces).toHaveLength(1);
    });

    it("follows the terminal below the chat too", async () => {
      seed([[[["t1", "t2"]]]]);
      await using _host = await render(<SyncHost />);
      useTerminalUiStateStore
        .getState()
        .ensureTerminal(refOf("t1"), "default", { open: true, active: true });
      await vi.waitFor(() => expect(surfacesOf("t1")).toEqual([THREAD_TERMINAL_SURFACE_ID]));
      focus("t1");

      focus("t2");

      expect(surfacesOf("t1")).toEqual([]);
      expect(terminalOpen("t1")).toBe(false);
      expect(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey[scopedThreadKey(refOf("t1"))]
          ?.terminalIds,
      ).toEqual(["default"]);

      focus("t1");

      expect(surfacesOf("t1")).toEqual([THREAD_TERMINAL_SURFACE_ID]);
      expect(terminalOpen("t1")).toBe(true);
    });

    it("removes the side pane when the next chat has none and restores it at its size on return", async () => {
      seed([[[["t1", "t2"]]]]);
      await using _host = await render(<SyncHost />);
      openLayoutSurfaceAt(refOf("t1"), { kind: "beside" }, () =>
        useRightPanelStore.getState().open(refOf("t1"), "diff"),
      );
      await vi.waitFor(() => expect(surfacesOf("t1")).toEqual(["diff"]));
      focus("t1");
      const widths = layout().workspaces[0]!.columns.map((column) => column.width);
      expect(widths).toHaveLength(2);

      focus("t2");

      expect(layout().workspaces[0]!.columns).toHaveLength(1);

      focus("t1");

      expect(surfacesOf("t1")).toEqual(["diff"]);
      const restored = layout().workspaces[0]!.columns.map((column) => column.width);
      expect(restored).toHaveLength(2);
      // Measuring a pane's share and applying it again agree to within a percent.
      restored.forEach((width, index) =>
        expect(Math.abs(width - widths[index]!)).toBeLessThan(0.02),
      );
    });

    it("hides nothing while both chats are on screen", async () => {
      seed([[[["t1"]], [["t2"]]]]);
      await using _host = await render(<SyncHost />);
      await openDiff("t1");

      focus("t2");
      focus("t1");

      expect(surfacesOf("t1")).toEqual(["diff"]);
      expect(panelOf("t1").isOpen).toBe(true);
    });

    it("shows a hidden side pane again when its chat comes back on screen beside the other", async () => {
      await using _host = await twoChatsEachWithADiff();
      expect(surfacesOf("t2")).toEqual([]);

      useLayoutStore
        .getState()
        .moveTab("t2", { kind: "column", workspaceId: layout().workspaces[0]!.id, index: 1 });

      expect(surfacesOf("t2")).toEqual(["diff"]);
      expect(surfacesOf("t1")).toEqual(["diff"]);
    });

    it("hides a side pane when its chat is covered by a chat moved in from another pane", async () => {
      await using _host = await twoChatsEachWithADiff();
      useLayoutStore
        .getState()
        .moveTab("t2", { kind: "column", workspaceId: layout().workspaces[0]!.id, index: 1 });
      expect(surfacesOf("t1")).toEqual(["diff"]);

      useLayoutStore.getState().moveTab("t2", {
        kind: "pane",
        paneId: findLayoutTab(layout(), (tab) => tab.id === "t1")!.pane.id,
      });

      expect(surfacesOf("t1")).toEqual([]);
      expect(surfacesOf("t2")).toEqual(["diff"]);
    });

    it("treats a surface tab in the chat's own pane as that chat still showing", async () => {
      const behavior = useLayoutBehaviorStore.getState().behavior;
      useLayoutBehaviorStore.setState({ behavior: { ...behavior, sidePanePlacement: "new-tab" } });
      try {
        seed([[[["t1", "t2"]]]]);
        await using _host = await render(<SyncHost />);
        await openDiff("t1");
        const diff = tabOf("t1", "diff");
        expect(diff.pane.id).toBe(findLayoutTab(layout(), (tab) => tab.id === "t1")!.pane.id);

        focus("t1");
        focus(diff.tab.id);
        expect(surfacesOf("t1")).toEqual(["diff"]);

        focus("t2");
        expect(surfacesOf("t1")).toEqual([]);
        await openDiff("t2");
        focus("t1");
        expect(surfacesOf("t1")).toEqual(["diff"]);
        expect(surfacesOf("t2")).toEqual([]);

        focus(tabOf("t1", "diff").tab.id);
        focus("t2");
        expect(surfacesOf("t1")).toEqual([]);
        expect(surfacesOf("t2")).toEqual(["diff"]);
      } finally {
        useLayoutBehaviorStore.setState({ behavior });
      }
    });

    it("leaves a side pane the user moved off its default place visible", async () => {
      seed([[[["t1", "t2"]]]]);
      await using _host = await render(<SyncHost />);
      await openDiff("t1");
      const chat = findLayoutTab(layout(), (tab) => tab.id === "t1")!;
      useLayoutStore
        .getState()
        .moveTab(tabOf("t1", "diff").tab.id, { kind: "split", paneId: chat.pane.id, side: "left" });
      focus("t1");

      focus("t2");

      expect(surfacesOf("t1")).toEqual(["diff"]);
      expect(panelOf("t1").isOpen).toBe(true);
    });

    /** Chats t1 and t2 in one pane; t1 has a diff beside it and its files moved to its left. */
    async function diffBesideAndFilesMovedAway() {
      seed([[[["t1", "t2"]]]]);
      const host = await render(<SyncHost />);
      await openDiff("t1");
      useRightPanelStore.getState().open(refOf("t1"), "files");
      await vi.waitFor(() => expect(surfacesOf("t1").toSorted()).toEqual(["diff", "files"]));
      const chat = findLayoutTab(layout(), (tab) => tab.id === "t1")!;
      useLayoutStore.getState().moveTab(tabOf("t1", "files").tab.id, {
        kind: "split",
        paneId: chat.pane.id,
        side: "left",
      });
      focus("t1");
      return host;
    }

    it("hides only the side-pane tabs still beside the chat when another was moved away", async () => {
      await using _host = await diffBesideAndFilesMovedAway();

      focus("t2");
      expect(surfacesOf("t1")).toEqual(["files"]);
      expect(panelOf("t1").isOpen).toBe(true);

      focus("t1");
      expect(surfacesOf("t1").toSorted()).toEqual(["diff", "files"]);
      const chat = findLayoutTab(layout(), (tab) => tab.id === "t1")!;
      const columns = chat.workspace.columns.map((column) => column.id);
      expect(columns.indexOf(tabOf("t1", "diff").column.id)).toBe(
        columns.indexOf(chat.column.id) + 1,
      );
      expect(columns.indexOf(tabOf("t1", "files").column.id)).toBe(
        columns.indexOf(chat.column.id) - 1,
      );
    });

    it("keeps the tabs it hid when the one left on screen is closed", async () => {
      await using _host = await diffBesideAndFilesMovedAway();
      focus("t2");

      useLayoutStore.getState().closeTab(tabOf("t1", "files").tab.id);
      focus("t1");

      expect(surfacesOf("t1")).toEqual(["diff"]);
    });

    it("shows a tab it hid as soon as the user opens that surface again", async () => {
      await using _host = await diffBesideAndFilesMovedAway();
      focus("t2");
      expect(surfacesOf("t1")).toEqual(["files"]);

      useRightPanelStore.getState().open(refOf("t1"), "diff");

      await vi.waitFor(() => expect(surfacesOf("t1").toSorted()).toEqual(["diff", "files"]));
    });

    it("hides nothing when the workspace changes", async () => {
      seed([[[["t1"]]], [[["t2"]]]]);
      await using _host = await render(<SyncHost />);
      await openDiff("t1");

      focus("t2");

      expect(layout().focusedWorkspaceId).toBe("w1");
      expect(surfacesOf("t1")).toEqual(["diff"]);
    });

    it("keeps a browser an agent opened for a hidden thread out of the layout until the thread returns", async () => {
      await using _host = await twoChatsEachWithADiff();
      focus("t2");
      expect(surfacesOf("t1")).toEqual([]);

      useRightPanelStore.getState().reconcileBrowserSurfaces(refOf("t1"), ["agent-tab"]);

      expect(surfacesOf("t1")).toEqual([]);
      focus("t1");
      expect(surfacesOf("t1").toSorted()).toEqual(["browser:agent-tab", "diff"]);
    });

    it("remembers what it hid across a reload", async () => {
      await using _host = await twoChatsEachWithADiff();
      focus("t2");
      expect(useHiddenCompanionsStore.getState().byThreadKey[scopedThreadKey(refOf("t1"))]).toEqual(
        {
          panel: true,
          terminal: false,
        },
      );

      const saved = window.localStorage.getItem(HIDDEN_COMPANIONS_STORAGE_KEY)!;
      useHiddenCompanionsStore.setState({ byThreadKey: {} });
      window.localStorage.setItem(HIDDEN_COMPANIONS_STORAGE_KEY, saved);
      await useHiddenCompanionsStore.persist.rehydrate();
      focus("t1");

      expect(surfacesOf("t1")).toEqual(["diff"]);
    });

    it("drops unreadable remembered entries", () => {
      expect(
        migratePersistedHiddenCompanions({
          byThreadKey: {
            ok: { panel: true, terminal: "yes" },
            none: { panel: false, terminal: false },
            junk: 3,
          },
        }),
      ).toEqual({ byThreadKey: { ok: { panel: true, terminal: false } } });
      expect(migratePersistedHiddenCompanions(null)).toEqual({ byThreadKey: {} });
    });
  });
});
