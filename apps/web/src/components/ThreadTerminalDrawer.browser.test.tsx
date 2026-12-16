import {
  EMPTY_TERMINAL_SESSION_STATE,
  type TerminalSessionState,
} from "@houston-app/client-runtime/state/terminal";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@houston-app/contracts";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { LazyThreadTerminalDrawer } from "./terminal/LazyThreadTerminalDrawer";

const fixture = vi.hoisted(() => ({
  statusByThreadId: new Map<string, "running" | "exited">(),
  versionByThreadId: new Map<string, number>(),
  pendingSurfaces: [] as Array<() => void>,
  sessionAtoms: new Map<string, Atom.Writable<TerminalSessionState>>(),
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
  return {
    attachedTerminalSessionAtom: (
      _environmentId: EnvironmentId,
      terminal: { threadId: ThreadId },
    ) => {
      const key = terminal.threadId;
      const existing = fixture.sessionAtoms.get(key);
      if (existing) return existing;
      const atom = Atom.make<TerminalSessionState>({
        ...EMPTY_TERMINAL_SESSION_STATE,
        status: fixture.statusByThreadId.get(key) ?? "closed",
        version: fixture.versionByThreadId.get(key) ?? 1,
      });
      fixture.sessionAtoms.set(key, atom);
      return atom;
    },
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
    <AppAtomRegistryProvider>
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
    </AppAtomRegistryProvider>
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
  fixture.versionByThreadId = new Map();
  fixture.pendingSurfaces = [];
  fixture.sessionAtoms = new Map();
  return { original, other };
}

async function resolvePendingSurface() {
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
}

it("closes an exited terminal on its own thread after navigating to one reusing its ID", async () => {
  const { original, other } = setup();
  const onCloseTerminal = vi.fn();
  await using screen = await render(
    <Drawer threadRef={original} onCloseTerminal={onCloseTerminal} />,
  );
  using _timers = fakeTimers();
  // The exit is seen once the surface loads, and its close waits for the next task.
  await resolvePendingSurface();
  await screen.rerender(<Drawer threadRef={other} onCloseTerminal={onCloseTerminal} />);
  await act(async () => {
    vi.runOnlyPendingTimers();
  });
  expect(onCloseTerminal.mock.calls).toEqual([["term-1", original]]);
});

it("shows loading until the surface resolves and the first session snapshot arrives", async () => {
  const { other } = setup();
  fixture.statusByThreadId.set(other.threadId, "running");
  fixture.versionByThreadId.set(other.threadId, 0);
  await using screen = await render(<Drawer threadRef={other} onCloseTerminal={() => {}} />);

  await expect.element(screen.getByRole("status")).toHaveTextContent("Loading terminal…");

  await resolvePendingSurface();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Connecting…");

  const sessionAtom = fixture.sessionAtoms.get(other.threadId)!;
  await act(async () => {
    appAtomRegistry.set(sessionAtom, {
      ...appAtomRegistry.get(sessionAtom),
      status: "running",
      version: 1,
    });
  });
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});

it("keeps loading an idle session with no output until its surface is ready", async () => {
  const { other } = setup();
  fixture.statusByThreadId.set(other.threadId, "running");
  await using screen = await render(<Drawer threadRef={other} onCloseTerminal={() => {}} />);

  await expect.element(screen.getByRole("status")).toHaveTextContent("Loading terminal…");

  await resolvePendingSurface();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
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
