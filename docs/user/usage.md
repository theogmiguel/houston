# Usage

Open **Settings ▸ Agents ▸ Usage** or press `Ctrl+U` to see token totals and API-equivalent
costs for the threads Houston runs on this machine.

Choose **24 hours**, **7 days**, **30 days** or **90 days**, and switch between **Cost**,
**Tokens** and **Limits**. The provider filter hides providers you do not want to see.
**Refresh** reads the current window again.

## History retention

**History retention** in **Settings ▸ Agents ▸ Usage** sets how many days Houston keeps saved
Usage records for transcripts a provider has since removed. The range is 1 to 365 days;
**Keep all available history** uses the supported maximum of 365 days, and **Reset** restores
the default of 365 days. The control shows the value currently in effect.

Shortening the window deletes older saved records on the next Usage refresh. Houston asks for
confirmation before applying a shorter window because deleted records cannot be recovered.
Lengthening the window affects later refreshes only: it does not restore records already deleted
and never invents usage that a provider no longer keeps. This setting does not delete provider
transcripts.

## What it counts

Houston reads the usage records the providers already keep on this machine. Prompt text,
tool output, file contents and file references are not retained for Usage; it keeps token
counts, model and session identifiers, reported costs and the project association.

The page reports empty, missing or unreadable sources instead of a zero total. A provider
whose records cannot be read is named. Costs are estimates at API prices, not a bill,
subscription charge or remaining allowance.

Published prices come from LiteLLM's public model catalog, downloaded from GitHub and cached
locally. A failed download preserves the last valid catalog. The catalog request carries no
usage data. A provider-reported cost is used when present; records without usable prices
still contribute tokens and are marked unpriced.

Claude cache writes are priced by their lifetime: one-hour writes at the catalog's one-hour
write rate and five-minute writes at its standard write rate. A model without a published
one-hour rate is priced at the standard rate. Cache write tokens are shown as one count.

## Model prices

**Model prices** opens the price table. You can add a model price, map a model name to
another model's price, and apply the table to the environments you select. A mapping and
override apply to past and future usage on those environments. A custom cache write price
applies to both cache lifetimes.

## Limits

**Limits** shows the subscription windows each provider reports: remaining allowance,
reset time and whether you are ahead of, on or under pace. It also shows shared or external
usage, such as ChatGPT shared usage, when the provider exposes it. A provider that reports
no limits is named in a line under the windows rather than shown as unlimited, and an account
whose limits could not be read is named with the reason. Antigravity shows limits for a Google
browser sign-in on Antigravity 1.5.22 or newer, read by running its own `agy usage` command with
that instance's sign-in; older runtimes and other sign-in methods are named with the reason. Its
tokens and cost still come from Antigravity's local history.

Each account of a provider is listed with its own plan. Claude shows the session window, the
weekly window for all models and a weekly window for each model with its own limit. A window
whose reset time passed after the last reading shows as empty of use until the next reading
reports its new period. Reset countdowns advance every minute without a refresh.

### Usage button

The **Usage** button in the sidebar footer, beside **Settings** and the theme button, opens
**Settings ▸ Usage** (the Usage page on a phone). Hovering it, or focusing it with the
keyboard, shows the remaining allowance of each account: the window, the share left, a bar and
the time to reset. The tooltip lists at most four rows, fewer in a short window or at a larger
interface font, and ends with **and N more** when rows were left out. An email in an account
name is redacted. With no limit source or no readable limits, the tooltip reads **Usage**.

Limits come from the provider account. Houston does not throttle, stop or extend a provider
limit; a limited thread is reported and can be held or resumed from **Settings ▸ Threads**
and the thread's own banner.

With **Hold until limits reset** on, an automatic turn on a thread whose latest run on that
provider failed with a usage limit and whose reported reset is still ahead waits in the thread's
queue instead of starting and failing. Automatic turns are sub-agent results, agent messages,
background and restart notes, pull-request and merge-queue notes, scheduled tasks and limit
resumes. A message you type, a Slack answer and a task run you start are never held and never
wait behind a held item. **Send now** starts a held item at once.

