# Custom frontends on desktop

Try an agent's UI changes in your everyday Houston window, or use a build of your own fork.
Switching frontends reloads the window. Your servers and running agents keep working, and the
desktop app keeps its connections and preferences. Save any unsent work first.

> **Only use code you trust.** A custom frontend runs with your desktop permissions. It can read
> conversations, access connected environments and run commands. That includes changes made later
> by agents and other contributors. Houston is provided without warranty, so use custom frontends
> at your own risk.

Nothing leaves your machine when you use a custom frontend. A development server on your LAN or
tailnet is a fetch you chose, from an address you typed; Houston sends no telemetry about it.

## Choose a frontend

Open **Settings ▸ App ▸ Look ▸ More ▸ Custom frontend** in the desktop app and choose **Choose…**. The
command palette offers the same picker as **Custom frontend ▸ Configure…**, and the **View** menu
as **Use Custom Frontend…**. Paste a development server URL or a build folder path, then choose
**Trust and Use**. Houston remembers this choice on this device. Only this native window can
choose a frontend; the page it loads cannot.

- **Live edits**: in a Houston checkout, run `pnpm dev:web` and paste the **Local** URL. React and
  CSS changes usually appear without a page reload. Changes outside a component can reload the
  whole window.
- **Built files**: paste the full path to the folder containing `index.html`, such as
  `~/projects/houston/apps/web/dist`, or choose **Browse…**. Houston watches the folder and
  reloads when `index.html` changes, which every build rewrites.

The URL option needs Houston's Vite plugin, which the `apps/web` dev server includes. For other
build tools, use a build folder.

## Watch your agent's edits live

If an agent is editing Houston on the same machine, paste this into its thread.

```text
I want to see your UI edits live in my running Houston desktop app.
Reuse the Vite server for the worktree you're editing, or start one
with `pnpm dev:web` from that worktree's root. Don't start a backend.
Send me the exact Local URL as soon as Vite is ready, and keep Vite
running while you work.
```

**If you're an agent following this guide**, send the URL with instructions to open **Settings ▸ App ▸ Look ▸ More ▸ Custom frontend ▸
Choose…** in the desktop app, paste the URL, and choose **Trust and Use** if the user
trusts the checkout. For [Tailscale or LAN](#connect-over-tailscale-or-a-lan), also send the
fingerprint that the server terminal prints so the user can compare it before confirming.

## Run your own fork

Check **About Houston** for your installed version and start your branch from the matching release
tag. The installed app supplies the desktop bridge and the local server, so a newer frontend can
expect features it does not have yet.

From the root of your checkout:

```sh
pnpm install
pnpm --filter @houston-app/web dev:built
```

After the first build, choose **Settings ▸ App ▸ Look ▸ More ▸ Custom frontend ▸ Choose…** and browse to
`apps/web/dist`.
Leave the command running to rebuild on edits. For a one-off build, run `pnpm --filter
@houston-app/web exec vp build`.

Keep these parts of the web app intact when customizing it:

- Put `index.html` at the root of the build folder and keep asset URLs relative to the origin, such
  as `/assets/app.js`. Desktop serves the files at its own `houston://app` address.
- Keep desktop hash routing so reloading a thread returns you to that thread.
- Let the desktop bridge supply the backend address. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset,
  and check that the installed app supports any new bridge method before you call it.

## Connect over Tailscale or a LAN

On the other machine, run `pnpm dev:web --share` for Tailscale and use the HTTPS address of the
shared web server. For a trusted LAN, run `pnpm --filter @houston-app/web exec vp dev --host <LAN-IP>` and
use the **Network** address. Only expose a development server to people you trust. Prefer HTTPS or
Tailscale: plain HTTP leaves source code and hot reload traffic visible to the network.

Paste the server's root URL, without a path, pairing code or query string. Houston accepts private
network addresses only. Compare the fingerprint it shows with the one the development server prints
in its terminal, and cancel if they differ. The server proves its identity with a key kept for that
checkout, and signs every file it sends. A different checkout at the same address, or a response
that was altered on the way, is refused. A new identity at a saved address needs your approval
again.

## Switch back or recover

While a custom frontend runs, **Use bundled** in **Settings ▸ App ▸ Look ▸ More ▸ Custom frontend** and
**Custom frontend ▸ Restore bundled frontend** in the command palette clear your saved choice.
**View ▸ Restore Bundled Frontend** does the same. The desktop app owns the menu, so you can use it
even when the custom page is blank or stuck. Houston's own crash screen and the
load error page also offer **Use bundled frontend**. Restoring works even when the settings file
cannot be written.

If the current build disappears, the window shows an error page and reloads when `index.html`
returns. Choose **Try again** after fixing a failed load.

If the development server stops, the window keeps the last page it loaded and reloads when the
same checkout's server is back. Restarting Vite therefore does not drop you back to the bundled
frontend. If the saved source is missing, or its identity changed, at startup, Houston opens with
the bundled frontend. The **View** menu still shows the saved source and says it is unavailable.
Once it is available, reopen **Use Custom Frontend…** and confirm the prefilled value.
