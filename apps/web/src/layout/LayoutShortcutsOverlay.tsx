/**
 * The layout key menu: hold the layout modifier for half a second and a compact menu shows over
 * the window; keep holding and press a key to run its command; let go and it closes. cmd+/ pins
 * the full shortcut sheet in a dialog. The overlay mode lives in `layoutOverlayStore`.
 */
import type {
  KeybindingCommand,
  KeybindingShortcut,
  ResolvedKeybindingsConfig,
} from "@houston-app/contracts";
import {
  matchesKeybindingShortcut,
  resolveEventKeys,
} from "@houston-app/shared/keybindingMatching";
import { useAtomValue } from "@effect/atom-react";
import {
  Columns2Icon,
  LayersIcon,
  LayoutGridIcon,
  Maximize2Icon,
  MoveHorizontalIcon,
  RulerIcon,
  TerminalSquareIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { commandLabel } from "../components/settings/KeybindingsSettings.logic";
import { Dialog, DialogPopup } from "../components/ui/dialog";
import { Kbd } from "../components/ui/kbd";
import {
  LayoutHeadline,
  LayoutHoldBackdrop,
  LayoutHoldPanel,
} from "../components/ui/layout-overlay";
import { ScrollArea } from "../components/ui/scroll-area";
import {
  ShortcutSheetEmpty,
  ShortcutSheetFrame,
  ShortcutSheetGroup,
  ShortcutSheetRow,
  ShortcutSheetSearch,
} from "../components/ui/shortcut-sheet";
import { Text } from "../components/ui/text";
import { useT } from "../i18n/useT";
import {
  effectiveShortcutsForCommand,
  formatShortcutKeyLabel,
  formatShortcutLabel,
  resolveShortcutCommand,
} from "../keybindings";
import { isMacPlatform } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands } from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";
import { isLayoutModalOpen } from "./layoutKeyGuards";
import { ROUTE_LAYOUT_COMMANDS, isLayoutCommand, runLayoutCommand } from "./layoutCommands";
import {
  setLayoutOverlayMode as setMode,
  useLayoutOverlayStore as useOverlayStore,
} from "./layoutOverlayStore";
import { useLayoutStore } from "./layoutStore";

/** Holding the layout modifier this long shows the menu (pen WbSUY). */
const HOLD_TO_SHOW_MS = 500;

const ARROW_GLYPHS: Record<string, string> = {
  arrowleft: "←",
  arrowup: "↑",
  arrowright: "→",
  arrowdown: "↓",
};

function keyGlyph(key: string): string {
  return ARROW_GLYPHS[key] ?? formatShortcutKeyLabel(key);
}

/** Every shortcut bound to a command right now. */
function shortcutsFor(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
): KeybindingShortcut[] {
  return effectiveShortcutsForCommand(keybindings, command);
}

/** The layout modifier: alt+mod, without ctrl or shift. */
function isLayoutChord(shortcut: KeybindingShortcut): boolean {
  return shortcut.altKey && shortcut.modKey && !shortcut.ctrlKey && !shortcut.shiftKey;
}

/** The modifiers of a shortcut as the platform writes them ("⌥⌘", "Ctrl+Alt"). */
function modifierLabel(shortcut: KeybindingShortcut): string {
  const probe = formatShortcutLabel({ ...shortcut, key: "x" }, navigator.platform);
  return probe.slice(0, -1).replace(TRAILING_PLUS, "");
}

/** The `+` a modifier label ends with once the probe key is cut off. */
const TRAILING_PLUS = /\+$/;
/** A numbered jump command such as `thread.jump.3`. */
const JUMP_COMMAND = /\.jump\.\d$/;

interface MenuRow {
  icon: LucideIcon;
  label: string;
  /**
   * The keys pressed while holding the layout modifier, and what each runs.
   * The menu answers them itself when no alt+cmd chord is bound for them
   * (off macOS, or a keybindings file that predates the alias), so every
   * row works the way it reads.
   */
  keys: ReadonlyArray<{ key: string; command: KeybindingCommand }>;
}

