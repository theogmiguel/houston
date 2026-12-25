import { EMPTY_TERMINAL_SESSION_STATE } from "@houston-app/client-runtime/state/terminal";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@houston-app/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../test/render";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { LazyThreadTerminalDrawer } from "./terminal/LazyThreadTerminalDrawer";

const fixture = vi.hoisted(() => ({
  statusByThreadId: new Map<string, "running" | "exited">(),
  pendingSurfaces: [] as Array<() => void>,
}));

// Every surface method is a no-op; `then` stays undefined so awaiting the surface resolves to it.
const fakeSurface: object = new Proxy(
  { input: document.createElement("textarea") },
  {
    get: (target, key) =>
      key === "then" ? undefined : key in target ? Reflect.get(target, key) : () => undefined,
  },
);
vi.mock("~/terminal/ghostty/surface", () => ({
  GhosttyTerminalSurface: {
    create: () =>
      new Promise((resolve) => {
        fixture.pendingSurfaces.push(() => resolve(fakeSurface));
      }),
  },
}));
vi.mock("../state/terminalSessions", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const sessions = Atom.family((_environmentId: EnvironmentId) =>
    Atom.family((threadId: ThreadId) =>
      Atom.make({
        ...EMPTY_TERMINAL_SESSION_STATE,
        status: fixture.statusByThreadId.get(threadId) ?? "closed",
        version: 1,
      }),
    ),
  );
  return {
    attachedTerminalSessionAtom: (environmentId: EnvironmentId, terminal: { threadId: ThreadId }) =>
      sessions(environmentId)(terminal.threadId),
  };
});
vi.mock("../state/session", () => ({
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success" }),
}));
// The commands are replaced above; importing their runtime would connect a client.
vi.mock("../state/server", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const config = Atom.make(null);
  return { serverEnvironment: { configValueAtom: () => config } };
});
vi.mock("../state/terminal", () => ({ terminalEnvironment: { write: {}, resize: {} } }));
vi.mock("../state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("../editorPreferences", () => ({ useOpenInPreferredEditor: () => () => {} }));
vi.mock("./preview/openTerminalLinkInPreview", () => ({ openTerminalLinkInPreview: () => {} }));
vi.mock("~/localApi", () => ({ readLocalApi: () => null }));
vi.mock("../hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@houston-app/contracts/settings");
  return {
    useClientSettings: <T,>(select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      select(DEFAULT_CLIENT_SETTINGS),
  };
});

function Drawer(props: {
  threadRef: ScopedThreadRef;
  onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
}) {
  return (
    <ThreadTerminalDrawer
      threadRef={props.threadRef}
      threadId={props.threadRef.threadId}
      cwd="/repo"
      height={240}
      terminalIds={["term-1"]}
      activeTerminalId="term-1"
      terminalGroups={[{ id: "group-1", terminalIds: ["term-1"] }]}
      activeTerminalGroupId="group-1"
      onSplitTerminal={() => {}}
      onSplitTerminalVertical={() => {}}
      onNewTerminal={() => {}}
      onActiveTerminalChange={() => {}}
      onCloseTerminal={props.onCloseTerminal}
      onHeightChange={() => {}}
      onAddTerminalContext={() => {}}
      keybindings={[]}
    />
  );
}

function setup() {
  const original: ScopedThreadRef = {
    environmentId: EnvironmentId.make("environment-a"),
    threadId: ThreadId.make("thread-a"),
  };
  const other: ScopedThreadRef = {
    environmentId: EnvironmentId.make("environment-b"),
    threadId: ThreadId.make("thread-b"),
  };
  fixture.statusByThreadId = new Map([
    [original.threadId, "exited"],
    [other.threadId, "running"],
  ]);
  fixture.pendingSurfaces = [];
  return { original, other };
}

it("closes an exited terminal on its own thread after navigating to one reusing its ID", async () => {
  const { original, other } = setup();
  const onCloseTerminal = vi.fn();
  await using screen = await render(
    <Drawer threadRef={original} onCloseTerminal={onCloseTerminal} />,
  );
  using _timers = fakeTimers();
  // The exit is seen once the surface loads, and its close waits for the next task.
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await screen.rerender(<Drawer threadRef={other} onCloseTerminal={onCloseTerminal} />);
  await act(async () => {
    vi.runOnlyPendingTimers();
  });
  expect(onCloseTerminal.mock.calls).toEqual([["term-1", original]]);
});

