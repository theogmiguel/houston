# Agent status

Houston learns what an agent is doing from the provider's structured stream, through its
provider adapter. It does not read terminal output to decide whether an agent is working,
waiting or finished.

## Thread status

A thread can show:

- **Connecting** — the run is starting or queued.
- **Running** — a turn is in progress.
- **Waiting** — the run is waiting on a child thread or on background work.
- **Needs you** — the agent asked a question.
- **Pending Approval** — the agent is waiting for you to approve an action.
- **Plan Ready** — the agent finished a proposed plan and waits for your decision.
- **Failed** — the last run failed and you have not seen the failure.
- **Ready** — the last run finished and you have not seen the result.
- **Back** — a held thread woke up.
- **Limited** — the provider reported a usage limit; the detail names the limit and, when
  the provider reports one, the reset time.

The same marks appear in the sidebar and the command palette: a turning ring for
running, a check for ready, a question mark for a question, a cross for failed, a clock
for back.

### Why a thread waits

A waiting thread shows one line with its most pressing reason, in the pane's tab bar and on
its sidebar row. When several apply, the first of these wins:

- **Question for you** — the agent asked a question; it clears when you answer or dismiss
  it. The line shows how long it has waited.
- **Approval for you** — the agent needs an approval; it clears when you approve or decline.
- **Stopping** — a Stop is in progress; it clears when the run ends.
- **Held · <provider> limit resets <time>** — an automatic resume is armed for the
  reported reset; it clears when the continuation starts.
- **Limited · resets <time>** or **Limited · reset not reported** — the last run stopped
  on a usage limit and nothing resumes it automatically; it clears when you resume or
  send a message, or when the limit clears.
- **Waiting on N subagents** — children are still working. Opening the line lists every
  waiting child with its state and elapsed time, and each row opens that child's thread.
  It clears when they finish or ask you something.
- **Waiting on another thread** — the run is blocked on work in another thread; it
  clears when that work lets it continue.
- **Queued · memory**, **Queued · compacting**, **Queued · workspace**, **Queued · after
  stop**, **Held · provider turned off**, **Queued · limit resets <time>** or **Queued** —
  a message you sent waits for the named hold; it clears when the hold releases or you
  start it with Send now.
- **Background work** — background tasks are still pending, or a command or monitor the agent
  is waiting on; the line names them and stops when they end. A command or monitor the agent
  merely started, such as a dev server or a watcher, is not a wait.

Times follow **Settings ▸ General ▸ Display ▸ Timestamp format**.

When a provider reports that it is retrying a request, the thread shows a **Provider retry**
row. A turn that stays in retries for 10 minutes without recovering is stopped and fails with
the retry's error. A wait the provider asks for before its next attempt, or a usage-limit
reset time it names, extends the limit by that wait; with Claude's usual backoff over its 10
retries the turn ends after about 13 minutes. A usage-limit retry still fails as a usage limit,
so the thread shows **Limited** and follows the usage-limit settings below.

Claude, Codex, OpenCode, Pi and the Mistral Vibe ACP agent report retries this way. Muse Code
shows its retries as notices, and Cursor, Grok, fx, Kiro, Antigravity and the other ACP
registry agents do not report retries, so this limit does not apply to them.

A child thread that is delegated work reports to its parent as well as appearing in its own
tab. Its question or approval request shows in the parent's pending approvals; the parent
answers there. With **Show Needs you** on, the parent's row answers it in place as well.

Background work ends with the agent process that started it. When a Claude process exits on its
own while its thread is idle, Houston records the background work it took with it, and a thread
that was waiting on that work gets a message naming it so the agent can restart what it still
needs. Houston records the same when it releases an idle agent session with background tasks
still running: the message says Houston released the idle session instead of saying the process
exited. **Settings ▸ Maintenance ▸ Continue threads after restarts** turns these messages off
along with the one sent after a restart; work nobody waited on is mentioned with the next
message instead.

After **Stop**, **Resume** in the composer asks the agent to continue with "Continue where
you left off." When the provider had not yet received the stopped message, Resume sends
that message again, with its context and attachments. A stopped compaction is not offered
for Resume; run it again.

With **Settings ▸ Threads ▸ Hold agent messages after Stop** on, a Stop you press also holds
every automatic run the thread would start later: agent messages, scheduled tasks, merge-queue
notes and anything else you did not start. Each held run waits in the composer's queued list
with the reason, and **Send now** starts it at once. Press **Resume** or send a message to
release them in order, behind your own run. A stop an agent makes through its MCP tools holds
nothing, and provider output is never held.

A message you sent that the provider had not confirmed receiving when Houston restarted waits
in the queue instead of being cancelled. The agent may already have acted on it, so check
before you release it. **Resume** releases it; another message you send runs first, then this
one is sent automatically. Discard it first if you are retyping it. A `/compact` that was
already running is cancelled; send it again to compact.

A turn Houston cannot start fails with the reason, and the thread takes your next message.
Messages queued behind it wait, as after any failed turn. When you replace a running turn and
the provider never stops it, Houston also closes the thread's provider session, unless that
session also serves other threads.

**Settings ▸ Threads** sets whether a hold and a resume follow usage limits: **Hold until
limits reset** parks a limited thread, and **Resume after usage limits** continues it when
the limit clears.

## Provider readiness

A provider can be installed and still unable to run. Settings, the model picker, first run
and a thread banner show one readiness state and one action:

- **Not installed** — the provider's executable or runtime is missing.
- **Turned off** — the provider instance is disabled in **Settings ▸ Providers**.
- **Signed out** — sign in with the provider again.
- **Credentials rejected** — the provider refused the stored credentials.
- **Out of usage** — the account reached its limit; the reset time is shown when the
  provider reports it. A limit on one model, such as Claude's weekly Opus limit, does not mark the
  provider out of usage; its other models stay ready.
- **Ready** — the provider can run threads.

A thread cannot start on a provider that is not ready. The refusal names the provider and
the reason, and the banner's action opens the page that resolves it. A fallback model can be
set in **Settings ▸ Threads** for new threads when the default provider is out of usage.

## Usage limits

Usage limits come from the provider, not from Houston's own accounting. Provider usage
windows, remaining allowance and reset times are shown in **Usage** under **Limits** and in
a thread's details card. A run stopped by a limit keeps its state and can be resumed after
the reset when the settings above allow it.

## Notifications

**Settings ▸ General ▸ Notifications** controls system and in-app notices when a thread
finishes, fails or needs you. See [Notifications](notifications.md).