/** The hold menu's three groups (pen WbSUY qlbwh). */
const MENU_GROUPS: ReadonlyArray<{ label: string; rows: ReadonlyArray<MenuRow> }> = [
  {
    label: "Open",
    rows: [
      {
        icon: TerminalSquareIcon,
        label: "Terminal",
        keys: [{ key: "t", command: "terminal.toggle" }],
      },
      {
        icon: Columns2Icon,
        label: "Side pane: diff, files, browser",
        keys: [{ key: "b", command: "rightPanel.toggle" }],
      },
      { icon: LayoutGridIcon, label: "Overview", keys: [{ key: "o", command: "layout.overview" }] },
    ],
  },
  {
    label: "Move around",
    rows: [
      {
        icon: MoveHorizontalIcon,
        label: "Focus the next pane",
        keys: [
          { key: "arrowleft", command: "layout.focusLeft" },
          { key: "arrowright", command: "layout.focusRight" },
        ],
      },
      {
        icon: LayersIcon,
        label: "Next, previous workspace",
        keys: [
          { key: "u", command: "layout.focusWorkspaceDown" },
          { key: "i", command: "layout.focusWorkspaceUp" },
        ],
      },
    ],
  },
  {
    label: "Arrange",
    rows: [
      {
        icon: Maximize2Icon,
        label: "Fill the window",
        keys: [{ key: "f", command: "layout.fill" }],
      },
      {
        icon: RulerIcon,
        label: "Width: ⅓ ½ ⅔",
        keys: [{ key: "r", command: "layout.cycleColumnWidth" }],
      },
    ],
  },
];

/** Keys the held menu answers without a row: up and down move focus too. */
const EXTRA_HELD_KEYS: ReadonlyArray<{ key: string; command: KeybindingCommand }> = [
  { key: "arrowup", command: "layout.focusUp" },
  { key: "arrowdown", command: "layout.focusDown" },
];

/** A shortcut recorder takes the chord. */
function isKeybindingCaptureTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-keybinding-capture]") !== null;
}

/** True while `runHeldCommand` replays a key, which is not the user letting go of the hold. */
let replayingHeldCommand = false;

/**
 * Run a command the held menu offers. Layout commands run directly; others
 * replay the command's own key on the window, the way a chord forwarded
 * from a browser view replays (layoutCommands.ts).
 */
function runHeldCommand(keybindings: ResolvedKeybindingsConfig, command: KeybindingCommand) {
  if (isLayoutCommand(command) && !ROUTE_LAYOUT_COMMANDS.has(command)) {
    runLayoutCommand(command);
    return;
  }
  const mac = isMacPlatform(navigator.platform);
  const shortcut =
    shortcutsFor(keybindings, command).find((candidate) => !isLayoutChord(candidate)) ??
    shortcutsFor(keybindings, command)[0];
  if (!shortcut) return;
  replayingHeldCommand = true;
  try {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: shortcut.key,
        metaKey: shortcut.metaKey || (shortcut.modKey && mac),
        ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
        altKey: shortcut.altKey,
        shiftKey: shortcut.shiftKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  } finally {
    replayingHeldCommand = false;
  }
}

/**
 * Hold alt+cmd (ctrl+alt off macOS) for half a second: the layout menu shows
 * over the focused pane; keep holding and press a letter or arrow, let go and
 * it is gone. Holding cmd alone shows nothing. cmd+/ pins every shortcut in a searchable sheet.
 * Mounted with the layout host, which also gets the layout keyboard map.
 */
