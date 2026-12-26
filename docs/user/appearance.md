# Appearance, typography and chat

**Settings ▸ App** controls how Houston looks, in its **Look** group. **More** under that group
opens the Look screen with the rest of the appearance settings. Composer settings are under
**Writing** and diff settings under **Diffs**, on the same tab.

## Themes

**System**, **Dark** and **Light** choose the appearance. Light and dark each have their own
theme, and the **Theme** row names the one in use (both, when they differ).

### Theme gallery

The **Theme** row opens the gallery, with a **Light** grid and a **Dark** grid. Choosing a tile
applies that theme to that appearance at once and leaves the other one as it is. The arrow keys
move within a grid. To set both at once, use **Change theme** in the command palette.

**New theme** offers:

- **Start from the current one**: opens the theme editor with a copy of the theme in use.
- **Import a file**: takes a VS Code or Houston theme file, dropped, chosen or pasted as JSON.
  When the file matches a theme you already have, you choose **Update existing** or **Keep both**.

The **…** button on your own themes offers **Edit**, **Duplicate and edit**, **Export** and
**Delete**. Deleting a theme in use puts the Houston theme back for that appearance. A theme with
both a light and a dark palette appears in both grids, and **Edit** opens the palette of the grid
you chose it from.

**Search themes** filters your themes by name and searches the community themes on
[Open VSX](https://open-vsx.org). **Add** installs one and applies it. Houston contacts Open VSX
only while you type a search.

### Edit on screen

**Edit on screen**, above the Look group or in the command palette as **Edit theme on screen**,
closes Settings and docks the theme list beside your threads. Choosing a theme repaints the app
right away. **Keep** saves it; **Cancel** or `Esc` restores what you had.

### Custom CSS

For a change that colors cannot make, open **Custom CSS** in the theme editor. The CSS is saved
with the theme, applies after Houston's own styles on web and desktop, previews as you type, and
is included when you export or import the theme. It holds up to 20,000 characters; the editor
shows the count when you go over, and the theme is not saved until it fits. Use `.dark` or
`:root:not(.dark)` to target one appearance.

Custom CSS cannot load files, so a theme from another person or an agent cannot send what is on
your screen to another site. `@import`, `image-set()` and `url()` are ignored, except `url()`
with a `data:` address or an `#id`. A declaration that contains a backslash is ignored too, and
so is an at-rule Houston cannot check. Only the affected declaration or rule is dropped; the
rest of the theme still applies.

Class names in the app change between releases. For rules that keep working, target `data-slot`
and other `data-` attributes, such as `[data-chat-header]` or `[data-slot="button"]`. Panes and
tabs have `[data-layout-tab-bar]`, `[data-layout-pane-tab]` (the selected tab has
`aria-selected="true"`) and `[data-layout-pane-content]`. Some app
rules are more specific than yours and need `!important`. CSS cannot reach terminal text, the
file tree or diff internals; use theme colors for those.

If a rule hides something you need, pick the Houston theme in the gallery, or run
`houston theme set houston` on the machine that runs the server. `houston` is the default look
with no theme; a built-in theme id such as `grove` works too.

### Ask an agent

An agent running in a thread on this machine can restyle Houston for you. Ask it to change the
look, for example "make the chat header taller", "give Houston a solarized theme" or "switch me to
dark mode". It publishes a theme with colors and CSS on the server and switches the web and
desktop clients of that server to it, or switches them to light, dark or system mode. It can
only change the server it runs on, and only from a thread with full access or the default
access mode. The agent cannot see the result, so it works in small steps and asks how it looks.
Ask it to switch back to the default look to undo a change, or use the steps above.

The Look screen sets **Contrast**, **Glass opacity**, **Animations**, **Environment
identification**, **Chat width**, **Effort display**, **Render math**, **Load web images and
media automatically**, **Website icons**, **Word wrap** and whether
branch and worktree controls also stay below the composer once a thread has started (off by
default; the tab bar and thread details name both). **Thread
rows** opens an editor for what each sidebar thread card shows; see
[Threads and workspaces](threads-and-workspaces.md).

**Environment identification** shows a Dev or Nightly pill beside the name in the sidebar
header, on by default. Release builds show no pill. **Chat width** sets the width of the message
timeline: Comfortable, Wide or Full.

**Animations** is on by default. Turning it off stops menu, dialog, list and layout motion
across the application, as the system's reduce-motion setting also does. Panels and drawers
open and close without animation either way.

**Load web images and media automatically** is off by default: an image, video or audio file that
a message, pull request body, issue or Markdown preview links from the web shows its kind, host
and description with a **Load** button, and nothing is requested until you use it. Loading one
loads that address alone, and it stays loaded until the window closes. Files in your project,
attachments, and media the server fetches from your source control host load as always; if the
server cannot fetch one, loading it straight from the host asks first. Turn the switch on to load
everything as soon as it is shown.

**Website icons** is on by default: a link in a message, a preview tab and a tool call show the
icon of the site or connector they name, asked from Google's icon service or from the site
itself. Turn it off and a generic icon shows instead, with no request.

**Word wrap** wraps long lines in code blocks, diffs and file previews. It is off by default, so
long lines scroll sideways; diffs and file previews also have their own wrap toggle.

## Custom frontend

To run the desktop app on a UI of your own, or to watch an agent's edits live, see
[Custom frontends](custom-frontends.md).

## Layout

The layout settings at the bottom of the Look screen are saved on this device and apply to every
project. **Your layout** is the arrangement a new chat opens into: a chat with a terminal below it
by default, which you can rearrange in the editor and **Reset**. **Behavior** sets:

- **Terminal**: below the chat (default), in a new tab or in a new column.
- **Side pane**: beside the chat (default), in a new tab or at the end of the strip. This is where
  diffs, files, the browser and pull requests open.
- **Side pane opens on**: last used (default), Diff, Files, Browser or Pull request.
- **New tabs**: after the current tab (default) or at the end.
- **When it doesn't fit**: what happens when a new pane has no room. **Shrink, then scroll**
  (default) narrows columns down to 420px and then scrolls, **Always shrink** keeps every column in
  view, and **Always scroll** keeps column widths and scrolls. In every mode the columns together
  are at least as wide as the window.

On macOS, **Three-finger swipe** moves one column, or one workspace up or down, per flick.

## Privacy mode

**Settings ▸ App ▸ Window ▸ More ▸ Privacy mode** hides personal data on screen, for recording or sharing
your screen. While it is on, a **Privacy on** pill with a red dot sits next to the Houston name at
the top of the sidebar, or next to the sidebar button when the sidebar is closed, and never covers a
page header; click it to turn privacy mode off. The shortcut `Ctrl+Alt+Shift+P` toggles it too, and the setting
is saved on this device.

Houston replaces:

- paths under your home directory with `~`, so `/home/theo/Houston` reads `~/Houston` and
  `C:\Users\theo\repo` reads `~\repo`
- e-mail addresses with `‹e-mail›`
- account names with `‹account›`: your operating-system user name, your source-control logins and
  the e-mail of each signed-in provider account that Houston already knows
- tokens with `‹token›`: GitHub (`ghp_`, `gho_`, `github_pat_`), `sk-` keys, Slack (`xoxb-`,
  `xoxp-`), AWS access keys, and the long value after `token=`, `key=` or `Bearer`

Masking changes only what the window draws, in messages, tool calls, thread titles, project
and file paths, diffs, settings, toasts and the window title. Threads, files and what an agent
receives keep the real text, and the copy buttons copy the real text. Selecting masked text and
copying it also copies the real text, with a response's Markdown (lists, code fences, tables) intact. Text you type, such as the composer, is never masked. The
comment button that appears on selected response text is hidden while privacy mode is on, because
a comment quotes the text on screen.

Terminal output is not masked: a terminal prints what its process writes, so a note at the bottom
of the terminal says so while privacy mode is on. The same holds for the embedded browser's pages.
Names shorter than three characters and secrets in a format Houston does not recognize are not
masked, so check a recording before you share it.

## Typography

**Interface font** and **Code font** under **Look** set the interface font and size, and the font
used by code blocks, diffs and file previews. The **Text** section of the Look screen has the same
two. **Separate fonts** adds independent prompt and
terminal fonts. Each font picker has a reset button. A font must be installed on the machine; Houston does
not download fonts.

## Chat

**Settings ▸ App ▸ Writing** controls the composer:

- **Format text as you type** shows formatted Markdown as you type in the thread composer. When
  the cursor is on styled text, its Markdown shows instead, such as `**bold**`, and the
  markers edit like any other text: delete them to remove the style, or change `**` to `*`
  for italic. The style updates when the cursor leaves. Styled text that contains or touches
  literal Markdown characters, such as a bold `path\` or `2*3`, keeps its styling without
  showing markers; use the formatting shortcuts or turn the setting off to edit those ranges.
- **Send with** chooses whether Enter sends, Enter sends until the prompt has a line break and
  then `Ctrl+Enter` sends, or `Ctrl+Enter` always sends.
- **Show skills in slash menu** adds skills to the `/` menu; `$` always lists them.
- **Follow-up behavior**, under **Settings ▸ Threads ▸ While running**, sets what a message sent while the agent works does: **Queue**
  sends it when the turn ends, and **Steer** redirects the running turn, or queues the
  message when the provider cannot steer.

The composer's send menu also offers **Queue message**, **Steer message** and **Interrupt
and send** while a turn runs. See [Threads and workspaces](threads-and-workspaces.md#the-composer).

## Diffs

**Settings ▸ App ▸ Diffs** sets the diff layout, whether whitespace-only changes
are hidden by default, whether files start expanded or collapsed, and the diff colors.
**Open pull requests and changes panels proactively** opens the matching panel when an agent
finishes, except in layout panes and narrow windows.
