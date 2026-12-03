import type {
  EnvironmentId,
  HoustonAgentToolsProbeResult,
  McpServerConfig,
  McpServerVariable,
  ProjectId,
} from "@houston-app/contracts";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import { agentToolsProbe } from "../../state/agentTools";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Text } from "../ui/text";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  type AgentToolsDialogKind as DialogKind,
  configsFromPaste,
  initialDialogKind,
  parseMcpServerConfig,
  validateMcpServerName,
} from "./agentToolsPaste.logic";

interface VariableDraft {
  /** Identifies the row across edits; the name and position both change while typing. */
  readonly key: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  readonly valueRedacted: boolean;
  readonly originalName?: string;
}

let draftKeyCounter = 0;

function emptyVariable(): VariableDraft {
  draftKeyCounter += 1;
  return {
    key: `variable-${draftKeyCounter}`,
    name: "",
    value: "",
    sensitive: false,
    valueRedacted: false,
  };
}

function variablesFromConfig(config: McpServerConfig | undefined, kind: "url" | "command") {
  if (config === undefined) return [];
  const variables: ReadonlyArray<McpServerVariable> =
    kind === "url"
      ? config.transport.type === "http"
        ? config.transport.headers
        : []
      : config.transport.type === "stdio"
        ? config.transport.env
        : [];
  return variables.map((variable): VariableDraft => ({
    ...emptyVariable(),
    name: variable.name,
    value: variable.value,
    sensitive: variable.sensitive,
    valueRedacted: variable.valueRedacted === true,
    originalName: variable.name,
  }));
}

function argsFromConfig(config: McpServerConfig | undefined): string {
  return config?.transport.type === "stdio" ? config.transport.args.join(" ") : "";
}

function fieldError(id: string, message: string | undefined) {
  return message === undefined ? null : (
    <Text as="p" id={id} role="alert" variant="caption" tone="danger">
      {message}
    </Text>
  );
}

const HTTP_URL_PATTERN = /^https?:\/\/\S+$/i;
const ARG_PATTERN = /"([^"]*)"|'([^']*)'|(\S+)/g;

function splitArgs(text: string): string[] {
  const args: string[] = [];
  for (const match of text.matchAll(ARG_PATTERN)) {
    const value = match[1] ?? match[2] ?? match[3];
    if (value !== undefined && value.length > 0) args.push(value);
  }
  return args;
}

function coverageText(kind: "url" | "command"): string {
  return kind === "url"
    ? "Claude, Codex, Cursor, OpenCode, Grok and Kiro get it. Antigravity takes command servers only, and Muse and Pi don't get MCP servers."
    : "Claude, Codex, Cursor, OpenCode, Grok, Kiro and Antigravity get it. Muse and Pi don't get MCP servers.";
}

function ProbeResult({ result }: { readonly result: HoustonAgentToolsProbeResult }) {
  if (result.ok) {
    const names = result.tools.slice(0, 6).map((tool) => tool.name);
    const more = result.tools.length - names.length;
    return (
      <Text as="p" variant="caption" tone="muted">
        Connected in {result.latencyMs} ms, {result.tools.length}{" "}
        {result.tools.length === 1 ? "tool" : "tools"}
        {names.length === 0 ? "." : `: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`}
      </Text>
    );
  }
  return (
    <div className="grid gap-1">
      <Text as="p" variant="caption" tone="danger">
        {result.message}
      </Text>
      {result.stderrTail === undefined ? null : (
        <Text as="pre" variant="caption" tone="muted" mono className="max-h-24 overflow-auto">
          {result.stderrTail}
        </Text>
      )}
    </div>
  );
}