export function LayoutShortcutsOverlay() {
  const mode = useOverlayStore((state) => state.mode);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Own the held-modifier timer and keyboard subscriptions while the layout host is mounted.
  useEffect(() => {
    const mac = isMacPlatform(navigator.platform);
    const isHeld = (event: KeyboardEvent) =>
      mac
        ? event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey;
    let timer: number | null = null;
    const cancel = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const current = useOverlayStore.getState().mode;
      // The sheet is a modal dialog: it takes Escape itself, and the layout
      // keys yield to it, so only its own chord is answered here, to close it.
      if (current === "sheet") {
        if (
          resolveShortcutCommand(event, appAtomRegistry.get(primaryServerKeybindingsAtom)) ===
          "layout.shortcutSheet"
        ) {
          event.preventDefault();
          event.stopPropagation();
          setMode(null);
        }
        return;
      }
      // A shortcut recorder takes the chord; holding it shows no menu.
      if (isKeybindingCaptureTarget(event.target)) return;
      // The menu's own replay (runHeldCommand) is not a key the user pressed.
      if (replayingHeldCommand) return;
      const modifierOnly = event.key === "Meta" || event.key === "Alt" || event.key === "Control";
      if (modifierOnly && isHeld(event)) {
        if (event.repeat || current !== null || timer !== null) return;
        if (isCommandPaletteOpen() || isLayoutModalOpen()) return;
        timer = window.setTimeout(() => {
          timer = null;
          // The overview has its own keys and hint; the menu would cover it.
          if (isCommandPaletteOpen() || isLayoutModalOpen()) return;
          if (useLayoutStore.getState().overviewOpen) return;
          setMode("hold");
        }, HOLD_TO_SHOW_MS);
        return;
      }
      // A key pressed with the modifier held runs its command; the menu stays
      // for the next one. Anything else is not a layout key: close it.
      cancel();
      if (current === "hold" && !isHeld(event)) {
        setMode(null);
        return;
      }
      if (current === "hold") answerHeldKey(event);
    };
    // While the menu shows, its keys do what its rows say, bound or not.
    const answerHeldKey = (event: KeyboardEvent) => {
      // By physical key too: macOS types ⌥⌘T as "†".
      const keys = resolveEventKeys(event);
      const entry = [
        ...MENU_GROUPS.flatMap((group) => group.rows.flatMap((row) => row.keys)),
        ...EXTRA_HELD_KEYS,
      ].find((candidate) => keys.has(candidate.key));
      if (!entry) return;
      const keybindings = appAtomRegistry.get(primaryServerKeybindingsAtom);
      const bound = resolveShortcutCommand(event, keybindings);
      if (bound === entry.command) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      runHeldCommand(keybindings, entry.command);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Meta" && event.key !== "Alt" && event.key !== "Control") return;
      cancel();
      if (useOverlayStore.getState().mode === "hold") setMode(null);
    };
    const reset = () => {
      cancel();
      if (useOverlayStore.getState().mode === "hold") setMode(null);
    };
    // The overview opening (alt+cmd+O from the menu, say) takes the menu down.
    const unsubscribe = useLayoutStore.subscribe((state, previous) => {
      if (state.overviewOpen && !previous.overviewOpen) reset();
    });
    const unregister = registerCommands(
      {},
      {
        capture: true,
        onKeyDown: (event) => {
          onKeyDown(event);
          return event.defaultPrevented;
        },
      },
    );
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", reset);
    return () => {
      unsubscribe();
      cancel();
      unregister();
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", reset);
    };
  }, []);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Clear the shared shortcut overlay when its host unmounts.
  useEffect(() => () => setMode(null), []);

  return (
    <>
      {mode === "hold" ? <LayoutHoldMenu /> : null}
      <Dialog
        open={mode === "sheet"}
        onOpenChange={(open) => {
          if (!open) setMode(null);
        }}
      >
        <DialogPopup aria-label="Keyboard shortcuts" showCloseButton={false} className="max-w-240">
          <LayoutShortcutSheet />
        </DialogPopup>
      </Dialog>
    </>
  );
}

/** Pen F1nBI: one window-centered, three-column map while the modifier is held. */
function LayoutHoldMenu() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const mac = isMacPlatform(navigator.platform);
  const holdLabel = mac ? "⌥⌘" : "Ctrl+Alt";
  const groups = HOLD_GROUPS.map((group) => ({
    label: group.label,
    rows: [...group.rows].flatMap((row) => {
      const shortcuts = row.commands.flatMap((command) =>
        shortcutsFor(keybindings, command).slice(0, 1),
      );
      return shortcuts.length > 0 ? [{ label: row.label, chords: chordsFor(shortcuts) }] : [];
    }),
  })).filter((group) => group.rows.length > 0);

  return createPortal(
    <LayoutHoldBackdrop>
      <LayoutHoldPanel role="dialog" aria-label="Layout keys" data-layout-hold-menu="">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <LayoutHeadline as="span">Layout shortcuts</LayoutHeadline>
            <span className="flex items-center gap-1.5">
              <Text variant="caption">Mod is</Text>
              <Kbd>{holdLabel}</Kbd>
            </span>
          </div>
          <span className="flex shrink-0 items-center gap-1.5">
            <Text variant="caption" tone="muted">
              Release
            </Text>
            <Kbd>{holdLabel}</Kbd>
            <Text variant="caption" tone="muted">
              to close
            </Text>
          </span>
        </div>
        <ShortcutGrid groups={groups} />
      </LayoutHoldPanel>
    </LayoutHoldBackdrop>,
    document.body,
  );
}

