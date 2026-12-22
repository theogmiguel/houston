import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { FULL_ROW_SETTINGS } from "../../../test/classicRowLayout";
import { render } from "../../../test/render";
import { sidebarProviderEntriesAtom } from "../sidebar/sidebarProviderEntries";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarRowLayoutDialog } from "./SidebarRowLayoutDialog";

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) =>
    atom === sidebarProviderEntriesAtom ? new Map() : []) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "env-1") as never,
  usePrimaryEnvironment: (() => ({ label: "This computer" })) as never,
  useEnvironmentMachines: (() => new Map()) as never,
}));

vi.mock(import("../../hooks/useSupportsMultiplePullRequests"), () => ({
  useSupportsMultiplePullRequests: () => false,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProject: (() => null) as never,
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
}));

vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: (() => ({
    persistence: {
      getClientSettings: async () => null,
      setClientSettings: async () => undefined,
    },
  })) as never,
}));

function open(settings: typeof DEFAULT_CLIENT_SETTINGS = FULL_ROW_SETTINGS) {
  __setClientSettingsForTests(settings);
  return render(
    <TooltipProvider delay={0}>
      <SidebarRowLayoutDialog open onOpenChange={() => {}} />
    </TooltipProvider>,
  );
}

const chip = (key: string) => document.querySelector<HTMLElement>(`[data-layout-key="${key}"]`)!;
const lane = (line: string) => document.querySelector<HTMLElement>(`[data-layout-line="${line}"]`)!;
const laneKeys = (line: string) =>
  [...lane(line).querySelectorAll<HTMLElement>("[data-layout-key]")].map(
    (element) => element.dataset.layoutKey,
  );
/** A pointer drag from `from` to the middle of `to`, the way dnd-kit's PointerSensor reads one. */
async function drag(from: HTMLElement, to: HTMLElement) {
  const start = from.getBoundingClientRect();
  const end = to.getBoundingClientRect();
  const point = (x: number, y: number) => ({
    bubbles: true,
    cancelable: true,
    pointerId: 7,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
  });
  const x0 = start.left + start.width / 2;
  const y0 = start.top + start.height / 2;
  from.dispatchEvent(new PointerEvent("pointerdown", point(x0, y0)));
  for (const [x, y] of [
    [x0 + 8, y0],
    [end.left + end.width / 2, end.top + end.height / 2],
  ] as const) {
    document.documentElement.dispatchEvent(new PointerEvent("pointermove", point(x, y)));
  }
  await vi.waitFor(() => expect(to.querySelector("[data-layout-insert]")).not.toBeNull());
  document.documentElement.dispatchEvent(
    new PointerEvent("pointerup", point(end.left + end.width / 2, end.top + end.height / 2)),
  );
}

const stored = () => getClientSettings().sidebarRowLayout;

beforeEach(() => __setClientSettingsForTests(FULL_ROW_SETTINGS));