At the reported reset, **Resume after usage limits** starts its continuation first and the held
items follow in queue order; without it, the held items start at the reset. A reset release does
not end a **Stop**: after you press Stop, automatic starts still wait for Resume or a message. A limit whose reset
time the provider does not report creates no hold or automatic resume for that thread, and its
error says that the provider did not report when the limit resets; an account-wide hold from
**Also hold threads that have not hit the limit** still applies.

**Also hold threads that have not hit the limit**, under **Hold until limits reset**, extends the
hold to every thread on a provider instance whose account is inside a known limit window: a
reported window at 100% with a reset ahead, or a recent limit failure on that account. Automatic
turns on any of its threads wait, and so do new sub-agents; a held sub-agent creates no worktree,
and `delegate_task` returns `status: "queued"` with the reason and reset. A weekly limit that
applies to one model holds only that model. A message you type still starts.

While a hold exists, Houston asks that provider for its own usage reading every 15 minutes and
sends nothing else; the reading goes only to the provider instance you configured. When no reset
time is known, or the reset passed but the provider still refuses, Houston releases one held item
as a test after 15, then 30, then every 60 minutes. A successful test releases the rest in queue
order; a limit failure waits and retries. A hold with no reported reset is marked overdue after
three failed tests or 15 minutes past its next test release; a hold with a reset time ends at
that reset. The state survives a server restart. Providers that report
no limit windows cannot be held this way and are named in the setting's description; Antigravity
is held only while it reports limits. One provider account used from two channels, or from the Windows Subsystem for Linux
backend, is tracked separately by each server, so a limit seen in one is not known to the other.

**Failover** (Settings ▸ Labs) is the other answer to a limit: instead of holding, the thread
continues on a fallback provider instance and model you choose in **Settings ▸ Providers**. It
applies to a usage limit and to an expired sign-in, not to a transport error, which keeps its
retry. At the configured share of the usage window (90% by default) the agent on the primary
writes a handoff note and the thread switches before the limit stops a turn; a hard limit or an
expired sign-in switches at once. The thread carries its context: the native session when the
provider and window allow it, otherwise the note or Houston's recent-conversation handoff, and
the original transcript stays readable. The switch and the return are shown in the thread's
timeline, and the model chip marks a thread running on its fallback. After the primary resets,
the thread returns to it at the next boundary - your next message or a new sub-agent - never in
the middle of a turn. When the fallback is also limited, the thread holds until either account
resets and tries no third target. A fallback on the primary's own account is refused. New
sub-agents inherit the policy at creation, and a thread can override or turn it off in **Thread
details**.

## Load

**Hold new sub-agents under load**, in **Settings ▸ Threads**, makes new sub-agent work wait
instead of starting when too many runs are active or the machine is short of memory. It is off
by default. Held work is a delegated child, a thread an agent launches, a new round sent to a
sub-agent and a sub-agent's continuation. A message you type, a task run you start and a result
delivered to a parent thread always start.

**Concurrent runs** is **Auto** by default and sets the ceiling from installed memory: one run
per 6 GB, so 5 on a 30 GB machine and 2 on 16 GB. You can set 1 to 32. The row shows the current
value and how many runs are active. A run counts while it is starting, running, or waiting on
something other than you; a run waiting on your answer does not count.

A held sub-agent shows **Waiting**, and its tooltip names the reason: how many runs are active
against the ceiling, or the share of memory available. A held sub-agent creates no worktree
while it waits, and `delegate_task` returns `status: "queued"` with the reason.

Houston releases held work oldest first, one start every 20 seconds, while the count is below
the ceiling and memory has room. Turning the row off releases it in the same order and pace.
A hold older than 30 minutes is marked overdue and its parent receives one message saying the
child still waits and can be cancelled.

Memory pressure is the machine's available memory against its total; swap use alone never
counts as pressure. Below 10% available is high pressure. An unreadable memory reading is
skipped, logged once, and treated as no pressure. On Windows Houston reads only available
physical memory, so there is no pressure signal there and the ceiling alone holds work. The WSL
backend is a separate machine: it sees only its own virtual machine, so its ceiling and pressure
do not describe Windows or another Houston server on the same computer.