/** The groups of the held menu's grid. */
const HOLD_GROUPS: ReadonlyArray<{
  label: string;
  rows: ReadonlyArray<{ label: string; commands: ReadonlyArray<KeybindingCommand> }>;
}> = [
  {
    label: "Focus and move",
    rows: [
      {
        label: "Focus a pane",
        commands: ["layout.focusLeft", "layout.focusUp", "layout.focusRight", "layout.focusDown"],
      },
      {
        label: "Move the pane",
        commands: ["layout.moveLeft", "layout.moveUp", "layout.moveRight", "layout.moveDown"],
      },
      {
        label: "First / last column",
        commands: ["layout.focusFirstColumn", "layout.focusLastColumn"],
      },
    ],
  },
  {
    label: "Columns",
    rows: [
      { label: "Cycle ⅓ ½ ⅔", commands: ["layout.cycleColumnWidth"] },
      { label: "Fill the window", commands: ["layout.fill"] },
      { label: "Center it", commands: ["layout.centerColumn"] },
      { label: "Pull in / push out", commands: ["layout.pullLeft", "layout.pullRight"] },
    ],
  },
  {
    label: "Workspaces",
    rows: [
      { label: "Switch", commands: ["layout.focusWorkspaceDown", "layout.focusWorkspaceUp"] },
      {
        label: "Send the pane there",
        commands: ["layout.moveToWorkspaceDown", "layout.moveToWorkspaceUp"],
      },
      {
        label: "Move the workspace",
        commands: ["layout.moveWorkspaceDown", "layout.moveWorkspaceUp"],
      },
      { label: "Overview", commands: ["layout.overview"] },
    ],
  },
];

type SheetRow = readonly [label: string, commands: ReadonlyArray<KeybindingCommand>];

/** The sheet's three columns: what people reach for, under the names they would use. */
const SHEET_COLUMNS: ReadonlyArray<
  ReadonlyArray<{ label: string; rows: ReadonlyArray<SheetRow> }>
> = [
  [
    {
      label: "Threads",
      rows: [
        ["New thread", ["chat.new"]],
        ["Next that needs you", ["thread.attentionNext"]],
        ["Previous, next", ["thread.previous", "thread.next"]],
        ["Stop the agent", ["thread.stop"]],
        ["Settle", ["thread.settle"]],
        ["Pin", ["thread.pin"]],
        ["Find in thread", ["chat.find"]],
      ],
    },
    {
      label: "Message",
      rows: [
        ["Model", ["modelPicker.toggle"]],
        ["Effort", ["composer.effort"]],
        ["Access", ["composer.mode"]],
        ["Branch", ["composer.branch"]],
        ["Dictate", ["composer.dictation"]],
        ["Put the draft aside", ["composer.stash"]],
      ],
    },
  ],
  [
    {
      label: "Open",
      rows: [
        ["Search everything", ["commandPalette.toggle"]],
        ["Search in files", ["projectSearch.toggle"]],
        ["File", ["filePicker.toggle"]],
        ["Changes", ["diff.toggle"]],
        ["Terminal", ["terminal.toggle"]],
        ["Browser", ["preview.toggle"]],
        ["Thread details", ["threadPanel.toggle"]],
        ["Usage", ["usage.open"]],
      ],
    },
    {
      label: "Window",
      rows: [
        ["Sidebar", ["sidebar.toggle"]],
        ["Reopen closed tab", ["view.reopenClosed"]],
        ["Change theme", ["theme.select"]],
        ["Hide private text", ["privacy.toggle"]],
      ],
    },
  ],
  [
    {
      label: "Panes",
      rows: [
        ["Split right", ["layout.splitRight"]],
        ["Split below", ["layout.splitDown"]],
        ["Fill the window", ["layout.fill"]],
        ["Width ⅓ ½ ⅔", ["layout.cycleColumnWidth"]],
        ["Center", ["layout.centerColumn"]],
        ["First, last column", ["layout.focusFirstColumn", "layout.focusLastColumn"]],
      ],
    },
    {
      label: "Workspaces",
      rows: [
        ["Overview", ["layout.overview"]],
        ["Previous, next", ["layout.focusWorkspaceUp", "layout.focusWorkspaceDown"]],
        ["Send the pane there", ["layout.moveToWorkspaceUp", "layout.moveToWorkspaceDown"]],
      ],
    },
  ],
];

