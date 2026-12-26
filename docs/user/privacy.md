# Privacy and diagnostics

Houston runs on your machines. Threads, projects, settings and credentials stay in the server's
state directory on the machine that runs it.

## What leaves the machine

- **Agents.** Each provider receives the prompts you send and the files its agent reads, under
  that provider's own terms.
- **Provider accounts and plan limits.** To check a provider and show what is left of your plan,
  the server takes the sign-in that provider's CLI saved on its machine and sends it to the
  provider: `api.anthropic.com` for Claude, `api2.cursor.sh` for Cursor,
  `cli-chat-proxy.grok.com` for Grok and `opencode.ai` for OpenCode Go. A Cursor API key is sent
  to `api.cursor.com` to read the account and model list. It happens at start and then on the
  background activity **provider health interval** (five minutes by default); turning the provider
  off stops it. Cursor's usage history is different: opening **Usage** reads it from `cursor.com`
  whenever a Cursor CLI sign-in is found, even with the provider off, and there is no switch.
  Signing in a ChatGPT account for Codex, renewing that sign-in and listing its models contact
  `auth.openai.com` and `api.openai.com`.
- **MCP server sign-in.** When an agent's MCP server needs a sign-in, the provider's page opens in
  your browser and Houston sends the address it ended on only to the server that runs the thread,
  which validates it and passes it to the agent's own local listener. Houston makes no other
  request for that sign-in.
- **MCP servers you configure.** While an MCP server is configured and on in **Settings ▸ Connections ▸ MCP servers, skills, rules and plugins**,
  Houston contacts its URL, and the authorization server that URL advertises when you sign in to
  it, so agents can use it. A saved sign-in is sent only to the URL it was made for; changing the
  URL asks you to sign in again. Tokens stay in the secret store, and an agent never receives
  one: it reaches the server through Houston. While Houston runs it also asks the authorization
  server for a new token shortly before the saved one expires, without waiting for an agent.
  Signing out asks the authorization server to revoke
  the tokens, then deletes them. Turn the server off or remove it and Houston sends nothing to it.
  An app that a server provides in a thread can load scripts, pictures and data from the addresses
  the server declares for it, as soon as it shows.
