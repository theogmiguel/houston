# Tools

**Settings ▸ Connections** lists each machine's MCP servers and their sign-in state. **Copy here**
copies a server's configuration to another machine. Environment variable and header values are never copied, and arguments or URL parts that could hold a credential read REMOVED: the
add form opens filled in so you can read the command or URL and type them again.

**Settings ▸ Connections ▸ MCP servers, skills, rules and plugins** is where Houston keeps the MCP servers, skills, rules and
plugins agents get. Houston adds a server to each session itself; it never edits a provider's
own configuration.

## MCP servers

**Add server** accepts the config from a server's documentation: paste a
`{ "mcpServers": { … } }` object, a single server entry, a Claude `.mcp.json`, or a Codex
`[mcp_servers.<name>]` table. You can also enter a URL or a command and its arguments.

A server name is lowercase letters, digits, `-` and `_`, starting with a letter, at most 48
characters. `houston` and `houston-direct` are reserved.

Each row shows the server's URL or command. Edit changes the server; the switch turns it off
for agents in the selected scope. **Test connection** starts the server or connects to it and
lists the tools it offers.

### Secrets

A header or environment variable marked **Secret** is stored in Houston's secret store, never
in `settings.json`, and is redacted wherever settings are read. A saved secret shows as
"Stored in the secret store"; leave the value blank to keep it, or type a new one to replace
it. If you edit a machine's server inside a project, or copy a server from an agent's own
config, its secrets are not copied: enter them again.

### Project scope

The scope picker at the top chooses what the page applies to. **All environments** writes to
every connected machine. A single machine changes that machine's settings. A project adds its
own servers, replaces or switches off an inherited server, and overrides skill switches; a
checkout shows its project's values. A connection that cannot write settings shows the rows
with inert controls.

Read-only threads, such as a task planner or reviewer, and side threads get no user MCP
servers, because they must not reach the network or change anything. Say so instead of
assuming a server is available there.

In a read-only Codex thread, Codex's plugins and apps are off as well. Such a thread does not
start when Houston cannot list Codex's servers: check that your Codex configuration is valid. A
planner, a reviewer or a read-only workflow step also does not start when that configuration has
its own server called `houston`: rename or remove that server.

### Sign-in

A URL server that answers with a sign-in challenge shows **Needs sign-in**. **Sign in** opens
the server's sign-in page; on this machine the page hands the answer back to Houston, and from a
window on another machine you paste the address the browser ended on. Houston keeps the tokens
in its secret store and agents reach the server through Houston's local proxy, so neither the
token nor the server's address is given to an agent. A signed-in row says so, and **Edit ▸ Sign
out** revokes and deletes the tokens. A thread that needs the sign-in offers the same **Sign
in** in its timeline.

While Houston runs, it renews each signed-in server's token a few minutes before it expires, even
when no agent is using the server, so a sign-in does not lapse while a scheduled task or an idle
thread waits. If the server refuses the renewal, the row shows **Needs sign-in** as it does for a
refused request; if the server cannot be reached, Houston keeps the sign-in and tries again,
waiting longer after each failure, up to every half hour. A server that is off is not renewed.

## In agents' own config

Agents still load the servers in `~/.claude.json`, `~/.codex/config.toml` and
`~/.cursor/mcp.json` themselves, and Houston lists them read-only. **Copy to Houston** adds one
to the page so every agent gets it and it can be switched off per project; the original file is
never changed.

## Skills

Skills come from each agent's own scan, including a project's `.agents/skills`. The switch hides
a skill from agents that support hiding one: Claude, Codex and OpenCode. Other agents still see
a skill that is off, and the row says which ones. Above eight skills, a filter narrows the list.

## Rules

The Rules section lists the instruction files each agent reads for the selected scope, such as
`CLAUDE.md`, `AGENTS.md` and `GEMINI.md`. **Open** opens the first existing file in your editor.
Houston does not rewrite these files.

## Plugins

The Plugins section lists the plugins each agent has installed and what they add: skills, MCP
servers, commands and subagents. It is read-only; install plugins with the agent's own command.

## Which agents get what

Claude, Codex, Cursor, OpenCode, Grok, Kiro and Antigravity get command servers. URL servers,
including the ones Houston signs in to, reach all of them too, except Antigravity before 1.5.22,
which gets only command servers; update Antigravity to get URL servers there. Muse and Pi do not
get MCP servers. The add dialog names the agents for the transport you choose.

## From the composer

`/mcp` in the composer, or **MCP servers** and **Add MCP server** in the command palette, open
this page. A change or a sign-in applies to the next turn: an idle session restarts and resumes
the same conversation to pick it up. A session still running background work, or serving several
threads, keeps the tools it started with until it next starts.

## Asking an agent how Houston works

An agent in a thread can look up this documentation with the read-only `houston_help_search`
tool, so "how do I move a workspace?" or "where do I turn on notifications?" gets the real menu
or **Settings ▸** path. The pages ship with the app and are read from disk: the search sends
nothing off the machine, and it needs no setting. It is in both the Lean and Full Houston tool
profiles.
