import type { VoiceInputState } from "@houston-app/client-runtime/voice-input";
import type { ResolvedKeybindingsConfig } from "@houston-app/contracts";
import { use, useEffect, useRef, type RefObject } from "react";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { BackgroundThreadContext } from "../components/chat/backgroundThread";
import {
  ESCAPE_LAYER_SELECTOR,
  threadFindTakesEscape,
} from "../components/chat/composerFocusRedirect";
import { stashDrawerTakesEscape } from "../components/chat/ComposerStashMenu";
import { useClientSettings } from "../hooks/useSettings";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner } from "../lib/terminalFocus";

const HOLD_THRESHOLD_MS = 300;

export function shouldFinishDictationOnRelease(
  mode: "auto" | "hold" | "toggle",
  elapsedMs: number,
) {
  return mode === "hold" || (mode === "auto" && elapsedMs >= HOLD_THRESHOLD_MS);
}

type SpeechActions = {
  available: boolean;
  state: VoiceInputState;
  start(): Promise<void>;
  stop(): Promise<void>;
  cancel(): void;
};

export type DictationKeyHandlers = {
  keydown(event: KeyboardEvent): void;
  keyup(event: KeyboardEvent): void;
  blur(): void;
};

type ShortcutInput = {
  keybindings: ResolvedKeybindingsConfig;
  speech: SpeechActions;
  disabled: boolean;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  /** An inline composer menu (mentions, commands) owns Escape while it is open. */
  menuOpen?: boolean;
  /** Closes the inline composer menu when Escape reaches dictation with it open. */
  dismissMenu?: () => void;
  subscribeKeys?: (handlers: DictationKeyHandlers) => () => void;
  previewFocus?: boolean;
  ownsFocus?: () => boolean;
  targetRef?: RefObject<HTMLElement | null>;
  /** The editor, when `targetRef` would also claim the chord: a layer around it is not in the way. */
  editorRef?: RefObject<HTMLElement | null>;
  /** The thread composer that owns the window's shortcuts: the focused layout pane or a standalone view. */
  ownsWindowShortcuts?: boolean;
};

const shortcutTargets = new Map<symbol, () => ShortcutInput & { backgroundThread: boolean }>();

function ownsShortcut(id: symbol) {
  const entries = [...shortcutTargets].filter(([, read]) => !read().backgroundThread);
  const busy = entries.find(([, read]) => {
    const phase = read().speech.state.phase;
    return phase !== "idle" && phase !== "error";
  });
  if (busy) return busy[0] === id;
  const focused = entries.find(
    ([, read]) =>
      read().ownsFocus?.() || read().targetRef?.current?.contains(document.activeElement),
  );
  if (focused) return focused[0] === id;
  const windowOwner = entries.find(([, read]) => read().ownsWindowShortcuts === true);
  if (windowOwner) return windowOwner[0] === id;
  return entries.find(([, read]) => !read().targetRef && !read().ownsFocus)?.[0] === id;
}

// An open drawer, menu or find bar that does not host this editor dismisses on Escape first.
// Find bars only take Escape from their own chat pane and focus context, as useChatShortcuts
// does, and the stash drawer only from the targets it handles.
function openLayerOutside(
  target: Element,
  own: HTMLElement | null | undefined,
  modelPickerOpen: boolean,
) {
  const doc = target.ownerDocument;
  const pane = target.closest("[data-side-chat-pane]");
  const findTakesEscape = threadFindTakesEscape({
    terminalFocus: getTerminalFocusOwner() !== null,
    previewFocus: isPreviewFocused(),
    modelPickerOpen,
  });
  return [...doc.querySelectorAll(`${ESCAPE_LAYER_SELECTOR},[data-thread-find-bar]`)].some(
    (layer) =>
      !layer.contains(own ?? null) &&
      !layer.closest("[inert]") &&
      (!layer.matches("[data-thread-find-bar]") ||
        (findTakesEscape && layer.closest("[data-side-chat-pane]") === pane)) &&
      (!layer.matches('[data-composer-stash-drawer="true"]') ||
        stashDrawerTakesEscape(layer, target)),
  );
}

