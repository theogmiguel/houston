import { scopedThreadKey } from "@houston-app/client-runtime/environment";
import type { ScopedThreadRef } from "@houston-app/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { create } from "zustand";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { resolveShortcutCommand } from "../keybindings";
import { isLayoutModalOpen } from "../layout/layoutKeyGuards";
import { useLayoutStore } from "../layout/layoutStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands } from "../shortcuts/dispatcher";
import { readThreadShell } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { openThreadInLayout } from "./openThreadInLayout";
import {
  focusedThreadRef,
  initialSwitcherIndex,
  selectSwitcherThreads,
  stepSwitcherIndex,
  useThreadFocusHistoryStore,
} from "./recentThreads";

const CHAT_ROUTE_ID = "/_chat";

/** The modifiers the opening chord held; letting go of any of them opens the selected row. */
interface HeldModifiers {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}

export type ThreadSwitcherState =
  | { readonly open: false }
  | {
      readonly open: true;
      readonly entries: ReadonlyArray<ScopedThreadRef>;
      readonly index: number;
      readonly held: HeldModifiers;
    };

export const useThreadSwitcherStore = create<ThreadSwitcherState>(() => ({ open: false }));

const MODIFIER_KEYS = new Set(["Control", "Meta", "Alt", "Shift", "AltGraph", "OS"]);

function canOpenThread(ref: ScopedThreadRef): boolean {
  const shell = readThreadShell(ref);
  return shell !== null && shell.archivedAt === null && shell.deletedAt === null;
}

export function closeThreadSwitcher(): void {
  if (useThreadSwitcherStore.getState().open)
    useThreadSwitcherStore.setState({ open: false }, true);
}

let activeRouter: AnyRouter | null = null;

/** Opens the row at `index` and closes the list. A thread archived meanwhile is not opened. */
export function commitThreadSwitcher(index: number): void {
  const state = useThreadSwitcherStore.getState();
  if (!state.open) return;
  const target = state.entries[index];
  closeThreadSwitcher();
  openSwitcherTarget(target);
}

function openSwitcherTarget(target: ScopedThreadRef | undefined): void {
  const router = activeRouter;
  if (router === null || target === undefined || !canOpenThread(target)) return;
  const current = focusedThreadRef(useLayoutStore.getState().layout);
  if (current !== null && scopedThreadKey(current) === scopedThreadKey(target)) return;
  void openThreadInLayout(
    {
      navigate: (options) => router.navigate(options),
      pathname: () => router.state.location.pathname,
    },
    target,
  );
}

export function setThreadSwitcherIndex(index: number): void {
  const state = useThreadSwitcherStore.getState();
  if (state.open && state.index !== index) useThreadSwitcherStore.setState({ index });
}

/**
 * The thread-switcher keys: Ctrl+Tab opens a list of recently focused threads, each further Tab
 * (Shift+Tab backwards) moves the selection, and letting go of Ctrl opens the selected thread.
 * While the list is open it owns the keyboard. A chord with no Ctrl, Cmd or Alt has nothing to
 * let go of, so it opens the thread it would select at once and never shows the list.
 */
export function installThreadSwitcher(router: AnyRouter): () => void {
  activeRouter = router;
  const step = (direction: 1 | -1) => {
    const state = useThreadSwitcherStore.getState();
    if (!state.open) return;
    useThreadSwitcherStore.setState({
      index: stepSwitcherIndex(state.index, state.entries.length, direction),
    });
  };

  const open = (event: KeyboardEvent, direction: 1 | -1) => {
    const entries = selectSwitcherThreads(
      useThreadFocusHistoryStore.getState().recent,
      canOpenThread,
    );
    const current = focusedThreadRef(useLayoutStore.getState().layout);
    const index = initialSwitcherIndex(entries, current, direction);
    const held = { ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey };
    if (!held.ctrlKey && !held.metaKey && !held.altKey) {
      openSwitcherTarget(entries[index]);
      return;
    }
    useThreadSwitcherStore.setState({ open: true, entries, index, held }, true);
  };

  const claim = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const onSwitchCommand = (direction: 1 | -1) => (event: KeyboardEvent) => {
    claim(event);
    if (useThreadSwitcherStore.getState().open) step(direction);
    else if (!event.repeat) open(event, direction);
  };

  const unregister = registerCommands(
    {
      "thread.switchRecent": onSwitchCommand(1),
      "thread.switchRecentPrevious": onSwitchCommand(-1),
    },
    {
      // Capture: a focused editor must not take the chord first.
      capture: true,
      when: () =>
        useThreadSwitcherStore.getState().open ||
        (router.state.matches.some((match) => match.routeId === CHAT_ROUTE_ID) &&
          !router.state.matches.some((match) => isAppModalPage(match.pathname)) &&
          !isCommandPaletteOpen() &&
          !isLayoutModalOpen()),
      onKeyDown: (event) => {
        const state = useThreadSwitcherStore.getState();
        if (!state.open) return false;
        if (MODIFIER_KEYS.has(event.key)) return false;
        claim(event);
        if (event.key === "Escape") {
          closeThreadSwitcher();
          return;
        }
        if (event.key === "Enter") {
          commitThreadSwitcher(state.index);
          return;
        }
        const command = resolveShortcutCommand(
          event,
          appAtomRegistry.get(primaryServerKeybindingsAtom),
          { context: { terminalFocus: false, previewFocus: false } },
        );
        if (command === "thread.switchRecent") step(1);
        else if (command === "thread.switchRecentPrevious") step(-1);
      },
    },
  );

  const onKeyUp = (event: KeyboardEvent) => {
    const state = useThreadSwitcherStore.getState();
    if (!state.open) return;
    const { held } = state;
    const released =
      (held.ctrlKey && !event.ctrlKey) ||
      (held.metaKey && !event.metaKey) ||
      (held.altKey && !event.altKey);
    if (released) commitThreadSwitcher(state.index);
  };
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", closeThreadSwitcher);

  return () => {
    unregister();
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", closeThreadSwitcher);
    closeThreadSwitcher();
    activeRouter = null;
  };
}