- **Community themes.** Typing in **Search themes** in the theme gallery sends the search text to
  [Open VSX](https://open-vsx.org), and adding or updating a theme downloads it from there.
  Houston sends nothing while the field is empty.
- **Features you turn on.** Integrations such as GitHub, Slack, Notion, Linear, usage hubs and
  transcript cleanup contact the services you configure for them, and nothing while they are off.
  A connected Linear tracker sends the API key with each request and reads the teams, issues,
  comments and people you open; remove the key under **Settings ▸ Connections ▸ Source control and issue trackers** to disconnect
  it, after which Houston sends nothing to Linear. A connected Notion tracker does the same with
  its integration token: it sends the token with each request and reads the data sources, pages,
  comments and people the bound data source holds, and writes the title, body, labels, assignees,
  state, pull request URL and comment you ask for. Remove the token under **Settings ▸ Connections ▸ Source control and issue trackers**
  to disconnect it, after which Houston sends nothing to Notion.
- **Workflows.** Workflows are off by default; while off, Houston reads no workflow file and sends
  nothing for one. When on, an agent step sends its prompt to the provider you chose for it, and
  on a linked environment it sends the prompt to the machine you linked, which runs it with its
  own provider. A workflow's webhook URLs accept requests from outside the machine only while
  `workflowWebhooksEnabled` is on (off by default), and the secret token in each URL stays in the
  secret store. A hook request is stored in the local database with its run: its body (up to
  256 KiB), its query, and only the headers `content-type`, `user-agent`, the event and delivery
  headers of GitHub, GitLab, Gitea and Linear, `webhook-id`, `webhook-timestamp`,
  `idempotency-key` and `x-request-id`; credentials and signature headers are dropped. No relay
  sits in the webhook path: senders reach this server directly. Issue and pull request triggers
  and reads contact GitHub through your source-control connection about once a minute, and only
  while `workflowForgePollingEnabled` is on (off by default). Workflows also write to GitHub when
  their code asks: they comment on issues and pull requests, change an issue's state, create
  issues, and merge, close or mark ready a pull request, and put a pull request in the merge queue,
  which merges it through GitHub by the queue's rules. Waits on threads, files and the merge queue
  send nothing; waits on issues and pull requests read GitHub as above. Text read from GitHub or a webhook
  reaches an agent only bounded and labelled with its source. Approved workflow code is ordinary
  server code with unrestricted network access, so these switches bound only what Houston's own
  APIs send for a workflow, not what the code itself sends. See [Workflows](workflows.md).
- **Linked environments.** When **Settings ▸ App ▸ Labs ▸ Linked environments** is on, a command
  palette search sends the text you typed to each machine you linked and nothing else: no
  files, thread contents or credentials. Each machine answers with matching thread titles and
  message excerpts, which stay on this machine. Connecting this window to a linked machine asks
  it for a one-time pairing code valid for three minutes and limited to the permissions this
  window already holds. While the beta is off, no request reaches a linked machine.
- **Cloud dictation.** When you choose OpenAI, Grok or OpenRouter under **Settings ▸ App ▸ Writing ▸ Dictation**, the
  environment sends each finished recording to that provider with your API key. Nothing is sent
  while dictation is Off or set to an environment. See [Dictation](dictation.md#network-use).
- **Inference servers.** Houston checks the model servers you register under **Settings ▸ Connections ▸ Inference servers**
  by requesting their model list and, when the engine exposes them, its health,
  metrics and model details. It sends only to the addresses you register and sends a saved API key
  only to the server that key belongs to. **Find servers** probes loopback and the machine's own
  listening ports, never sends a saved key, and saves nothing until you add a server. See
  [Local models](local-models.md). **Check images** sends four generated solid-colour test
  images and a short question only to the server being checked, and stores the answer it found
  without keeping the images.
- **Web images, video and audio.** One that a message, pull request, issue or Markdown preview
  links from the web is not requested until you click **Load**; the host it names then receives
  the request from your window. **Load web images and media automatically** under
  **Settings ▸ App ▸ Look** is off by default, and turning it on requests them as they show. See
  [Appearance](appearance.md).
- **Pages agents draw.** An HTML page an agent shows in a thread, or an HTML file you preview,
  opens without a click and can load from and send to any web address. There is no switch, and
  the setting above does not cover it.
- **Code host pictures.** Pull request and issue views load people's avatar pictures from the
  service that hosts them, and the server fetches images, video and audio uploaded to GitHub with
  your GitHub sign-in as they show. There is no switch.
- **Website icons.** For a web link in a message and for a preview tab, Houston asks Google's icon
  service and sends it the site's host name, never a private or local one. For a tool an agent
  used, it asks the site itself for its icon, GitHub's asset host for GitHub, or the address the
  tool supplied for a connector's logo. Turn off **Website icons** under
  **Settings ▸ App ▸ Look** to request none of these.
- **Git remotes.** While a project is open, Houston fetches its remotes with your git credentials
  and asks the code host for the branch's pull request, every 30 seconds by default. Set **Git
  fetch interval** to **Off** under **Settings ▸ Threads ▸ Commits and merging** to stop the
  repeated requests; opening a project or finishing a turn can still ask for the pull request.
- **Model prices.** Opening **Usage** downloads LiteLLM's public price list from GitHub, at most
  daily unless you refresh. It carries nothing about you. There is no switch.
- **Updates.** The desktop app reads the project's release feed on GitHub about 15 seconds after
  start and every four hours. No setting turns this off; an administrator's policy or
  `HOUSTON_DISABLE_AUTO_UPDATE=true` does. When a connected server is behind, the window asks
  GitHub for the project's releases, with no switch. Houston also asks npm, GitHub and vendor
  hosts for the newest version of each agent CLI, and fetches the project's list of models from
  GitHub; turning off **Provider update checks** under **Settings ▸ Connections ▸ Agents** stops
  both.
- **Automatic CLI updates.** Off by default, under **Settings ▸ Connections ▸ Agents ▸ Update
  provider CLIs automatically** for every provider or **Settings ▸ Connections ▸ Agents ▸
  Update automatically** on one agent's screen. While every such switch is off,
  the automatic updater does nothing: no extra version lookup, no updater run, no network
  request. While one is on, the
  server checks that provider's CLI about every six hours, and installs a newer version only when
  no run is using the provider, by running the CLI's own updater or the package manager that
  installed it. While it installs, new runs of that provider wait and start when it ends. That
  command contacts the registry or vendor server the updater normally uses (for example npm, Homebrew or the provider's download host); Houston sends no prompts, files,
  paths or account details with it. Turning the switch off stops further checks at once.
- **Downloads.** Houston downloads what an action of yours needs: a managed Codex or Antigravity
  runtime from GitHub or Google, a newer server release from GitHub, a headless Chrome from
  `storage.googleapis.com` for the first browser tab the server opens, speech models from
  Hugging Face, and device tools from npm the first time they are used. Not doing the action is
  the only way to avoid the download.
- **ACP registry agents.** Searching the registry, and setting up or running an agent from it,
  reads the list on `cdn.agentclientprotocol.com`, and installing one downloads it from the
  address the list gives, such as GitHub, npm or PyPI. Their icons load from the same host.
  There is no switch beyond not using these agents.
- **Device hosts.** Houston contacts only the hosts you add: SSH hosts, Simlock gateways and
  Expo's cloud simulators (`api.expo.dev`, with your Expo sign-in). Removing the host stops it.
- **Browser and spelling.** The built-in browser contacts what you or an agent open in it, and the
  search engine you chose for words typed in its address bar. On Windows and Linux the desktop
  app downloads spelling dictionaries from a Google server; there is no switch.

## Usage and crash data

Houston may collect anonymous usage data and crash and diagnostic data to find bugs and improve
the app. That data never includes source code, prompts, agent responses, file contents,
credentials or paths. Before any collection ships, this page lists what is sent, the service that
receives it and how to turn it off. Houston collects none today.

Houston does not use your data to train AI models.

## Exporting diagnostics yourself

**Settings ▸ App ▸ Window ▸ Diagnostics ▸ OpenTelemetry export** sends the server's traces,
metrics and logs to an OTLP HTTP receiver you choose, such as a local Jaeger or Grafana
instance. Leave the fields empty to export nothing. Changes apply after the server restarts.

An export contains span names and timings, Houston's own ids, outcomes and error types, the
host of each outgoing request, SQL statements with their values as placeholders, and the
service's name, version, release channel and Node.js version. Log records carry their level,
time, ids and error type, but no message text. An export never contains paths, URLs beyond
their host, error or log messages, the machine's name, prompts, agent responses, file contents
or credentials. The trace file on this machine keeps full detail.

**Datadog** as the destination sends that export to the Datadog site you choose
(`https://otlp.<site>`) with your Datadog API key. Traces are on by default; metrics and logs
are off until you turn them on. The key is stored in the server's secret store on this machine,
never in settings, and Houston sends it only to that site. Removing the key stops the export
from the next send, and a replaced key is used from the next send, without a restart; a key
added while none was stored, and choosing **Off**, take effect after the server restarts. A
signal you leave off for Datadog uses its own URL field, if you filled one in, and is sent there
without the key. **Datadog Agent on this machine** sends the same export to a local Agent
without a key; the Agent forwards it with its own. Houston ships no Datadog key and sends
nothing to Datadog unless you configure it.

For each signal, the first of these that is set decides where it goes:

1. `HOUSTON_OTLP_TRACES_URL`, `HOUSTON_OTLP_METRICS_URL` or `HOUSTON_OTLP_LOGS_URL` in the
   server's environment.
2. The standard `OTEL_EXPORTER_OTLP_*` endpoint variables (`OTEL_SDK_DISABLED=true` or
   `OTEL_<SIGNAL>_EXPORTER=none` turns the signal off).
3. A URL the desktop app passes to the server at start.
4. The Datadog destination, for the signals it sends.
5. The URL fields in **Settings ▸ App ▸ Window ▸ Diagnostics ▸ OpenTelemetry export**.

An environment URL wins over a Datadog choice even when it points at a Datadog site, and it is
sent with only the headers its own variables give: Houston never adds the stored key to it.

## The error log on this machine

The server and the desktop app each keep a small error log, so that a failure can still be
diagnosed after the trace file has rotated. It is always on. Houston never sends it anywhere; a
triage agent you start can read the logs folder, under its provider's own terms.

An entry holds the time, the log level, the name of the operation that failed and how long it took,
its trace ids, the type of the error or of the value logged with it, and the code locations
(function, file name, line and column) that lie in Houston's own program files or in Node.js; other
locations are only counted. It also holds fields under fixed names and prefixes: numbers,
booleans, kinds and outcomes that code or a standard defines, and identifiers whose every part has
the form of a random id, a digest or a number, or is one of Houston's own fixed words. An identifier
that contains anything else, such as a key an agent worded or a name you gave a provider instance,
is left out, and the entry counts it. It holds no log or error messages, paths, URLs, prompts, agent
responses, file contents, SQL statements or credentials.

The files are `server.errors-<date>.ndjson` and `desktop.errors-<date>.ndjson` in the
`userdata/logs` folder of the server's state directory (`~/.houston/v2/userdata/logs` for the
installed release; a WSL server keeps its own inside the distribution). Houston keeps today's file
and the seven before it, in UTC days, and each process writes at most 2 MiB a day. Older files are
removed when Houston starts and when a later day's first failure is recorded; the **rotated logs**
storage setting does not change this. To delete the log, delete those files; Houston needs none of
them.