it("holds an open drawer's height while its code loads", async () => {
  const { other } = setup();
  // A column shorter than the stored height, so the drawer's height comes from measuring it.
  const column = document.createElement("div");
  column.dataset.chatColumn = "";
  column.style.height = "300px";
  document.body.append(column);
  const placeholderHeights: number[] = [];
  const observer = new MutationObserver(() => {
    const placeholder = column.querySelector<HTMLElement>(
      "[data-thread-terminal-drawer-placeholder]",
    );
    if (placeholder) placeholderHeights.push(placeholder.offsetHeight);
  });
  observer.observe(column, { childList: true, subtree: true });
  try {
    await using screen = await render(
      <LazyThreadTerminalDrawer
        threadRef={other}
        threadId={other.threadId}
        cwd="/repo"
        visible
        height={900}
        terminalIds={["term-1"]}
        activeTerminalId="term-1"
        terminalGroups={[{ id: "group-1", terminalIds: ["term-1"] }]}
        activeTerminalGroupId="group-1"
        onSplitTerminal={() => {}}
        onSplitTerminalVertical={() => {}}
        onNewTerminal={() => {}}
        onActiveTerminalChange={() => {}}
        onCloseTerminal={() => {}}
        onHeightChange={() => {}}
        keybindings={[]}
      />,
      { container: column },
    );
    await expect
      .poll(() => screen.container.querySelector("aside[data-thread-terminal-drawer]"))
      .not.toBeNull();
    const drawer = screen.container.querySelector<HTMLElement>(
      "aside[data-thread-terminal-drawer]",
    )!;
    expect(placeholderHeights[0]).toBe(300);
    expect(new Set(placeholderHeights)).toEqual(new Set([300]));
    expect(drawer.offsetHeight).toBe(300);
  } finally {
    observer.disconnect();
    column.remove();
  }
});

function Sessions(props: {
  threadRef: ScopedThreadRef;
  mode: "drawer" | "panel";
  terminalIds: string[];
  onActiveTerminalChange?: (terminalId: string) => void;
}) {
  return (
    <ThreadTerminalDrawer
      mode={props.mode}
      threadRef={props.threadRef}
      threadId={props.threadRef.threadId}
      cwd="/repo"
      height={240}
      terminalIds={props.terminalIds}
      activeTerminalId="term-1"
      terminalGroups={[{ id: "group-1", terminalIds: ["term-1"] }]}
      activeTerminalGroupId="group-1"
      terminalLabelsById={new Map([["term-2", "pnpm dev"]])}
      runningTerminalIds={new Set(["term-2"])}
      onSplitTerminal={() => {}}
      onSplitTerminalVertical={() => {}}
      onNewTerminal={() => {}}
      onActiveTerminalChange={props.onActiveTerminalChange ?? (() => {})}
      onCloseTerminal={() => {}}
      onHeightChange={() => {}}
      keybindings={[]}
    />
  );
}

it("lists the sessions as tabs in the bar, marking the one with a running process", async () => {
  const { other } = setup();
  const onActive = vi.fn();
  await using screen = await render(
    <Sessions
      threadRef={other}
      mode="panel"
      terminalIds={["term-1", "term-2"]}
      onActiveTerminalChange={onActive}
    />,
  );
  const tabs = screen.container.querySelectorAll<HTMLElement>('[role="tab"]');
  expect([...tabs].map((tab) => tab.textContent)).toEqual(["Terminal 1", "pnpm dev"]);
  expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
  expect(tabs[0]!.querySelector('[data-slot="live-dot"]')).toBeNull();
  expect(tabs[1]!.querySelector('[data-slot="live-dot"]')).not.toBeNull();
  expect(screen.container.querySelectorAll('[aria-label="Close pnpm dev"]')).toHaveLength(1);
  await act(async () => tabs[1]!.click());
  expect(onActive).toHaveBeenCalledWith("term-2");
});

it("keeps a session's terminal when more sessions open and when the frame changes", async () => {
  const { other } = setup();
  await using screen = await render(
    <Sessions threadRef={other} mode="drawer" terminalIds={["term-1"]} />,
  );
  await vi.waitFor(() => expect(fixture.pendingSurfaces).toHaveLength(1));
  const viewport = () =>
    screen.container.querySelector<HTMLElement>('[class*="terminal-background"][tabindex="-1"]')!;
  const first = viewport();
  await screen.rerender(
    <Sessions threadRef={other} mode="drawer" terminalIds={["term-1", "term-2"]} />,
  );
  await screen.rerender(
    <Sessions threadRef={other} mode="panel" terminalIds={["term-1", "term-2"]} />,
  );
  expect(viewport()).toBe(first);
  expect(fixture.pendingSurfaces).toHaveLength(1);
});