function VariableRows({
  label,
  values,
  onChange,
  askForValue,
}: {
  readonly label: string;
  readonly values: ReadonlyArray<VariableDraft>;
  readonly onChange: (next: ReadonlyArray<VariableDraft>) => void;
  /** A copied server starts with named variables whose values must be entered again. */
  readonly askForValue: boolean;
}) {
  const update = (index: number, patch: Partial<VariableDraft>) => {
    onChange(values.map((variable, at) => (at === index ? { ...variable, ...patch } : variable)));
  };
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>{label}</Label>
        <Button
          size="xs"
          variant="ghost"
          type="button"
          onClick={() => onChange([...values, { ...emptyVariable(), sensitive: askForValue }])}
        >
          <PlusIcon className="size-3" aria-hidden />
          Add
        </Button>
      </div>
      {values.length === 0 ? (
        <Text as="p" variant="caption" tone="muted">
          None.
        </Text>
      ) : null}
      {values.map((variable, index) => (
        <div key={variable.key} className="flex flex-wrap items-center gap-2">
          <Input
            className="w-40"
            font="mono"
            value={variable.name}
            aria-label={`${label} name`}
            placeholder="NAME"
            onChange={(event) => update(index, { name: event.target.value })}
          />
          <Input
            className="min-w-0 flex-1"
            type={variable.sensitive ? "password" : "text"}
            value={variable.value}
            aria-label={`${label} value`}
            placeholder={
              variable.valueRedacted
                ? "Stored in the secret store; leave blank to keep it"
                : variable.sensitive
                  ? "Saved in the secret store"
                  : "Value"
            }
            onChange={(event) => update(index, { value: event.target.value })}
          />
          <label className="flex items-center gap-1.5">
            <Checkbox
              checked={variable.sensitive}
              onCheckedChange={(next) =>
                update(index, { sensitive: next === true, valueRedacted: false })
              }
            />
            <Text as="span" variant="callout" tone="muted">
              Secret
            </Text>
          </label>
          <Button
            size="icon-micro"
            variant="ghost-muted"
            type="button"
            aria-label={`Remove ${variable.name || "variable"}`}
            onClick={() => onChange(values.filter((_, at) => at !== index))}
          >
            <XIcon className="size-3" />
          </Button>
        </div>
      ))}
      <Text as="p" variant="caption" tone="muted">
        A secret is kept in the secret store and never written to settings.json.
      </Text>
    </div>
  );
}

export type AgentToolsServerDraft = {
  readonly name: string;
  readonly config: McpServerConfig;
};