## Memory

Turn on **Memory** in the thread details checklist to see the machine's memory left in the
thread details card. The row reads like every other usage row: the bar and percentage are the
share of machine memory still available, and a low value takes the same emphasis as a low usage
limit. The tooltip shows the used and total memory and, when the server can attribute it, the
memory held by this thread's agent and its sub-agents.

The server samples memory only while the row is visible, about every five seconds, and stops
when the thread details card closes. On Linux the machine figures come from `/proc/meminfo` and
honour the agents' slice limit when it is readable; a cgroup limit is never treated as swap
pressure. Agent memory is the resident memory of the thread's agent process tree, including its
sub-agents. A process shared by several threads is counted once, never as a separate figure for
each.

Windows reports available physical memory from the operating system, so there is no memory
pressure signal there and the thread's own share is not shown. The WSL backend is a separate
machine: its figures describe only its own virtual machine, not Windows or another Houston
server on the same computer. Nothing about processes, paths or prompts leaves the machine.

## Agent memory limits

Each agent on a Linux host runs in its own systemd scope inside the agents slice. The slice
bounds every agent together; **Agent memory limit**, in **Settings ▸ Threads ▸ Load**, also
bounds one agent's scope. Auto is 8 GiB, a number sets 1 to 1024 GiB, and Off removes the
per-agent bound. A scope at its limit gives up swap, so the ceiling is real memory rather
than memory plus swap: agent memory is never swapped, and under host memory pressure other
programs swap sooner. While the limit is on, the slice's soft throttle is lifted so a scope
at its ceiling is stopped instead of stalling every agent.

The terminal, the preview browser and an agent server shared by several threads are exempt.
Every OpenCode server is shared, and so is a Codex app-server unless its instance is linked
to an inference server; the slice still bounds them, and a shared server is never stopped for
one thread.

When a turn fails after an out-of-memory kill, the message names which bound was reached:
the agent's own limit, the shared agents limit, or the machine. The machine message also
covers a host OOM the kernel does not attribute to a limit. On systemd older than 256 the
server cannot read a scope's peak memory, so without a captured local OOM event it reads the
kill as the machine. A per-thread Codex app-server keeps running after a killed command, so
that command reports its own failure and the turn carries no limit message.

On Windows no per-agent limit is enforced: there is no cgroup, and a job object would fail
allocations instead of choosing a victim; the row says so. WSL follows its distro: enforced
when that distro runs systemd with the memory controller delegated to the user manager,
otherwise the row names the refusal. A Linux host on cgroup v1, or whose systemd user manager
lacks the memory controller, is likewise named instead of pretending to bound.

**Stop agents under memory pressure**, in the same Load settings, is a second bound for the
whole machine. Every five seconds Houston reads the host's memory pressure and the agents
slice's. When both stay at 10% or more for a minute while less than a tenth of RAM is
available, it stops one eligible single-thread agent scope holding at least 512 MiB of
anonymous and shared memory. An idle scope is preferred, the largest of those, so the stop
loses as little work as possible; when every eligible scope is running it stops the largest
running one. Page cache does not count, since a kill does not return it, and a server shared
by several threads (every OpenCode server, and a Codex app-server unless its instance is
linked to an inference server) is never chosen: stopping it would end every thread it
serves. The stopped scope's thread gets a notice explaining the stop, and a running turn
also fails with "Stopped for machine memory pressure", naming the pressure measured and the
10% threshold. One scope is stopped per minute and at most three per episode; five minutes
below the threshold end the episode and start a fresh budget. The switch ships off until a
measurement shows it stops only under synthetic overcommit. systemd-oomd, where it runs,
keeps its own policy and may act first under an acute spike; Houston changes none of its
configuration. On Windows the row says the stop is not available, because the system reports
no pressure files.

## Breakdowns

The breakdown groups usage by model or by time, with tokens, cost and share. The year view
keeps daily totals for up to 365 local calendar days and follows the history retention window
when that is shorter; its colour always represents daily cost, even when another metric is
selected. Select a day to filter the breakdown; clear the day to return to the whole window.
