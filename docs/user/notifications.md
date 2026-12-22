# Notifications

**Settings ▸ Threads ▸ Notifications** has one row per kind of event. Each takes **Stay quiet**,
**Notification**, **Sound**, or **Notification and sound**, and applies to this device while
Houston is open.

- **Question or approval**: a thread has a pending question or approval. With notifications on,
  a root thread that is still waiting after 30 minutes gets one reminder. A sub-agent's question
  notifies the same way only while its coordinator is not running. A request that an existing
  notice already announced is not announced again.
- **Finished or failed**: a thread finishes or fails.
- **While Houston has focus**: **In-app notice** shows a toast when another thread finishes,
  fails, or needs you; **Show nothing** does not.

Everything is quiet by default. Until you choose a value for **Question or approval**, it follows
your earlier notification settings, so upgrading does not remove an alert you had.

A system notification shows the thread and its project. Clicking it raises Houston, opens
the thread and focuses its tab. A newer notification for the same thread replaces
the previous one where the desktop supports it. If the desktop refuses notifications,
Settings names the reason and sound-only stays available.

In-app notices for a finished thread dismiss after a few seconds; a needs-you notice stays
until opened or dismissed. A thread that is already on screen only changes its status
indicator.

Child threads report to their parent; the parent receives the pending approval or question.
The sidebar status marks are described in [Agent status](agent-status.md).

**When notices cannot be sent.** Notices come from the Houston window that is connected to
the server. Closing the window to the tray keeps them working, but quitting the host stops
them, and with no window connected to the server no notice can be shown. A browser tab
without permission to show system notifications falls back to sound when the notification
style includes it. In-app notices need the window to be open and focused.