export function AgentToolsServerDialog({
  environmentId,
  projectId,
  existing,
  existingNames,
  writeScopeIsProject,
  initial,
  onClose,
  onSave,
  onRemove,
  onSignOut,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  /** The effective config of the server being edited, with secrets redacted. */
  readonly existing?: { readonly name: string; readonly config: McpServerConfig } | undefined;
  readonly existingNames: ReadonlySet<string>;
  readonly writeScopeIsProject: boolean;
  /** A server copied from elsewhere: named variables whose values must be entered again. */
  readonly initial?:
    | {
        readonly name: string;
        readonly config?: McpServerConfig | undefined;
        readonly envVarNames?: ReadonlyArray<string> | undefined;
        readonly headerNames?: ReadonlyArray<string> | undefined;
      }
    | undefined;
  readonly onClose: () => void;
  readonly onSave: (servers: ReadonlyArray<AgentToolsServerDraft>, oldName?: string) => void;
  readonly onRemove?: (() => void) | undefined;
  /** Present while Houston holds this server's sign-in. */
  readonly onSignOut?: (() => void) | undefined;
}) {
  const probe = useAtomCommand(agentToolsProbe, { reportFailure: false });
  const startingConfig = existing?.config ?? initial?.config;
  // A project entry is a different secret owner, so an inherited secret cannot be reused.
  const writeScopeChangesSecrets = writeScopeIsProject && existing !== undefined;
  const retypeSecrets = writeScopeChangesSecrets || initial !== undefined;
  const [kind, setKind] = useState<DialogKind>(initialDialogKind(startingConfig));
  const [paste, setPaste] = useState("");
  const [name, setName] = useState(existing?.name ?? initial?.name ?? "");
  const [url, setUrl] = useState(
    startingConfig?.transport.type === "http" ? startingConfig.transport.url : "",
  );
  const [command, setCommand] = useState(
    startingConfig?.transport.type === "stdio" ? startingConfig.transport.command : "",
  );
  const [args, setArgs] = useState(argsFromConfig(startingConfig));
  const [headers, setHeaders] = useState<VariableDraft[]>(() => {
    const fromConfig = variablesFromConfig(startingConfig, "url").map((variable) =>
      retypeSecrets && variable.valueRedacted ? { ...variable, valueRedacted: false } : variable,
    );
    if (fromConfig.length > 0 || initial?.headerNames === undefined) return fromConfig;
    return initial.headerNames.map((entry) => ({
      ...emptyVariable(),
      name: entry,
      sensitive: true,
    }));
  });
  const [env, setEnv] = useState<VariableDraft[]>(() => {
    const fromConfig = variablesFromConfig(startingConfig, "command").map((variable) =>
      retypeSecrets && variable.valueRedacted ? { ...variable, valueRedacted: false } : variable,
    );
    if (fromConfig.length > 0 || initial?.envVarNames === undefined) return fromConfig;
    return initial.envVarNames.map((entry) => ({
      ...emptyVariable(),
      name: entry,
      sensitive: true,
    }));
  });
  const [submitted, setSubmitted] = useState(false);
  const [probeResult, setProbeResult] = useState<HoustonAgentToolsProbeResult | null>(null);
  const [probing, setProbing] = useState(false);

  const askForValue = retypeSecrets;
  const pasteResult = kind === "json" ? parseMcpServerConfig(paste) : null;
  const activeVariables = kind === "url" ? headers : env;
  const nameError = existing !== undefined ? undefined : validateMcpServerName(name);
  const secretErrors = activeVariables.flatMap((variable) => {
    if (!variable.sensitive || variable.valueRedacted || variable.value.length > 0) return [];
    return [`"${variable.name || "variable"}" is marked secret but has no value; enter one.`];
  });
  const pasteErrors =
    pasteResult !== null && !pasteResult.ok
      ? [pasteResult.message]
      : pasteResult !== null && pasteResult.ok
        ? pasteResult.servers
            .filter((server) => existing === undefined && existingNames.has(server.name))
            .map((server) => `Server "${server.name}" already exists; edit it instead.`)
        : [];
  const targetErrors =
    kind === "url" && !HTTP_URL_PATTERN.test(url.trim())
      ? [`URL "${url}" is invalid; expected an http(s) URL.`]
      : kind === "command" && command.trim().length === 0
        ? ["A command is required."]
        : [];
  const errors = [
    ...pasteErrors,
    ...(kind === "json" ? [] : nameError ? [nameError] : []),
    ...targetErrors,
    ...secretErrors,
  ];
  const canSubmit = errors.length === 0 && (kind !== "json" || (pasteResult?.ok ?? false));

  const buildVariables = (variables: ReadonlyArray<VariableDraft>): McpServerVariable[] =>
    variables
      .filter((variable) => variable.name.trim().length > 0)
      .map((variable) => ({
        name: variable.name.trim(),
        value: variable.value,
        sensitive: variable.sensitive,
        ...(variable.valueRedacted ? { valueRedacted: true } : {}),
        ...(variable.sensitive &&
        variable.originalName !== undefined &&
        variable.originalName !== variable.name.trim()
          ? { storedAs: { server: existing?.name ?? name, variable: variable.originalName } }
          : {}),
      }));

  const submit = () => {
    setSubmitted(true);
    if (!canSubmit) return;
    if (kind === "json" && pasteResult?.ok === true) {
      onSave(configsFromPaste(pasteResult.servers));
      return;
    }
    const config: McpServerConfig =
      kind === "url"
        ? {
            enabled: existing?.config.enabled ?? true,
            transport: { type: "http", url: url.trim(), headers: buildVariables(headers) },
          }
        : {
            enabled: existing?.config.enabled ?? true,
            transport: {
              type: "stdio",
              command: command.trim(),
              args: splitArgs(args),
              env: buildVariables(env),
            },
          };
    onSave([{ name: name.trim(), config }], existing?.name);
  };

  const runProbe = async () => {
    if (existing === undefined || probing) return;
    setProbing(true);
    const outcome = await probe({
      environmentId,
      input: { name: existing.name, ...(projectId === null ? {} : { projectId }) },
    });
    setProbing(false);
    setProbeResult(outcome._tag === "Success" ? outcome.value : null);
  };

  const shownErrors = submitted ? errors : [];
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {existing === undefined ? "Add MCP server" : `Edit ${existing.name}`}
          </DialogTitle>
          <DialogDescription>
            {existing === undefined
              ? "Paste the config from the server's docs, or enter its URL or command."
              : "Every agent gets this server. Its variables that are secrets stay in the secret store."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="agent-tools-server-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <ToggleGroup
              aria-label="How to add the server"
              variant="segmented"
              value={[kind]}
              onValueChange={(next) => {
                const chosen = next[0];
                if (chosen === "json" || chosen === "url" || chosen === "command") setKind(chosen);
              }}
            >
              {existing === undefined ? <Toggle value="json">Paste config</Toggle> : null}
              <Toggle value="url">URL</Toggle>
              <Toggle value="command">Command</Toggle>
            </ToggleGroup>

            {kind === "json" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="mcp-paste">Config</Label>
                <Textarea
                  id="mcp-paste"
                  font="mono"
                  rows={6}
                  spellCheck={false}
                  value={paste}
                  onChange={(event) => setPaste(event.target.value)}
                  placeholder={
                    '{\n  "mcpServers": {\n    "linear": { "url": "https://mcp.linear.app/mcp" }\n  }\n}'
                  }
                  aria-invalid={submitted && pasteResult !== null && !pasteResult.ok}
                />
                {pasteResult?.ok === true ? (
                  <Text as="p" variant="caption" tone="muted">
                    {pasteResult.servers.length === 1
                      ? `Reads ${pasteResult.servers[0]!.name}.`
                      : `Reads ${pasteResult.servers.map((server) => server.name).join(", ")}.`}
                  </Text>
                ) : null}
              </div>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="mcp-name">Name</Label>
                  <Input
                    id="mcp-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    spellCheck={false}
                    aria-invalid={submitted && nameError !== undefined}
                    aria-describedby={
                      submitted && nameError !== undefined ? "mcp-name-error" : undefined
                    }
                  />
                  {fieldError("mcp-name-error", submitted ? nameError : undefined)}
                </div>
                {kind === "url" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="mcp-url">URL</Label>
                    <Input
                      id="mcp-url"
                      font="mono"
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      spellCheck={false}
                      placeholder="https://mcp.linear.app/mcp"
                    />
                  </div>
                ) : (
                  <>
                    <div className="grid gap-1.5">
                      <Label htmlFor="mcp-command">Command</Label>
                      <Input
                        id="mcp-command"
                        font="mono"
                        value={command}
                        onChange={(event) => setCommand(event.target.value)}
                        spellCheck={false}
                        placeholder="npx"
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="mcp-args">Arguments (optional)</Label>
                      <Input
                        id="mcp-args"
                        font="mono"
                        value={args}
                        onChange={(event) => setArgs(event.target.value)}
                        spellCheck={false}
                        placeholder="-y @playwright/mcp@latest"
                      />
                    </div>
                  </>
                )}
                <VariableRows
                  label={kind === "url" ? "Headers" : "Environment variables"}
                  values={activeVariables}
                  onChange={(next) => (kind === "url" ? setHeaders([...next]) : setEnv([...next]))}
                  askForValue={askForValue}
                />
              </>
            )}

            {kind === "json" ? null : (
              <Text as="p" variant="caption" tone="muted">
                {coverageText(kind)}
              </Text>
            )}

            {existing === undefined ? null : (
              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label>Tools</Label>
                  <Button
                    size="xs"
                    variant="outline"
                    type="button"
                    disabled={probing}
                    onClick={() => void runProbe()}
                  >
                    {probing ? "Testing…" : "Test connection"}
                  </Button>
                </div>
                {probeResult === null ? (
                  <Text as="p" variant="caption" tone="muted">
                    Test signs the server in on this machine and lists its tools.
                  </Text>
                ) : (
                  <ProbeResult result={probeResult} />
                )}
              </div>
            )}

            {shownErrors.length === 0 ? null : (
              <div className="grid gap-1" role="alert">
                {shownErrors.map((message) => (
                  <Text key={message} as="p" variant="caption" tone="danger">
                    {message}
                  </Text>
                ))}
              </div>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          {onRemove === undefined && onSignOut === undefined ? null : (
            <div className="me-auto flex items-center gap-1">
              {onRemove === undefined ? null : (
                <Button size="compact" variant="ghost-destructive" type="button" onClick={onRemove}>
                  Remove
                </Button>
              )}
              {onSignOut === undefined ? null : (
                <Button size="compact" variant="ghost" type="button" onClick={onSignOut}>
                  Sign out
                </Button>
              )}
            </div>
          )}
          <Button size="compact" variant="outline" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="compact"
            type="submit"
            form="agent-tools-server-form"
            disabled={submitted && !canSubmit}
          >
            {existing === undefined ? "Add server" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
