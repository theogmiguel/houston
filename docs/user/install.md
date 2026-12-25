# Installing Houston

Houston is a desktop app with a local server. The app starts, or attaches to, one server
for its channel; the server owns threads and agent runs, so closing the window does not
stop them.

## Requirements

| System          | Published artifacts    | Notes                                     |
| --------------- | ---------------------- | ----------------------------------------- |
| Linux, x86_64   | `.deb` and `.AppImage` | glibc 2.35 or newer                       |
| Linux, ARM64    | `.deb` and `.AppImage` | glibc 2.35 or newer                       |
| Windows, x86_64 | NSIS `.exe`            | Windows 10 or 11; not Authenticode-signed |
| Windows, ARM64  | none                   | no installer is published                 |
| macOS, ARM64    | `.dmg`                 | macOS 12 or newer; not notarized          |
| macOS, x86_64   | `.dmg`                 | macOS 12 or newer; not notarized          |

The AppImage needs the FUSE 2 runtime (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04 and
newer). The `.deb` installs with your package manager. Other glibc distributions are best
effort; Alpine, NixOS and the BSDs have no official build.

You also need at least one provider configured. Houston runs the provider; it does not
provide an account for it.

## Installing

Download the current release from
[GitHub Releases](https://github.com/theogmiguel/houston/releases). On Linux, make the
AppImage executable and launch it, or install the `.deb`. On Windows, run the installer
from the Start menu. SmartScreen may warn because the Windows installer has no Authenticode
signature; updates are verified against the release's checksums. On macOS, open the `.dmg`
and drag Houston to Applications; see [macOS](#macos) for the first launch.

Houston keeps its data under the channel directory's `v2` child: `~/.houston/v2` for the
release channel on Linux, `%USERPROFILE%\.houston\v2` on Windows. A development build uses
its own channel and does not touch release state. macOS uses `~/.houston/v2` as on Linux.

### Linux

AppImage and `.deb` downloads are available for x86_64 and ARM64. Check your architecture
with `uname -m`: for `x86_64`, choose a file ending in `x86_64.AppImage` or `amd64.deb`; for
`aarch64`, choose `arm64.AppImage` or `arm64.deb`.

To launch an AppImage, open a terminal in its download folder and run the commands below,
replacing the filename with the exact one you downloaded:

```bash
chmod +x ./Houston-x86_64.AppImage
./Houston-x86_64.AppImage
```

### macOS

Choose `Houston-<version>-arm64.dmg` for Apple silicon and `Houston-<version>-x64.dmg` for an
Intel Mac; **About This Mac** names the chip. The app is not notarized, so the first launch is
blocked: open **System Settings ▸ Privacy & Security** and choose **Open Anyway** under the
message about Houston, or clear the download's quarantine in a terminal:

```bash
xattr -dr com.apple.quarantine /Applications/Houston.app
```

## Providers

Add and configure providers in **Settings ▸ Connections ▸ Agents**. Houston can run threads with:

| Provider            | Notes                                             |
| ------------------- | ------------------------------------------------- |
| Claude              | Anthropic's Claude Code                           |
| Codex               | OpenAI Codex                                      |
| Cursor              | Cursor's agent                                    |
| Grok                | Grok                                              |
| fx                  | fx                                                |
| Kiro                | Kiro CLI; run `kiro-cli login` to sign in         |
| OpenCode            | OpenCode                                          |
| Antigravity         | Google Antigravity                                |
| Muse Code           | Muse Code                                         |
| Pi                  | Pi                                                |
| ACP registry agents | Agents Houston discovers through the ACP registry |

Each row shows whether the provider is installed, turned off, signed out, has rejected
credentials or is out of usage, with the action that resolves it. Sign-in belongs to the
provider; Houston never asks for your provider password.

An agent can also use MCP servers of its own. When one of them needs a sign-in, the thread shows
a notice with **Sign in**. Houston opens the provider's sign-in page in your browser; after you
approve, paste the address the page ended on back into the notice and choose **Continue**. Claude
and Codex support this; for another provider the notice stays plain text naming the provider. The
address is sent only to the server that runs the thread, which validates it and hands it to the
agent's own local sign-in listener. Houston keeps no copy; a rejected address stays in the field
and is never repeated in the error or logged.

Antigravity is reached only through its `agy` CLI, as an ACP runtime where Houston identifies
itself as Houston, and through `agy usage` for limits. The runtime Houston installs offers
Claude and GPT models only to editors Google allowlists, so Houston lists the Gemini models it
offers.

## First run

With no project added, Houston shows **Pick a folder to work in**:

- The folders where Claude Code or Codex already worked on this machine, latest first. Choosing
  one adds it as a project and opens a thread in it. The search reads this machine only.
- **Choose a folder** adds an existing folder as a project.
- **Clone a repository** clones a Git URL to a chosen machine and location.
- **No project** opens a thread with no project.
- The information button beside the agents' status says where prompts go and reopens **Set up
  Houston**, the setup wizard.

The wizard has three steps: **Set up Houston**, **Connect your agents** (choose a provider to
start coding) and **Import your projects** (import projects and conversations from Claude
Code and Codex on the selected computers).

The server listens on this machine only unless network access is turned on in
**Settings ▸ Connections ▸ Access**. Each agent sends your prompts and the files it
reads to its own provider. See [Privacy and diagnostics](privacy.md).

## Platform differences

| Feature              | Linux                                                                 | Windows                                                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Updates              | Verified download, then install                                       | Verified download, then the NSIS installer                                                                                                                                                                   |
| Native notifications | Supported by the desktop notification service                         | Supported                                                                                                                                                                                                    |
| Keep in tray         | Available when a tray exists                                          | Available when a tray exists                                                                                                                                                                                 |
| WSL backend          | Unavailable                                                           | Experimental; needs an x86_64 WSL 2 distro with glibc 2.35 or newer, Node.js 22.16 or newer (23.11 or newer on Node 23, 24.10 or newer on Node 24 and later), and the agent CLIs installed inside the distro |
| Browser start page   | Lists loopback servers started by agents and terminals in the project | Lists loopback servers started from terminals, not by agents                                                                                                                                                 |
| Browser automation   | Headless Chromium is downloaded on first use                          | Headless Chromium is downloaded on first use                                                                                                                                                                 |

On macOS, updates are manual while the app is not notarized: install the new `.dmg` over the
old app. The WSL backend is Windows-only.

See [The right panel](right-panel.md) for browser and file features, and
[Updating Houston](updating.md) for installing over Houston 1.

## When Houston does not start

Run `npx houston-app triage` in a terminal. It needs Node.js 20.11 or newer and works on
Linux and macOS; on Windows, open the command palette in Houston and choose **Triage an issue**
instead. The command downloads the `houston-app` launcher from npm, which downloads the
server for the same version from the GitHub release, verifies its checksum and keeps it in
`~/.houston/v2/runtime/versions/`. It then starts Claude Code or Codex with a triage
playbook and this machine's Houston paths, versions and server status. The agent asks what
went wrong, reads Houston's logs and database without changing them, and proposes fixes
that run only after you approve them.

## Installing from source

See the [development runbook](../operations/development.md) for prerequisites, channels,
development commands and desktop builds.
