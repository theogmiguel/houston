import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@houston-app/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { buildLayout } from "../layout/layoutFixtures";
import { useLayoutStore } from "../layout/layoutStore";
import {
  focusedThreadRef,
  installThreadFocusRecorder,
  useThreadFocusHistoryStore,
} from "./recentThreads";
import { ThreadSwitcher } from "./ThreadSwitcherOverlay";
import { installThreadSwitcher, useThreadSwitcherStore } from "./threadSwitcher";

const fake = vi.hoisted(() => ({
  archived: new Set<string>(),
  machines: false,
}));

const LOCAL = "local";
const REMOTE = "remote";

/** Threads named R… belong to a project on the remote machine. */
function shellOf(ref: ScopedThreadRef) {
  const environmentId = ref.threadId.startsWith("R") ? REMOTE : ref.environmentId;
  return {
    environmentId,
    id: ref.threadId,
    projectId: environmentId === REMOTE ? "remote-project" : "project",
    title: `Title of ${ref.threadId}`,
    archivedAt: fake.archived.has(ref.threadId) ? "2026-01-01T00:00:00.000Z" : null,
    deletedAt: null,
  };
}

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: ((ref: ScopedThreadRef) => shellOf(ref)) as never,
  useThreadShell: ((ref: ScopedThreadRef | null) => (ref ? shellOf(ref) : null)) as never,
}));

vi.mock(import("../hooks/useSidebarProjectGroups"), () => ({
  useSidebarProjectGroups: (() => {
    const member = (environmentId: string, id: string, environmentLabel: string) => ({
      environmentId,
      id,
      environmentLabel,
    });
    const group = (displayName: string, members: ReturnType<typeof member>[]) => ({
      displayName,
      memberProjects: members,
    });
    return fake.machines
      ? [
          group("Houston", [member(LOCAL, "project", "This machine")]),
          group("Billing", [member(REMOTE, "remote-project", "build-box")]),
        ]
      : [group("Houston", [member(LOCAL, "project", "This machine")])];
  }) as never,
}));

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { DEFAULT_RESOLVED_KEYBINDINGS } = await import("@houston-app/shared/keybindings");
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS) };
});

/** Rebinds the switcher's commands for one test and restores the defaults on dispose. */
async function rebindSwitcher(next: string, previous: string): Promise<Disposable> {
  const { compileResolvedKeybindingsConfig, DEFAULT_RESOLVED_KEYBINDINGS } =
    await import("@houston-app/shared/keybindings");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  const { primaryServerKeybindingsAtom: readOnlyAtom } = await import("../state/server");
  // The mocked atom above is a plain writable one; production types it read-only.
  const primaryServerKeybindingsAtom = readOnlyAtom as unknown as Atom.Writable<
    ResolvedKeybindingsConfig,
    ResolvedKeybindingsConfig
  >;
  const rebound = compileResolvedKeybindingsConfig([
    { key: next, command: "thread.switchRecent" },
    { key: previous, command: "thread.switchRecentPrevious" },
  ]);
  const others = DEFAULT_RESOLVED_KEYBINDINGS.filter(
    (rule) =>
      rule.command !== "thread.switchRecent" && rule.command !== "thread.switchRecentPrevious",
  );
  // An atom nobody mounts falls back to its default, so the registry holds it for the test.
  const unmount = appAtomRegistry.mount(primaryServerKeybindingsAtom);
  appAtomRegistry.set(primaryServerKeybindingsAtom, [...others, ...rebound]);
  return {
    [Symbol.dispose]: () => {
      appAtomRegistry.set(primaryServerKeybindingsAtom, DEFAULT_RESOLVED_KEYBINDINGS);
      unmount();
    },
  };
}

const CHAT_ROUTER = {
  state: {
    matches: [
      { routeId: "__root__", pathname: "/", params: {} },
      { routeId: "/_chat", pathname: "/", params: {} },
    ],
    location: { pathname: "/" },
  },
  navigate: vi.fn(async () => undefined),
} as unknown as AnyRouter;

function refOf(name: string): ScopedThreadRef {
  return scopeThreadRef(EnvironmentId.make(LOCAL), ThreadId.make(name));
}

function focusThread(name: string) {
  useLayoutStore.getState().focusChat({ kind: "server", threadRef: refOf(name) });
}

