# Context

A thread's **details** card shows its context use when you turn on **Context** in the card's
right-click menu and the provider reports it: tokens used, the limit and the percentage left. The
latest completed reading is kept while the agent works and is replaced after compaction.

**Settings ▸ App ▸ Labs ▸ Context window indicator** adds a small meter to the composer. It is
optional and off by default. The meter stays visible while the thread has a context reading
and turns into a warning from 80% of the window used.

## What it reads

The used figure is the provider's latest context snapshot for the run, including input,
cache and output tokens. It is not the cumulative usage across the whole thread.

A context limit reported by the provider takes priority. Otherwise Houston uses the model
catalog's input context size. A session-specific override that the provider does not report
cannot be detected. A model with an unknown limit shows its token count without a
percentage.

## Automatic compaction

For Claude threads, the meter's details say where the thread compacts automatically.
**Settings ▸ Connections ▸ Agents ▸ Claude ▸ Auto-compact after**, when set, decides it: Houston passes it
to Claude as `CLAUDE_CODE_AUTO_COMPACT_WINDOW` and as `autoCompactWindow`. When it is empty,
Houston reads the window from Claude's own configuration: the variable from a `--settings`
launch argument, then from Claude's settings files, then from the environment; then the
`autoCompactWindow` settings. With auto-compaction off (`DISABLE_COMPACT`,
`DISABLE_AUTO_COMPACT` or `autoCompactEnabled: false` in those places) the details show no
compaction point.

Houston does not read Claude's managed policy settings or the `autoCompactEnabled` switch in
Claude's global configuration file, so a window or an off switch set there is not shown.
Other providers choose their own compaction point and Houston does not show it.

## Compacting a stale thread before it wakes

**Settings ▸ Connections ▸ Agents ▸ Claude ▸ Compact stale threads on wake** is off by default. When it
is on, a Claude thread whose context is at or above Claude's own auto-compact point and whose
prompt cache has expired is compacted before its next turn starts, whatever woke it: your own
message, an agent message, a delegated result, a usage-limit resume, a background completion,
a restart note, a continuation, a pull-request update, an answered card or child question, a
scheduled task, a task run, a Slack answer or a merge-queue update.

The waking message is kept unchanged. It shows **Waiting for compaction**, waits for the
compaction, then runs in its place. A warm thread, or one below the auto-compact point, starts
directly. A second delivery of the same message creates no second compaction.

Side threads, Claude's own sub-agent threads, turns the provider already started, steering, a
fresh-context restart and a restart of an active run are not compacted this way. Other
providers report no prompt-cache expiry, so no compaction is attempted for them; the setting
appears only under Claude. With the switch off, the composer's own before-you-return
compaction is unchanged, and a thread at or above the server's threshold is left to the server
when the switch is on.

## Why a thread compacted

The timeline's compaction row says why the thread compacted and how large its context was
before it did:

- **Compacted before the cache expired** — Houston compacted an idle thread before its
  provider prompt cache expired.
- **Compacted when you returned** — Houston compacted before sending the message you left
  while the thread was idle.
- **Compacted before …** — a stale thread compacted before the turn that woke it started, such
  as a delegated result or a scheduled task.
- **Compacted on request** — you asked for the compaction.
- **Compacted by Claude at … (inside a long turn)** — Claude compacted on its own during a
  turn. The size is the context it held before compacting; Claude reports when it ran without
  Houston asking.

Threads compacted before Houston recorded a reason keep their earlier wording.

## Coverage

The card appears for providers that report token usage. A provider that reports no context
figure is named by the absence of the row, not shown as zero. Model changes appear after the
next completed response.

## What leaves the machine

The figure comes from the provider's own structured report or from the model catalog.
Houston does not read prompt text or terminal output for it. The catalog request carries no
conversation data, model selection or session identifiers.