/** Areas for every other bound shortcut, by command prefix; they follow the three columns. */
const SHEET_AREAS: ReadonlyArray<{ label: string; prefixes: ReadonlyArray<string> }> = [
  { label: "Layout", prefixes: ["layout."] },
  { label: "Chat and threads", prefixes: ["chat.", "thread.", "navigation.", "sidebar."] },
  { label: "Composer", prefixes: ["composer.", "modelPicker."] },
  { label: "Panels", prefixes: ["terminal.", "rightPanel.", "threadPanel.", "diff.", "preview."] },
  { label: "Everything else", prefixes: [""] },
];

/** One chord per modifier set, keys after it: ⌥⌘ ← ↑ → ↓. */
function chordsFor(shortcuts: ReadonlyArray<KeybindingShortcut>) {
  const chords: Array<{ modifiers: string; keys: string[] }> = [];
  for (const shortcut of shortcuts) {
    const modifiers = modifierLabel(shortcut);
    const key = keyGlyph(shortcut.key);
    const chord = chords.find((candidate) => candidate.modifiers === modifiers);
    if (chord) {
      if (!chord.keys.includes(key)) chord.keys.push(key);
    } else chords.push({ modifiers, keys: [key] });
  }
  return chords;
}

/** The keys of a row; a pair sharing its modifiers names them once. */
function rowKeys(shortcuts: ReadonlyArray<KeybindingShortcut>): string[] {
  return shortcuts.map((shortcut, index) => {
    const first = shortcuts[0]!;
    const shares = index > 0 && modifierLabel(shortcut) === modifierLabel(first);
    return formatShortcutLabel(
      shares
        ? {
            ...shortcut,
            modKey: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            shiftKey: false,
          }
        : shortcut,
      navigator.platform,
    );
  });
}