function currentThread(): string | undefined {
  return focusedThreadRef(useLayoutStore.getState().layout)?.threadId;
}

/** Threads opened one after another, the last being current: three tabs in three columns. */
function focusedInOrder(names: readonly string[]): Disposable {
  useLayoutStore.getState().reset();
  useLayoutStore.getState().setLayoutFromServer(buildLayout([[names.flatMap((name) => [[name]])]]));
  useThreadFocusHistoryStore.setState({ recent: [] });
  const stop = installThreadFocusRecorder();
  for (const name of names) focusThread(name);
  return {
    [Symbol.dispose]: () => {
      stop();
      useLayoutStore.getState().reset();
    },
  };
}

const rows = () => page.getByRole("option");

/** A window with a sidebar of `sidebar` pixels beside the main content area the switcher centres on. */
function WindowWithSidebar(props: { readonly sidebar: number; readonly children?: ReactNode }) {
  return (
    <div style={{ display: "flex", width: "100vw", height: "100vh" }}>
      <aside data-slot="sidebar" style={{ width: props.sidebar, flexShrink: 0 }} />
      <main data-slot="sidebar-inset" style={{ flex: 1, minWidth: 0 }}>
        {props.children}
      </main>
      <ThreadSwitcher />
    </div>
  );
}

const listBox = () => page.getByRole("listbox").element().getBoundingClientRect();

/** Installs the switcher keys for one test; the stack removes them and whatever the test adds. */
function installedSwitcher(): DisposableStack {
  const stack = new DisposableStack();
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64"));
  stack.defer(installThreadSwitcher(CHAT_ROUTER));
  fake.archived.clear();
  fake.machines = false;
  return stack;
}

