import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

const SURFACE_KINDS = [
  "diff",
  "files",
  "browser",
  "terminal",
  "pull-request",
  "pull-requests",
  "device",
  "side-chat",
] as const;

const harness = vi.hoisted(() => ({
  open: vi.fn(),
  profiles: [
    { id: "work", name: "Work" },
    { id: "home", name: "Home" },
  ] as ReadonlyArray<{ readonly id: string; readonly name: string }>,
  unavailable: new Set<string>(),
}));

vi.mock(import("../keybindings"), async (original) => ({
  ...(await original()),
  shortcutLabelForCommand: ((_: unknown, command: string | null) =>
    command === null ? null : "Ctrl+K") as never,
}));
vi.mock(import("../browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => ({ profiles: harness.profiles }) as never,
}));
vi.mock(import("./useThreadSurfaceOpeners"), () => ({
  useThreadSurfaceOpeners: () =>
    ({
      surfaces: Object.fromEntries(
        SURFACE_KINDS.map((kind) => [
          kind,
          harness.unavailable.has(kind)
            ? { available: false, reason: `${kind} is unavailable.` }
            : { available: true, reason: "" },
        ]),
      ),
      open: harness.open,
    }) as never,
}));

import { render } from "../../test/render";
import { buildLayout } from "./layoutFixtures";
import {
  createLayoutLauncherContent,
  isBlankLayoutWorkspace,
  selectFocusedTab,
} from "./layoutModel";
import { LauncherOpeners } from "./LauncherOpeners";
import { useLayoutStore } from "./layoutStore";

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("t1"));

const rows = (container: Element) =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-layout-launcher-row]"));
const labelOf = (row: Element) => row.querySelector("span:nth-child(2)")?.textContent?.trim();
const rowLabels = (container: Element) => rows(container).map(labelOf);
const row = (container: Element, label: string) =>
  rows(container).find((candidate) => labelOf(candidate) === label);

const resetHarness = () => {
  harness.open.mockClear();
  harness.profiles = [
    { id: "work", name: "Work" },
    { id: "home", name: "Home" },
  ];
  harness.unavailable.clear();
  useLayoutStore.getState().setLayoutFromServer(buildLayout([[]]));
};

const openers = (withThread = true) =>
  render(<LauncherOpeners threadRef={withThread ? threadRef : null} tabId={null} />);

describe("LauncherOpeners", () => {
  it("offers the thread's surfaces, then the pages", async () => {
    resetHarness();
    await using screen = await openers();
    expect(rowLabels(screen.container)).toEqual([
      "Changes",
      "Files",
      "Terminal",
      "Browser in Work",
      "Browser in Home",
      "Pull request",
      "Device",
      "Side chat",
      "Pull requests",
      "Issues",
      "Tasks",
    ]);
    expect(screen.container.textContent).toContain("Open beside this thread");
  });

  it("offers the linked pull requests when the thread's own is not there to open", async () => {
    resetHarness();
    harness.unavailable.add("pull-request");
    await using screen = await openers();
    expect(rowLabels(screen.container)).toContain("Linked pull requests");
    expect(rowLabels(screen.container)).not.toContain("Pull request");
  });

  it("offers only pages without a thread", async () => {
    resetHarness();
    await using screen = await openers(false);
    expect(rowLabels(screen.container)).toEqual(["Pull requests", "Issues", "Tasks"]);
    expect(screen.container.textContent).not.toContain("Open beside this thread");
  });

  it("puts the two lists side by side, and one under the other when narrow", async () => {
    resetHarness();
    for (const [width, sideBySide] of [
      [672, true],
      [360, false],
    ] as const) {
      await using screen = await render(
        <div style={{ width }}>
          <LauncherOpeners threadRef={threadRef} tabId={null} />
        </div>,
      );
      const [beside, pages] = screen.container.querySelectorAll('[role="list"]');
      expect(pages!.getBoundingClientRect().left > beside!.getBoundingClientRect().left).toBe(
        sideBySide,
      );
    }
  });

  it("draws every row at one height, with or without a shortcut", async () => {
    resetHarness();
    await using screen = await openers();
    const heights = new Set(
      rows(screen.container).map((element) => Math.round(element.getBoundingClientRect().height)),
    );
    expect([...heights]).toEqual([32]);
  });

  it("shows just Browser when there is one profile", async () => {
    resetHarness();
    harness.profiles = [{ id: "work", name: "Work" }];
    await using screen = await openers();
    expect(rowLabels(screen.container)).toContain("Browser");
    expect(rowLabels(screen.container)).not.toContain("Browser in Work");
  });

  it("keeps the Pull requests page but hides pull-request surfaces a thread lacks", async () => {
    resetHarness();
    harness.unavailable.add("pull-request");
    harness.unavailable.add("pull-requests");
    await using screen = await openers();
    const labels = rowLabels(screen.container);
    expect(labels).not.toContain("Pull request");
    expect(labels).not.toContain("Linked pull requests");
    expect(labels).toContain("Pull requests");
  });

  it("drops the thread's heading when no surface is available", async () => {
    resetHarness();
    for (const kind of SURFACE_KINDS) harness.unavailable.add(kind);
    await using screen = await openers();
    expect(rowLabels(screen.container)).toEqual(["Pull requests", "Issues", "Tasks"]);
    expect(screen.container.textContent).not.toContain("Open beside this thread");
  });

  it("hides shortcuts at phone width", async () => {
    resetHarness();
    await page.viewport(390, 844);
    await using screen = await openers();
    const shortcuts = [...screen.container.querySelectorAll('[data-slot="kbd"]')];
    expect(shortcuts.length).toBeGreaterThan(0);
    for (const kbd of shortcuts) expect(getComputedStyle(kbd).display).toBe("none");
    await page.viewport(1280, 900);
  });

  it("names Device without describing it", async () => {
    resetHarness();
    await using screen = await openers();
    expect(row(screen.container, "Device")?.textContent).toBe("Device");
  });

  it("opens the chosen surface of its thread, in a browser profile when one is chosen", async () => {
    resetHarness();
    await using screen = await openers();
    row(screen.container, "Files")!.click();
    expect(harness.open).toHaveBeenLastCalledWith("files", undefined);
    row(screen.container, "Browser in Home")!.click();
    expect(harness.open).toHaveBeenLastCalledWith("browser", "home");
  });

  it("focuses the open tab of a page instead of opening a second one", async () => {
    resetHarness();
    useLayoutStore.getState().setLayoutFromServer(buildLayout([[[["a", "b"]]]]));
    useLayoutStore.getState().replaceTabContent("b", { kind: "tasks" });
    useLayoutStore.getState().focusTab("a");
    useLayoutStore.getState().replaceTabContent("a", createLayoutLauncherContent(null));
    await using screen = await render(<LauncherOpeners threadRef={null} tabId="a" />);
    row(screen.container, "Tasks")!.click();
    await vi.waitFor(() => {
      expect(selectFocusedTab(useLayoutStore.getState().layout)?.id).toBe("b");
    });
    const kinds = useLayoutStore
      .getState()
      .layout.workspaces.filter((workspace) => !isBlankLayoutWorkspace(workspace))
      .flatMap((workspace) =>
        workspace.columns.flatMap((column) =>
          column.panes.flatMap((pane) => pane.tabs.map((tab) => tab.content.kind)),
        ),
      );
    expect(kinds).toEqual(["tasks"]);
  });
});