export function useDictationShortcut(input: ShortcutInput) {
  const backgroundThread = use(BackgroundThreadContext);
  const id = useRef(Symbol("dictation-target"));
  const subscribeKeys = input.subscribeKeys;
  const mode = useClientSettings((settings) => settings.voiceShortcutMode);
  const current = useRef({ ...input, backgroundThread });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Publish committed shortcut ownership and speech actions before window keyboard events read them.
  useEffect(() => {
    current.current = { ...input, backgroundThread };
  });
  const generation = useRef(0);
  const pressed = useRef<{
    generation: number;
    code: string;
    startedAt: number;
    mode: typeof mode;
    starting: Promise<void>;
  } | null>(null);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Register dictation keyboard listeners and release the recording owner on unmount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    let disposed = false;
    shortcutTargets.set(id.current, () => current.current);
    const finish = (event: KeyboardEvent | null) => {
      const press = pressed.current;
      if (!press || (event && (event.code || event.key) !== press.code)) return;
      pressed.current = null;
      if (shouldFinishDictationOnRelease(press.mode, performance.now() - press.startedAt)) {
        void press.starting.then(() => {
          if (!disposed && generation.current === press.generation)
            return current.current.speech.stop();
        });
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!ownsShortcut(id.current)) return;
      if (event.isComposing || event.keyCode === 229) return;
      const { speech } = current.current;
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      if (
        event.key === "Escape" &&
        (pressed.current !== null ||
          (speech.state.phase !== "idle" && speech.state.phase !== "error"))
      ) {
        const target = event.target;
        if (
          target instanceof Element &&
          openLayerOutside(
            target,
            (current.current.editorRef ?? current.current.targetRef)?.current,
            current.current.modelPickerOpen,
          )
        ) {
          return;
        }
        if (current.current.menuOpen) {
          const dismissMenu = current.current.dismissMenu;
          if (!dismissMenu) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          dismissMenu();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        pressed.current = null;
        generation.current += 1;
        speech.cancel();
        return;
      }
      const { keybindings, terminalOpen, modelPickerOpen, disabled } = current.current;
      const previewFocus = current.current.previewFocus ?? false;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: getTerminalFocusOwner() !== null,
          terminalOpen,
          modelPickerOpen,
          previewFocus,
          previewOpen: previewFocus,
          ...(previewFocus ? { editableFocus: true } : {}),
        },
      });
      if (command !== "composer.dictation") return;
      const canStart = speech.state.phase === "idle" || speech.state.phase === "error";
      // Dictation that cannot start leaves the chord to whatever else binds it.
      if (canStart && (!speech.available || disabled)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || (!canStart && speech.state.phase !== "recording")) return;
      // macOS may omit the previous non-modifier keyup while Command is held.
      pressed.current = null;
      generation.current += 1;
      if (speech.state.phase === "recording") {
        void speech.stop();
        return;
      }
      pressed.current = {
        generation: generation.current,
        code: event.code || event.key,
        startedAt: performance.now(),
        mode,
        starting: speech.start(),
      };
    };
    const onBlur = () => finish(null);

    // Keys relayed from an outside editor replay on the window, so they meet the same ownership rules.
    const unsubscribe = subscribeKeys?.({
      keydown: (event) => window.dispatchEvent(event),
      keyup: (event) => window.dispatchEvent(event),
      blur: onBlur,
    });
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", finish, true);
    window.addEventListener("blur", onBlur);
    return () => {
      disposed = true;
      pressed.current = null;
      shortcutTargets.delete(id.current);
      unsubscribe?.();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", finish, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [mode, subscribeKeys]);

  return shortcutLabelForCommand(input.keybindings, "composer.dictation", {
    context: { terminalFocus: false, terminalOpen: input.terminalOpen },
  });
}
