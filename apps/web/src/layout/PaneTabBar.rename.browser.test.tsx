import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { buildLayout } from "./layoutFixtures";
import { type LayoutTab } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import { runLayoutTabMenuAction } from "./layoutTabMenu";
import { stopLayoutTabRename, useLayoutTabRenameStore } from "./layoutTabRename";
import { LayoutPaneTabBar, type LayoutTabLabel } from "./PaneTabBar";

const updateMetadata = vi.hoisted(() => vi.fn());
const canOperate = vi.hoisted(() => ({ value: true }));

vi.mock(import("../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() => updateMetadata) as never,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => canOperate.value,
}));

const label = (tab: LayoutTab): LayoutTabLabel => ({ title: `Title ${tab.id}` });

function Bar({ title }: { title?: string }) {
  const layout = useLayoutStore((state) => state.layout);
  const pane = layout.workspaces[0]!.columns[0]!.panes[0]!;
  return (
    <div style={{ width: 480, position: "relative" }}>
      <LayoutPaneTabBar
        paneId="w0c0p0"
        tabs={pane.tabs}
        activeTabId={pane.activeTabId}
        placement="pane"
        tabLabel={title === undefined ? label : () => ({ title })}
      />
    </div>
  );
}

async function setup(operable = true) {
  canOperate.value = operable;
  updateMetadata.mockReset();
  updateMetadata.mockResolvedValue({ _tag: "Success" });
  stopLayoutTabRename();
  useLayoutStore.getState().reset();
  useLayoutStore.getState().setLayoutFromServer(buildLayout([[[["a", "b"]]]]));
  const screen = await render(<Bar />, { router: false });
  const tab = (id: string) =>
    screen.container.querySelector<HTMLElement>(`[data-layout-pane-tab='${id}']`)!;
  const input = () => screen.container.querySelector<HTMLInputElement>("input[data-inline-edit]");
  return { screen, tab, input };
}

describe("renaming a thread from its tab", () => {
  it("edits the title in place on a double-click, selected, and saves the trimmed name on Enter", async () => {
    const { screen, tab, input } = await setup();
    await using _screen = screen;
    await userEvent.dblClick(tab("a"));
    await vi.waitFor(() => expect(input()).not.toBeNull());
    expect(input()!.value).toBe("Title a");
    await userEvent.keyboard("{Control>}a{/Control}  Fresh name  {Enter}");
    expect(updateMetadata).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { threadId: "a", title: "Fresh name" },
    });
    expect(input()).toBeNull();
    expect(useLayoutTabRenameStore.getState().tabId).toBeNull();
  });

  it("keeps the tab as wide as its title while renaming", async () => {
    const { screen, tab, input } = await setup();
    await using _screen = screen;
    await screen.rerender(
      <Bar title="A title long enough to outgrow a text field's default width" />,
    );
    const width = tab("a").getBoundingClientRect().width;
    runLayoutTabMenuAction("layout:rename", "a");
    await vi.waitFor(() => expect(input()).not.toBeNull());
    expect(tab("a").getBoundingClientRect().width).toBeGreaterThanOrEqual(width - 1);
  });

  it("keeps the old title and calls nothing on Escape", async () => {
    const { screen, tab, input } = await setup();
    await using _screen = screen;
    await userEvent.dblClick(tab("a"));
    await vi.waitFor(() => expect(input()).not.toBeNull());
    await userEvent.keyboard("Other{Escape}");
    expect(updateMetadata).not.toHaveBeenCalled();
    expect(input()).toBeNull();
    expect(tab("a").textContent).toContain("Title a");
  });

  it("saves when the field loses focus", async () => {
    const { screen, tab, input } = await setup();
    await using _screen = screen;
    await userEvent.dblClick(tab("a"));
    await vi.waitFor(() => expect(input()).not.toBeNull());
    await userEvent.keyboard("{Control>}a{/Control}Blurred");
    await userEvent.click(document.body);
    expect(updateMetadata).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { threadId: "a", title: "Blurred" },
    });
    expect(input()).toBeNull();
  });

  it("never saves a blank title, on Enter or on blur", async () => {
    const { screen, tab, input } = await setup();
    await using _screen = screen;
    await userEvent.dblClick(tab("a"));
    await vi.waitFor(() => expect(input()).not.toBeNull());
    await userEvent.keyboard("{Control>}a{/Control}   {Enter}");
    expect(updateMetadata).not.toHaveBeenCalled();
    expect(tab("a").textContent).toContain("Title a");

    await userEvent.dblClick(tab("b"));
    await vi.waitFor(() => expect(input()).not.toBeNull());
    await userEvent.keyboard("{Control>}a{/Control}   ");
    await userEvent.click(document.body);
    expect(updateMetadata).not.toHaveBeenCalled();
    expect(input()).toBeNull();
  });

  it("does not call the server when the title is unchanged", async () => {
    const { screen, tab, input } = await setup();
    await using _screen = screen;
    await userEvent.dblClick(tab("a"));
    await vi.waitFor(() => expect(input()).not.toBeNull());
    await userEvent.keyboard("{Enter}");
    expect(updateMetadata).not.toHaveBeenCalled();
  });

  it("starts from the tab's Rename menu action", async () => {
    const { screen, input } = await setup();
    await using _screen = screen;
    runLayoutTabMenuAction("layout:rename", "b");
    await vi.waitFor(() => expect(input()).not.toBeNull());
    expect(input()!.value).toBe("Title b");
    await userEvent.keyboard("{Control>}a{/Control}From menu{Enter}");
    expect(updateMetadata).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { threadId: "b", title: "From menu" },
    });
  });

  it("leaves a double-click as keep-only when the user cannot operate the thread", async () => {
    const { screen, tab, input } = await setup(false);
    await using _screen = screen;
    await userEvent.dblClick(tab("a"));
    expect(input()).toBeNull();
  });
});
