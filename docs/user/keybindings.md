# Keybindings

Open **Settings ▸ Keybindings** to see every command with its current chord, its condition
and whether it is a default, a custom binding or inherited from a project. The page also
sets the desktop's **Quick composer** global shortcut.

Add a binding, change one, reset it to its default, or remove it. A command can have more
than one binding, and a binding can carry a condition such as `terminalFocus` or
`previewOpen`. The file that stores the bindings can be opened in your editor from this page.
Keybindings are stored by the server, so they apply to the environment you are editing.

`Mod` is `Ctrl` on Linux and Windows and `Cmd` on macOS.

## Common defaults

| Shortcut                        | Command                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `Ctrl+K`                        | Command palette                                                                                         |
| `Ctrl+N`                        | New thread                                                                                              |
| `Ctrl+Shift+N`                  | New local thread                                                                                        |
| `Ctrl+Alt+N`                    | New thread without a project                                                                            |
| `Ctrl+B`                        | Toggle sidebar                                                                                          |
| `Ctrl+J`                        | Toggle terminal drawer                                                                                  |
| `Ctrl+Alt+B`                    | Toggle right panel                                                                                      |
| `Ctrl+Shift+B`                  | Toggle thread details                                                                                   |
| `Ctrl+T`                        | New right-panel surface (panel open)                                                                    |
| `Ctrl+W`                        | Close terminal or right-panel tab                                                                       |
| `Ctrl+PageDown` / `Ctrl+PageUp` | Next / previous terminal in the focused group (in a terminal)                                           |
| `Ctrl+D`                        | Toggle diff (outside a terminal)                                                                        |
| `Ctrl+P`                        | File picker                                                                                             |
| `Ctrl+Alt+V`                    | Dictate in the composer                                                                                 |
| `Ctrl+Shift+F`                  | Project search                                                                                          |
| `Ctrl+F`                        | Find in thread                                                                                          |
| `Ctrl+U`                        | Usage                                                                                                   |
| `Ctrl+Alt+Shift+P`              | Toggle [privacy mode](appearance.md#privacy-mode)                                                       |
| `Ctrl+Shift+T`                  | Reopen closed tab                                                                                       |
| `Ctrl+Shift+S`                  | Close thread                                                                                            |
| `Ctrl+Shift+P`                  | Pin thread                                                                                              |
| `Ctrl+.` / `Ctrl+Shift+.`       | Next / previous thread needing attention                                                                |
| `Ctrl+Shift+[` / `Ctrl+Shift+]` | Previous / next thread                                                                                  |
| `Ctrl+Tab` / `Ctrl+Shift+Tab`   | Switch between recently focused threads (not in a terminal; Ctrl on macOS too)                          |
| `Ctrl+1` … `Ctrl+9`             | Jump to a thread (desktop app)                                                                          |
| `Ctrl+Shift+Enter`              | Steer the first queued message                                                                          |
| `Ctrl+Alt+Enter`                | Start in the background (new thread), or send and start a new thread                                    |
| `Esc`                           | Stop the current turn                                                                                   |
| `Ctrl+S`                        | Stash the composer prompt                                                                               |
| `Ctrl+Shift+M`                  | Model picker                                                                                            |
| `Ctrl+Shift+E`                  | Reasoning effort                                                                                        |
| `Ctrl+Shift+A`                  | Interaction mode                                                                                        |
| `Ctrl+Shift+X`                  | Workspace                                                                                               |
| `Ctrl+Shift+G`                  | Branch                                                                                                  |
| `Ctrl+Shift+L`                  | Previous worktree                                                                                       |
| `Ctrl+Shift+C`                  | Copy pull request link or thread reference                                                              |
| `Ctrl+Shift+K`                  | Copy pull request number                                                                                |
| `Ctrl+Q`                        | Quit the desktop app, following **Settings ▸ General ▸ Confirmations ▸ Quit shortcut** (not rebindable) |

## Switching between recent threads

Hold `Ctrl` and press `Tab` to list the threads you focused most recently, newest first, up to
eight, with the previous one selected. Each further `Tab` moves down the list and `Shift+Tab`
moves up. Release `Ctrl` to open the selected thread, press `Esc` to stay where you are, or click
a row to open it. The list is centred over the main content area beside the sidebar. It covers
every project and machine; the machine name shows only when more than one is connected, and the
project and machine labels drop out when the list is narrower than about 520px so titles keep the
row. Archived and deleted threads are left out. The history is saved on this device, so the list
survives a restart.

The shortcut is `Ctrl+Tab` on macOS too, not `Cmd+Tab`, and is rebindable as **Thread: Switch to
Recent Thread**. It does not fire while a terminal or the browser preview has focus, because a
terminal program may use `Ctrl+Tab` itself and a page in the preview gives Houston no key
release; click outside them first. In a web browser, the browser keeps `Ctrl+Tab` for its own
tabs, so bind another chord there or use the desktop app. A chord without `Ctrl`, `Cmd` or `Alt`
has no key to release, so it skips the list and opens the previous thread at once.

## Layout

The main area is a layout of columns of panes, each with tabs. The shortcuts below act on the
focused pane. All are rebindable and appear in the command palette under **Layout…**;
`Mod+/` lists them in a sheet.

| Shortcut (Linux and Windows)            | Command                                                            |
| --------------------------------------- | ------------------------------------------------------------------ |
| `Ctrl+\`                                | New pane to the right (not in a terminal)                          |
| `Ctrl+Alt+Shift+D`                      | New pane below (not in a terminal)                                 |
| `Ctrl+Alt+F`                            | Fill the window with the focused pane, or undo it                  |
| `Alt+Shift+Arrow`                       | Focus the pane to the left, right, above or below                  |
| `Ctrl+Alt+Shift+Arrow`                  | Move the focused tab to that side                                  |
| `Ctrl+Alt+Home` / `Ctrl+Alt+End`        | Focus the first / last column                                      |
| `Ctrl+Alt+R`                            | Cycle the column's width                                           |
| `Ctrl+Alt+E`                            | Arrange panes evenly (equal column widths and pane heights)        |
| `Ctrl+Alt+C`                            | Center the column                                                  |
| `Ctrl+Alt+[` / `Ctrl+Alt+]`             | Pull the pane into the left column / push it out to its own column |
| `Ctrl+Alt+O`                            | Workspaces overview                                                |
| `Ctrl+Alt+U` / `Ctrl+Alt+I`             | Focus the next / previous workspace                                |
| `Ctrl+Alt+Shift+U` / `Ctrl+Alt+Shift+I` | Move the focused tab to the next / previous workspace              |

On macOS the focus and move shortcuts use `Cmd+Option+Arrow` and `Cmd+Ctrl+Option+Arrow`, and
the workspace moves use `Cmd+Ctrl+Option+U` and `Cmd+Ctrl+Option+I`. Fill the window is
`Cmd+Option+F`. A dialog above the layout keeps its own keys.

**Move workspace up** and **Move workspace down** reorder the current workspace in the sidebar;
Settings ▸ Keybindings lists them as **Layout: Move Workspace Up** and **Layout: Move Workspace
Down**. They have a default chord only on macOS, `Cmd+Option+Shift+I` (up) and
`Cmd+Option+Shift+U` (down). On Linux and Windows they are unbound: add a binding in
**Settings ▸ Keybindings**, or run them from **Layout…** in the command palette. The workspace
heading's **…** menu and dragging the heading do the same.

## Terminal

The focused terminal receives its keys directly. Houston keeps these terminal-native
actions fixed:

- `Ctrl+C` copies a selection; with no selection it interrupts the running program.
- `Ctrl+Shift+C` copies a selection.
- `Ctrl+Shift+V` and `Shift+Insert` paste; middle-click pastes on Linux and BSD.
- History navigation uses `Shift+PageUp`, `Shift+PageDown`, `Ctrl+Shift+Home` and
  `Ctrl+Shift+End` when the program does not use the alternate screen.

A terminal command whose condition requires a non-terminal focus does not fire while the
terminal is focused; click outside the terminal or switch to another surface first.

## Diffs and lists

In a diff, `Ctrl+F` opens find, `Enter` and `Shift+Enter` move between matches, and `Aa`
toggles case matching. In Changes, `/` focuses the file filter and `J`/`K` move between
matches.

In the sidebar, `F2` renames the focused thread or workspace. `Up`, `Down`, `Home` and `End`
move between rows, `Left` and `Right` collapse or expand a section or move to its parent or
first child, and `Enter` or `Space` opens the focused row. While the search field has focus,
`Down` and `Up` move the highlighted result and `Enter` opens it. Holding the jump modifier
labels the first nine rows with their `Ctrl+1` … `Ctrl+9` shortcut. Drag a thread onto
a workspace heading to move it there, or onto **Closed** to close it.

## Usage

On the Usage page, `C`, `T` and `L` switch between Cost, Tokens and Limits, and
`Ctrl+Shift+1` to `Ctrl+Shift+4` select 24 hours, 7 days, 30 days and 90 days.