interface PressedChord {
  readonly label: string;
  readonly commands: ReadonlySet<KeybindingCommand>;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph"]);

function LayoutShortcutSheet() {
  const t = useT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [text, setText] = useState("");
  const [chord, setChord] = useState<PressedChord | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // A bound chord pressed in the field names itself there instead of running.
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Own the capture-phase key scope while the sheet is mounted.
  useEffect(
    () =>
      registerCommands(
        {},
        {
          capture: true,
          onKeyDown: (event) => {
            if (event.target !== searchRef.current || MODIFIER_KEYS.has(event.key)) return false;
            if (!(event.ctrlKey || event.metaKey || event.altKey)) return false;
            const config = appAtomRegistry.get(primaryServerKeybindingsAtom);
            // Its own chord still closes the sheet.
            if (resolveShortcutCommand(event, config) === "layout.shortcutSheet") return false;
            const matches = config.filter((binding) =>
              matchesKeybindingShortcut(event, binding.shortcut, navigator.platform),
            );
            const first = matches[0];
            if (!first) return false;
            event.preventDefault();
            event.stopPropagation();
            setText("");
            setChord({
              label: formatShortcutLabel(first.shortcut, navigator.platform),
              commands: new Set(matches.map((binding) => binding.command)),
            });
            return true;
          },
        },
      ),
    [],
  );

  const needle = text.trim().toLowerCase();
  const rowsOf = (rows: ReadonlyArray<SheetRow>) =>
    rows.flatMap(([label, commands]) => {
      const keys = rowKeys(
        commands.flatMap((command) => shortcutsFor(keybindings, command).slice(0, 1)),
      );
      const shown = chord
        ? commands.some((command) => chord.commands.has(command))
        : [t(label), ...keys].some((part) => part.toLowerCase().includes(needle));
      return keys.length > 0 && shown ? [{ label: t(label), keys }] : [];
    });
  const listed = new Set(
    SHEET_COLUMNS.flat().flatMap((group) => group.rows.flatMap(([, commands]) => commands)),
  );
  const others = [...new Set(keybindings.map((binding) => binding.command))].filter(
    (command) => !listed.has(command) && !JUMP_COMMAND.test(command),
  );
  const areaOf = (command: KeybindingCommand) =>
    SHEET_AREAS.findIndex((area) => area.prefixes.some((prefix) => command.startsWith(prefix)));
  const columns = SHEET_COLUMNS.map((groups) =>
    groups.map((group) => ({ label: group.label, rows: rowsOf(group.rows) })),
  );
  const rest = SHEET_AREAS.map((area, index) => ({
    label: area.label,
    rows: rowsOf(
      others
        .filter((command) => areaOf(command) === index)
        .map((command): SheetRow => [commandLabel(command), [command]]),
    ),
  })).filter((area) => area.rows.length > 0);
  const found = [...columns.flat(), ...rest].filter((entry) => entry.rows.length > 0);
  const filtering = needle !== "" || chord !== null;
  const group = (entry: { label: string; rows: ReturnType<typeof rowsOf> }) =>
    entry.rows.length === 0 ? null : (
      <ShortcutSheetGroup key={entry.label} label={t(entry.label)}>
        {entry.rows.map((row) => (
          <ShortcutSheetRow key={row.label} label={row.label} keys={row.keys} />
        ))}
      </ShortcutSheetGroup>
    );

  return (
    <ShortcutSheetFrame>
      <ShortcutSheetSearch
        ref={searchRef}
        aria-label={t("Search shortcuts")}
        placeholder={t("Search a shortcut, or press its keys")}
        value={chord?.label ?? text}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setChord(null);
        }}
      />
      <ScrollArea scrollFade>
        {found.length === 0 ? (
          <ShortcutSheetEmpty>{t("No shortcuts match.")}</ShortcutSheetEmpty>
        ) : filtering ? (
          // What is left fills from the first column, not the columns it came from.
          <div className="grid grid-cols-1 items-start gap-x-10 gap-y-5 md:grid-cols-3">
            {found.map(group)}
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            <div className="grid grid-cols-1 gap-x-10 gap-y-5 md:grid-cols-3">
              {columns.map((groups, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- the columns are a fixed list
                <div key={index} className="flex min-w-0 flex-col gap-5">
                  {groups.map(group)}
                </div>
              ))}
            </div>
            {rest.length > 0 ? (
              <div className="grid grid-cols-1 items-start gap-x-10 gap-y-5 md:grid-cols-3">
                {rest.map(group)}
              </div>
            ) : null}
          </div>
        )}
      </ScrollArea>
    </ShortcutSheetFrame>
  );
}

function ShortcutGrid({
  groups,
}: {
  groups: ReadonlyArray<{
    label: string;
    rows: ReadonlyArray<{ label: string; chords: ReturnType<typeof chordsFor> }>;
  }>;
}) {
  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
      {groups.map((group) => (
        <div key={group.label} className="flex min-w-0 flex-col gap-2">
          <Text as="div" variant="caption" tone="muted">
            {group.label}
          </Text>
          {group.rows.map((row) => (
            <div key={row.label} className="flex flex-col items-start gap-1">
              <Text variant="callout">{row.label}</Text>
              <div className="flex max-w-full flex-wrap gap-1">
                {row.chords.map((chord) => (
                  <Kbd key={chord.modifiers}>
                    <span key={chord.modifiers} className="flex items-center gap-1">
                      {chord.modifiers ? <span>{chord.modifiers}</span> : null}
                      {chord.keys.map((key) => (
                        <span key={key}>{key}</span>
                      ))}
                    </span>
                  </Kbd>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