describe("sidebar row layout editor", () => {
  it("previews the layout with the real thread cards", async () => {
    await using _screen = await open();
    await expect.element(page.getByText("Sidebar thread rows")).toBeVisible();
    expect(document.querySelectorAll("[data-sidebar-row-preview] [data-thread-row]").length).toBe(
      8,
    );
    expect(laneKeys("top")).toEqual(["projectName", "spacer-0", "time"]);
    expect(laneKeys("hidden")).toEqual(["issues"]);
  });

  it("moves an item to another lane when it is dragged there", async () => {
    await using _screen = await open();
    await drag(chip("tags"), lane("top"));
    await vi.waitFor(() => expect(stored().top).toContain("tags"));
    expect(stored().bottom).not.toContain("tags");
    expect(
      document.querySelector(
        '[data-sidebar-row-preview] [data-thread-line="top"] [data-thread-tag]',
      ),
    ).not.toBeNull();
  });

  it("moves a focused item with the arrow keys and hides it into the Hidden lane", async () => {
    await using _screen = await open();
    chip("tags").focus();
    await userEvent.keyboard("{ArrowUp}");
    await vi.waitFor(() => expect(stored().middle).toContain("tags"));
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    await vi.waitFor(() => expect(stored().hidden).toContain("tags"));
  });

  it("moves an item from its menu, and refuses to hide the title", async () => {
    await using _screen = await open();
    await userEvent.click(page.getByRole("button", { name: "Options for Branch and worktree" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Move to Top" }));
    await vi.waitFor(() => expect(stored().top).toContain("branch:wide"));

    await userEvent.click(page.getByRole("button", { name: "Options for Thread title" }));
    await expect
      .element(page.getByRole("menuitem", { name: "Move to Hidden" }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("adds a spacer and removes it again", async () => {
    await using _screen = await open();
    await userEvent.click(page.getByRole("button", { name: "Spacer", exact: true }));
    await vi.waitFor(() =>
      expect(laneKeys("bottom").filter((key) => key?.startsWith("spacer"))).toHaveLength(2),
    );
    const added = laneKeys("bottom")
      .filter((key) => key?.startsWith("spacer"))
      .at(-1)!;
    chip(added).focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await userEvent.click(page.getByRole("menuitem", { name: "Remove spacer" }));
    await vi.waitFor(() =>
      expect(laneKeys("bottom").filter((key) => key?.startsWith("spacer"))).toHaveLength(1),
    );
    expect(added).toMatch(/^spacer-/);
  });

  it("gives a chevron only to chips that have forms", async () => {
    await using _screen = await open();
    for (const name of ["Thread title", "Project name", "Branch and worktree", "Environment"]) {
      await expect.element(page.getByRole("button", { name: `Options for ${name}` })).toBeVisible();
    }
    expect(document.querySelectorAll('button[aria-label^="Options for"]')).toHaveLength(4);
    expect(chip("tags").parentElement!.querySelector("svg.lucide-chevron-down")).toBeNull();
    const spacer = chip("spacer-0").parentElement!;
    expect(spacer.textContent).toBe("space");
    expect(spacer.querySelector("svg, button")).toBeNull();
  });

  it("moves a chip without forms from its context menu", async () => {
    await using _screen = await open();
    chip("tags").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Move to Top" }));
    await vi.waitFor(() => expect(stored().top).toContain("tags"));
  });

  it("opens the context menu from the keyboard on a chip without forms", async () => {
    await using _screen = await open();
    chip("tags").focus();
    await userEvent.keyboard("{ContextMenu}");
    await userEvent.click(page.getByRole("menuitem", { name: "Move to Middle" }));
    await vi.waitFor(() => expect(stored().middle).toContain("tags"));
  });

  it("offers Move to inside the form menu and from a form chip's context menu", async () => {
    await using _screen = await open();
    chip("title").focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect
      .element(page.getByRole("menuitemradio", { name: "Wrap to two lines" }))
      .toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Move to Top" })).toBeVisible();
  });

  it("changes the form of an item from its menu", async () => {
    await using _screen = await open();
    await userEvent.click(page.getByRole("button", { name: "Options for Thread title" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Wrap to two lines" }));
    await vi.waitFor(() => expect(stored().middle).toEqual(["title:wrap"]));
  });

  it("switches the row height between Same height and Fit each thread", async () => {
    await using _screen = await open(DEFAULT_CLIENT_SETTINGS);
    await userEvent.click(page.getByRole("radio", { name: "Same height" }));
    await vi.waitFor(() => expect(stored().keep).toEqual(["middle", "bottom"]));
    await userEvent.click(page.getByRole("radio", { name: "Fit each thread" }));
    await vi.waitFor(() => expect(stored()).toEqual({}));
  });

  it("resets to the default layout and clears the retired row settings", async () => {
    await using _screen = await open({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowShowBranch: false,
      sidebarRowLayout: { top: ["time"], middle: ["title"], bottom: ["branch"], hidden: [] },
    });
    await userEvent.click(page.getByRole("button", { name: "Reset" }));
    await vi.waitFor(() => expect(stored()).toEqual({}));
    expect(getClientSettings().sidebarRowShowBranch).toBe(true);
  });

  it("shows an item the retired setting hid in the Hidden lane, and saves explicitly", async () => {
    await using _screen = await open({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowShowBranch: false });
    expect(laneKeys("hidden")).toContain("branch");
    await userEvent.click(page.getByRole("radio", { name: "Same height" }));
    await vi.waitFor(() => expect(stored().hidden).toContain("branch:wide"));
    expect(getClientSettings().sidebarRowShowBranch).toBe(true);
  });
});