describe("thread switcher", () => {
  it("opens the previous thread on Ctrl+Tab and releasing Ctrl", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B", "C"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().nth(1)).toHaveAttribute("aria-selected", "true");
    expect(currentThread()).toBe("C");
    await userEvent.keyboard("{/Control}");

    await expect.poll(currentThread).toBe("B");
    expect(useThreadSwitcherStore.getState().open).toBe(false);
  });

  it("centres the list over the main content area, beside the sidebar", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B"]));
    await page.viewport(1100, 700);
    await using _screen = await render(<WindowWithSidebar sidebar={320} />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toBeVisible();

    const rect = listBox();
    expect((rect.left + rect.right) / 2).toBeCloseTo((320 + 1100) / 2, 0);
    expect(rect.left).toBeGreaterThanOrEqual(320);
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("centres the list on the window when the sidebar is closed", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B"]));
    await page.viewport(1100, 700);
    await using _screen = await render(<WindowWithSidebar sidebar={0} />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toBeVisible();

    const rect = listBox();
    expect((rect.left + rect.right) / 2).toBeCloseTo(1100 / 2, 0);
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("centres the list on the window when no content area is mounted", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B"]));
    await page.viewport(1100, 700);
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toBeVisible();

    const rect = listBox();
    expect((rect.left + rect.right) / 2).toBeCloseTo(1100 / 2, 0);
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("drops the project and machine labels when the list is narrower than 520px", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["R1", "A"]));
    fake.machines = true;
    await page.viewport(1100, 700);
    await using _screen = await render(<WindowWithSidebar sidebar={600} />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toBeVisible();

    expect(listBox().width).toBeLessThan(520);
    expect(page.getByText("Billing").element()).not.toBeVisible();
    expect(page.getByText("build-box").element()).not.toBeVisible();
    const title = page.getByText("Title of R1").element();
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("keeps the project and machine labels in a list of 520px or wider", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["R1", "A"]));
    fake.machines = true;
    await page.viewport(1100, 700);
    await using _screen = await render(<WindowWithSidebar sidebar={200} />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toBeVisible();

    expect(listBox().width).toBeGreaterThanOrEqual(520);
    await expect.element(page.getByText("Billing")).toBeVisible();
    await expect.element(page.getByText("build-box")).toBeVisible();
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("moves down on each further Tab and up on Shift+Tab", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B", "C"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}{Tab}");
    await expect.element(rows().nth(2)).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(rows().nth(1)).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Tab}{Tab}");
    await expect.element(rows().nth(0)).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{/Control}");

    // Wrapped past the oldest thread onto the current one: nothing to open.
    expect(currentThread()).toBe("C");
  });

  it("opens the oldest-but-one thread on Ctrl+Tab+Tab", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B", "C"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}{Tab}{/Control}");

    await expect.poll(currentThread).toBe("A");
  });

  it("leaves the current thread focused on Escape", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B", "C"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}{Tab}");
    await expect.element(rows().nth(2)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => useThreadSwitcherStore.getState().open).toBe(false);
    await userEvent.keyboard("{/Control}");

    expect(currentThread()).toBe("C");
    expect(rows().query()).toBeNull();
  });

  it("opens a clicked row and cancels on a click outside the list", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B", "C"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");
    await page.getByRole("option", { name: /Title of A/ }).click();
    await expect.poll(currentThread).toBe("A");
    await userEvent.keyboard("{/Control}");

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toBeVisible();
    await page
      .getByRole("listbox")
      .element()
      .parentElement!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await expect.poll(() => useThreadSwitcherStore.getState().open).toBe(false);
    await userEvent.keyboard("{/Control}");
    expect(currentThread()).toBe("A");
  });

  it("lists at most eight threads, newest first, leaving out archived ones", async () => {
    using stack = installedSwitcher();
    const names = Array.from({ length: 11 }, (_, index) => `T${index}`);
    stack.use(focusedInOrder(names));
    fake.archived.add("T9");
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");

    await expect.poll(() => useThreadSwitcherStore.getState().open).toBe(true);
    const titles = (await rows().elements()).map((row) => row.textContent);
    expect(titles).toHaveLength(8);
    expect(titles[0]).toContain("Title of T10");
    expect(titles[1]).toContain("Title of T8");
    expect(titles.join()).not.toContain("T9");
    await userEvent.keyboard("{/Control}");
  });

  it("shows the machine only when threads span environments", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["R1", "A"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(page.getByText("Houston")).toBeVisible();
    expect(page.getByText("This machine").query()).toBeNull();
    await userEvent.keyboard("{Escape}{/Control}");

    fake.machines = true;
    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(page.getByText("build-box")).toBeVisible();
    await expect.element(page.getByText("Billing")).toBeVisible();
    await expect.element(page.getByText("This machine")).toBeVisible();
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("selects the only thread when no other has been focused", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(rows().first()).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{/Control}");

    expect(currentThread()).toBe("A");
  });

  it("says so when no thread has been focused", async () => {
    using _stack = installedSwitcher();
    useLayoutStore.getState().reset();
    useThreadFocusHistoryStore.setState({ recent: [] });
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Control>}{Tab}");
    await expect.element(page.getByText("No recent threads")).toBeVisible();
    await userEvent.keyboard("{Escape}{/Control}");
  });

  it("stays closed while a terminal has focus", async () => {
    using stack = installedSwitcher();
    stack.use(focusedInOrder(["A", "B"]));
    await using _screen = await render(<ThreadSwitcher />);
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    terminal.tabIndex = 0;
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    terminal.focus();

    await userEvent.keyboard("{Control>}{Tab}{/Control}");

    expect(useThreadSwitcherStore.getState().open).toBe(false);
    expect(currentThread()).toBe("B");
  });

  it("treats Cmd as a different key than Ctrl on macOS", async () => {
    using stack = installedSwitcher();
    stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel"));
    stack.use(focusedInOrder(["A", "B"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{Meta>}{Tab}{/Meta}");
    expect(useThreadSwitcherStore.getState().open).toBe(false);

    await userEvent.keyboard("{Control>}{Tab}{/Control}");
    await expect.poll(currentThread).toBe("A");
  });

  it("opens the previous thread at once when the chord holds no modifier, without taking the keyboard", async () => {
    using stack = installedSwitcher();
    stack.use(await rebindSwitcher("f6", "shift+f6"));
    stack.use(focusedInOrder(["A", "B", "C"]));
    await using _screen = await render(<ThreadSwitcher />);

    await userEvent.keyboard("{F6}");

    await expect.poll(currentThread).toBe("B");
    expect(useThreadSwitcherStore.getState().open).toBe(false);
    // Nothing is left capturing keys: a plain Tab reaches the page.
    const pressed = vi.fn();
    window.addEventListener("keydown", pressed);
    stack.defer(() => window.removeEventListener("keydown", pressed));
    await userEvent.keyboard("{Tab}");
    expect(pressed.mock.calls[0]?.[0].defaultPrevented).toBe(false);
  });
});
