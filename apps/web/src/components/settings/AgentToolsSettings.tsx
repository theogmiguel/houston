import type {
  AgentToolsList,
  EnvironmentId,
  AgentToolsMcpServer,
  AgentToolsSkill,
  HoustonAgentToolsServerStatus,
  HoustonNativeMcpServer,
  McpServerConfig,
  McpServerProjectOverride,
  ProviderInstanceId,
  ServerSettings,
} from "@houston-app/contracts";
import { providerClients } from "@houston-app/client-runtime/provider-clients";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { useOpenInPreferredEditor } from "../../editorPreferences";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import {
  agentToolsDiscoverNative,
  agentToolsList,
  agentToolsPlugins,
  agentToolsProbe,
  agentToolsRules,
  agentToolsStatus,
} from "../../state/agentTools";
import { signOutMcpOAuth } from "../../state/mcpOAuth";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Text } from "../ui/text";
import { toastManager } from "../ui/toast";
import { AgentToolsServerDialog, type AgentToolsServerDraft } from "./AgentToolsServerDialog";
import { AgentToolsServerSignIn } from "./AgentToolsServerSignIn";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useProjectToolOverrideWrite,
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import type { ResolvedSettingsScope } from "./settingsScope";

type ToolDialog =
  | { readonly mode: "add" }
  | { readonly mode: "copy"; readonly native: HoustonNativeMcpServer }
  | { readonly mode: "edit"; readonly server: AgentToolsMcpServer };

const FIRST_CHARACTER = /^./;
const HOME_PREFIX = /^\/home\/[^/]+/;
const ROOT_HOME_PREFIX = /^\/root/;
const LEADING_HASH = /^#/;
const MORE_THAN_A_FEW_SKILLS = 8;

function providerLabel(instanceId: string, settings: ServerSettings): string {
  const driver = settings.providerInstances[instanceId as ProviderInstanceId]?.driver ?? instanceId;
  return providerClients.get(driver as never)?.label ?? instanceId;
}

function listNames(names: ReadonlyArray<string>): string {
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const SKILL_HIDING_DRIVERS = new Set(["claudeAgent", "codex", "opencode"]);

function driverOf(instanceId: ProviderInstanceId, settings: ServerSettings): string {
  return settings.providerInstances[instanceId]?.driver ?? instanceId;
}

function blindProviders(skill: AgentToolsSkill, settings: ServerSettings): string[] {
  return skill.providers
    .filter((provider) => !SKILL_HIDING_DRIVERS.has(driverOf(provider, settings)))
    .map((provider) => providerLabel(provider, settings));
}

function serverCoverage(config: McpServerConfig): string | undefined {
  return config.transport.type === "http" ? "Not available on Antigravity" : undefined;
}

function compactPath(path: string): string {
  return path.replace(HOME_PREFIX, "~").replace(ROOT_HOME_PREFIX, "~");
}

function statusDetail(status: HoustonAgentToolsServerStatus | undefined): string | undefined {
  if (status === undefined) return undefined;
  if (status.state === "connected" && status.toolCount !== undefined) {
    const tools = `${status.toolCount} ${status.toolCount === 1 ? "tool" : "tools"}`;
    return status.owner === undefined ? tools : `signed in, ${tools}`;
  }
  return undefined;
}

function needsAttention(status: HoustonAgentToolsServerStatus | undefined): boolean {
  return status !== undefined && status.state !== "connected" && status.state !== "off";
}

function failureMessage(status: HoustonAgentToolsServerStatus): string {
  if (status.state === "missing-variable") {
    const variable = status.variable ?? "a variable it names";
    return `MCP server "${status.name}" needs ${variable}, which is not set.`;
  }
  return status.message ?? `MCP server "${status.name}" failed to answer.`;
}

function LoadingRows() {
  return (
    <>
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-4 px-4 py-3">
          <div className="grid flex-1 gap-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <Skeleton shape="pill" className="h-4 w-7" />
        </div>
      ))}
    </>
  );
}

function ServerRow({
  environmentId,
  server,
  status,
  config,
  canWrite,
  onEdit,
  onToggle,
  onCheckAgain,
  onSignedIn,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: AgentToolsMcpServer;
  readonly status: HoustonAgentToolsServerStatus | undefined;
  readonly config: McpServerConfig | undefined;
  readonly canWrite: boolean;
  readonly onEdit: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onCheckAgain: () => void;
  readonly onSignedIn: () => void;
}) {
  const coverage = config === undefined ? undefined : serverCoverage(config);
  const detail = [statusDetail(status), coverage]
    .filter((entry): entry is string => entry !== undefined)
    .join(", ");
  const attention = needsAttention(status);
  return (
    <SettingsRow
      serverScoped
      hideInheritance
      settingKeys={["mcpServers"]}
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Text as="span" breakWords>
            {server.name}
          </Text>
          {status?.state === "needs-sign-in" ? (
            <Badge variant="warning">Needs sign-in</Badge>
          ) : attention ? (
            <Badge variant="error">Failed</Badge>
          ) : null}
        </span>
      }
      description={
        <Text as="span" variant="caption" tone="inherit" mono breakWords>
          {server.summary}
        </Text>
      }
      status={
        status?.state === "needs-sign-in" && status.owner !== undefined && canWrite ? (
          <AgentToolsServerSignIn
            environmentId={environmentId}
            owner={status.owner}
            server={server.name}
            onSignedIn={onSignedIn}
          />
        ) : status?.state === "needs-sign-in" ? (
          <Text as="span" variant="caption" tone="warning">
            Agents get no {server.name} tools until it is signed in.
          </Text>
        ) : attention ? (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Text as="span" variant="caption" tone="danger">
              {failureMessage(status!)}
            </Text>
            {canWrite ? (
              <Button size="xs" variant="outline" onClick={onCheckAgain}>
                Check again
              </Button>
            ) : null}
          </span>
        ) : detail.length === 0 ? undefined : (
          detail.replace(FIRST_CHARACTER, (first) => first.toUpperCase())
        )
      }
      control={
        <>
          <Button size="compact" variant="outline" onClick={onEdit}>
            Edit
          </Button>
          <Switch
            checked={server.enabled}
            aria-label={`Give ${server.name} to agents`}
            onCheckedChange={onToggle}
          />
        </>
      }
    />
  );
}

function SkillRow({
  skill,
  settings,
  canWrite,
  onToggle,
}: {
  readonly skill: AgentToolsSkill;
  readonly settings: ServerSettings;
  readonly canWrite: boolean;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const blind = skill.enabled ? [] : blindProviders(skill, settings);
  const providers = skill.providers.map((provider) => providerLabel(provider, settings));
  return (
    <SettingsRow
      serverScoped
      hideInheritance
      settingKeys={["disabledSkills"]}
      title={
        <Text as="span" breakWords>
          {skill.name}
        </Text>
      }
      description={skill.description}
      status={
        blind.length > 0 ? (
          <Text as="span" variant="caption" tone="warning">
            {listNames(blind)} {blind.length === 1 ? "can't" : "can't"} hide one skill, so{" "}
            {blind.length === 1 ? "it still sees" : "they still see"} this one.
          </Text>
        ) : providers.length === 0 ? (
          "No agent loads it"
        ) : (
          listNames(providers)
        )
      }
      control={
        <Switch
          checked={skill.enabled}
          disabled={!canWrite}
          aria-label={`Give ${skill.name} to agents`}
          onCheckedChange={onToggle}
        />
      }
    />
  );
}

function ruleFilesLabel(files: ReadonlyArray<{ path: string; exists: boolean }>): string {
  return files.length === 0
    ? "No files found"
    : files.map((file) => compactPath(file.path)).join(", ");
}

function missingRuleFilesLabel(
  files: ReadonlyArray<{ path: string; exists: boolean }>,
): string | undefined {
  const missing = files.filter((file) => !file.exists).map((file) => compactPath(file.path));
  if (missing.length === 0 || missing.length === files.length) return undefined;
  return `Missing: ${missing.join(", ")}`;
}

function NativeServerRows({
  servers,
  settings,
  existingNames,
  canWrite,
  onCopy,
}: {
  readonly servers: ReadonlyArray<HoustonNativeMcpServer>;
  readonly settings: ServerSettings;
  readonly existingNames: ReadonlySet<string>;
  readonly canWrite: boolean;
  readonly onCopy: (server: HoustonNativeMcpServer) => void;
}) {
  return (
    <>
      {servers.map((server) => (
        <SettingsRow
          key={`${server.provider}:${server.name}`}
          title={server.name}
          description={
            <Text as="span" variant="caption" tone="inherit" mono breakWords>
              {server.transport.kind === "stdio"
                ? [server.transport.command, ...server.transport.args].join(" ")
                : server.transport.url}
            </Text>
          }
          status={`${providerLabel(server.provider, settings)}, ${compactPath(server.sourcePath)}`}
          control={
            <Button
              size="compact"
              variant="ghost"
              disabled={!canWrite || existingNames.has(server.name)}
              onClick={() => onCopy(server)}
            >
              Copy to Houston
            </Button>
          }
        />
      ))}
    </>
  );
}

function contributionsLabel(plugin: {
  contributions?:
    | {
        readonly skills?: number | undefined;
        readonly mcpServers?: number | undefined;
        readonly commands?: number | undefined;
        readonly agents?: number | undefined;
      }
    | undefined;
}): string {
  const parts: string[] = [];
  const push = (count: number | undefined, singular: string, plural: string) => {
    if (count === undefined || count === 0) return;
    parts.push(`${count} ${count === 1 ? singular : plural}`);
  };
  const contributions = plugin.contributions ?? {};
  push(contributions.skills, "skill", "skills");
  push(contributions.mcpServers, "MCP server", "MCP servers");
  push(contributions.commands, "command", "commands");
  push(contributions.agents, "subagent", "subagents");
  return parts.length === 0 ? "nothing Houston can count" : parts.join(", ");
}

export function AgentToolsSettingsPanel() {
  const scope = useSettingsScope();
  const settings = useScopedSettings();
  const canWrite = useScopedSettingsWriteAllowed();
  const updateSettings = useUpdateScopedSettings();
  const writeProjectTool = useProjectToolOverrideWrite();
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const [dialog, setDialog] = useState<ToolDialog | null>(null);
  const [removing, setRemoving] = useState<AgentToolsMcpServer | null>(null);
  const [skillFilter, setSkillFilter] = useState("");

  const environmentId = scope.target?.environmentId ?? null;
  const projectId = scope.target?.projectId ?? null;
  const scopeKind: ResolvedSettingsScope["kind"] = scope.scope.kind;
  const writeScopeIsProject = scopeKind === "project" || scopeKind === "checkout";
  const cwd =
    scopeKind === "project" || scopeKind === "checkout"
      ? scope.scope.members[0]?.workspaceRoot
      : undefined;

  const listTools = useAtomCommand(agentToolsList, { reportFailure: false });
  const probeServer = useAtomCommand(agentToolsProbe, { reportFailure: false });
  const signOut = useAtomCommand(signOutMcpOAuth, { reportFailure: false });
  // The effect below calls the latest command without re-running when its identity changes.
  const requestTools = useEffectEvent((input: Parameters<typeof listTools>[0]) => listTools(input));
  // A switch shows the value it was set to until the reread list arrives.
  const [switching, setSwitching] = useState<Readonly<Record<string, boolean>>>({});
  // Kept with the scope it was read for, so a reload after a write keeps the rows in place.
  const [loaded, setLoaded] = useState<{ scope: string; tools: AgentToolsList } | null>(null);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [toolsPending, setToolsPending] = useState(true);
  const [toolsReload, setToolsReload] = useState(0);
  const statusQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : agentToolsStatus({ environmentId, input: projectId === null ? {} : { projectId } }),
  );
  const nativeQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : agentToolsDiscoverNative({ environmentId, input: cwd === undefined ? {} : { cwd } }),
  );
  const rulesQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : agentToolsRules({ environmentId, input: cwd === undefined ? {} : { cwd } }),
  );
  const pluginsQuery = useEnvironmentQuery(
    environmentId === null ? null : agentToolsPlugins({ environmentId, input: {} }),
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const openInEditor = useOpenInPreferredEditor(
    environmentId,
    serverConfig?.availableEditors ?? [],
  );

  const toolsScope = `${environmentId ?? ""}\0${projectId ?? ""}`;
  const tools = loaded?.scope === toolsScope ? loaded.tools : null;
  const servers = tools?.mcpServers ?? [];
  const skills = tools?.skills ?? [];
  const statusByName = new Map(
    (statusQuery.data?.servers ?? []).map((status) => [status.name, status] as const),
  );
  const existingNames = new Set<string>(servers.map((server) => server.name));
  const visibleSkills = skills.filter((skill) =>
    skillFilter.trim().length === 0
      ? true
      : `${skill.name} ${skill.description ?? ""}`
          .toLowerCase()
          .includes(skillFilter.trim().toLowerCase()),
  );

  // The page reads what the server resolved, so it reads again once a write has landed.
  const reloadAfterWrite = {
    onSettled: () => {
      setToolsReload((value) => value + 1);
      statusQuery.refresh();
    },
  };

  const setServerEnabled = (name: string, enabled: boolean) => {
    if (!canWrite) return;
    setSwitching((current) => ({ ...current, [`server:${name}`]: enabled }));
    const current = settings.mcpServers[name];
    if (current === undefined) return;
    if (writeScopeIsProject) {
      writeProjectTool(
        "mcpServers",
        (overrides) => {
          const existing = overrides[name] as McpServerProjectOverride | undefined;
          return {
            ...overrides,
            [name]:
              existing?.transport === undefined
                ? { enabled }
                : { enabled, transport: existing.transport },
          };
        },
        reloadAfterWrite,
      );
      return;
    }
    updateSettings({ mcpServers: { [name]: { ...current, enabled } } }, reloadAfterWrite);
  };

  const setSkillEnabled = (skill: AgentToolsSkill, enabled: boolean) => {
    if (!canWrite) return;
    setSwitching((current) => ({ ...current, [`skill:${skill.name}`]: enabled }));
    if (writeScopeIsProject) {
      writeProjectTool(
        "disabledSkills",
        (overrides) => {
          const next = { ...overrides };
          if (enabled) delete next[skill.name];
          else next[skill.name] = true;
          return next;
        },
        reloadAfterWrite,
      );
      return;
    }
    const disabled = new Set(settings.disabledSkills.map((name) => name.toLowerCase()));
    if (enabled) disabled.delete(skill.name.toLowerCase());
    else disabled.add(skill.name.toLowerCase());
    updateSettings({ disabledSkills: [...disabled].toSorted() }, reloadAfterWrite);
  };

  const saveServers = (drafts: ReadonlyArray<AgentToolsServerDraft>, oldName?: string) => {
    if (!canWrite) return;
    if (writeScopeIsProject) {
      writeProjectTool(
        "mcpServers",
        (overrides) => {
          const next = { ...overrides };
          if (oldName !== undefined && oldName !== drafts[0]?.name) delete next[oldName];
          for (const draft of drafts) {
            next[draft.name] = {
              enabled: draft.config.enabled,
              transport: draft.config.transport,
            } satisfies McpServerProjectOverride;
          }
          return next;
        },
        reloadAfterWrite,
      );
    } else {
      const patch: Record<string, McpServerConfig | null> = {};
      for (const draft of drafts) patch[draft.name] = draft.config;
      if (oldName !== undefined && oldName !== drafts[0]?.name) patch[oldName] = null;
      updateSettings({ mcpServers: patch }, reloadAfterWrite);
    }
    setDialog(null);
  };

  const removeServer = (server: AgentToolsMcpServer) => {
    if (!canWrite) return;
    if (writeScopeIsProject) {
      writeProjectTool(
        "mcpServers",
        (overrides) => {
          const next = { ...overrides };
          delete next[server.name];
          return next;
        },
        reloadAfterWrite,
      );
    } else {
      updateSettings({ mcpServers: { [server.name]: null } }, reloadAfterWrite);
    }
    setDialog(null);
  };

  // A status read reuses the last answer, so checking again asks the server itself.
  const checkAgain = async (name: string) => {
    if (environmentId === null) return;
    await probeServer({
      environmentId,
      input: projectId === null ? { name } : { projectId, name },
    });
    statusQuery.refresh();
  };

  const signOutOf = async (owner: string, name: string) => {
    setDialog(null);
    if (environmentId === null) return;
    const result = await signOut({ environmentId, input: { owner, server: name } });
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: `Could not sign out of ${name}` });
    }
    statusQuery.refresh();
  };

  const openRule = async (path: string) => {
    const result = await openInEditor(path);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: "Could not open the file",
        description: path,
      });
    }
  };

  const copyNativeServer = (native: HoustonNativeMcpServer) => {
    setDialog({ mode: "copy", native });
  };

  const editingServer = dialog?.mode === "edit" ? dialog.server : undefined;
  const editingConfig =
    editingServer === undefined ? undefined : settings.mcpServers[editingServer.name];
  const editingStatus =
    editingServer === undefined ? undefined : statusByName.get(editingServer.name);
  const signedInOwner =
    editingStatus?.state === "connected" && canWrite ? editingStatus.owner : undefined;
  const copyNative = dialog?.mode === "copy" ? dialog.native : undefined;
  const copyConfig: McpServerConfig | undefined =
    copyNative === undefined
      ? undefined
      : copyNative.transport.kind === "stdio"
        ? {
            enabled: true,
            transport: {
              type: "stdio",
              command: copyNative.transport.command,
              args: copyNative.transport.args,
              env: [],
            },
          }
        : {
            enabled: true,
            transport: { type: "http", url: copyNative.transport.url, headers: [] },
          };

  const ruleProviders = (rulesQuery.data?.providers ?? []).filter(
    (provider) => provider.files.length > 0,
  );
  const providersWithoutFiles = (rulesQuery.data?.providers ?? []).filter(
    (provider) => provider.files.length === 0,
  );
  const mcpSearchTarget = searchableSetting("mcp-servers");
  const addSearchTarget = searchableSetting("mcp-add-server");

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- loads the resolved tools over RPC for the selected scope and drops a reply that arrives after the scope changed or the page unmounted.
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- marks the request in flight before it starts.
    setToolsPending(true);
    void requestTools({
      environmentId,
      input: projectId === null ? {} : { projectId },
    }).then((outcome) => {
      if (cancelled) return;
      setToolsPending(false);
      if (outcome._tag === "Success") {
        setLoaded({ scope: `${environmentId}\0${projectId ?? ""}`, tools: outcome.value });
        setSwitching({});
        setToolsError(null);
        return;
      }
      const cause = outcome.cause;
      const error = cause === undefined ? undefined : Cause.squash(cause);
      setToolsError(
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "The tools could not be read.",
      );
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- toolsReload re-runs the request after a save or removal.
  }, [environmentId, projectId, toolsReload]);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- opens the add dialog for a settings-search deep link, then clears the router hash it came from.
  useEffect(() => {
    if (hash.replace(LEADING_HASH, "") !== addSearchTarget.id) return;
    if (!canWrite) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the deep link is a one-time request to open the dialog.
    setDialog({ mode: "add" });
    void navigate({ hash: "", replace: true, hashScrollIntoView: false });
  }, [addSearchTarget.id, canWrite, hash, navigate]);

  if (environmentId === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id={mcpSearchTarget.id} title="MCP servers">
          <SettingsRow
            title="No environment connected"
            description="Connect an environment to add MCP servers for its agents."
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      {scopeKind === "checkout" ? (
        <div>
          <Text as="p" variant="caption" tone="muted">
            This checkout uses its project's Tools settings; changes apply to the whole project.
          </Text>
        </div>
      ) : null}

      <SettingsSection
        id={mcpSearchTarget.id}
        title="MCP servers"
        headerAction={
          <Button
            size="compact"
            variant="outline"
            disabled={!canWrite}
            onClick={() => setDialog({ mode: "add" })}
          >
            <PlusIcon />
            Add server
          </Button>
        }
      >
        {toolsPending && tools === null ? (
          <LoadingRows />
        ) : toolsError !== null ? (
          <SettingsRow
            title="Couldn't read MCP servers"
            description={
              <Text as="span" variant="caption" tone="danger">
                {toolsError}
              </Text>
            }
            control={
              <Button
                size="compact"
                variant="outline"
                onClick={() => setToolsReload((value) => value + 1)}
              >
                Try again
              </Button>
            }
          />
        ) : servers.length === 0 ? (
          <SettingsRow
            title="No MCP servers yet"
            description="Add one here and every agent gets its tools, signed in once."
            control={
              canWrite ? (
                <Button size="sm" onClick={() => setDialog({ mode: "add" })}>
                  <PlusIcon className="size-3" aria-hidden />
                  Add server
                </Button>
              ) : null
            }
          />
        ) : (
          servers.map((server) => (
            <ServerRow
              key={server.name}
              server={{ ...server, enabled: switching[`server:${server.name}`] ?? server.enabled }}
              status={statusByName.get(server.name)}
              environmentId={environmentId}
              config={settings.mcpServers[server.name]}
              canWrite={canWrite}
              onEdit={() => setDialog({ mode: "edit", server })}
              onToggle={(enabled) => setServerEnabled(server.name, enabled)}
              onCheckAgain={() => void checkAgain(server.name)}
              onSignedIn={statusQuery.refresh}
            />
          ))
        )}
      </SettingsSection>

      <SettingsSection
        title="In agents' own config"
        footer={
          <Text as="p" variant="caption" tone="muted">
            Agents load these themselves. Copy one to Houston to give it to every agent and turn it
            off per project.
          </Text>
        }
      >
        {nativeQuery.isPending ? (
          <LoadingRows />
        ) : nativeQuery.error !== null ? (
          <SettingsRow title="Couldn't read agents' config" description={nativeQuery.error} />
        ) : (nativeQuery.data?.servers.length ?? 0) === 0 ? (
          <SettingsRow
            title="No servers in agents' own config"
            description="Claude, Codex and Cursor load servers from ~/.claude.json, ~/.codex/config.toml or ~/.cursor/mcp.json when they have any."
          />
        ) : (
          <NativeServerRows
            servers={nativeQuery.data?.servers ?? []}
            settings={settings}
            existingNames={existingNames}
            canWrite={canWrite}
            onCopy={copyNativeServer}
          />
        )}
      </SettingsSection>

      <SettingsSection
        id="skills"
        title="Skills"
        headerAction={
          skills.length > MORE_THAN_A_FEW_SKILLS ? (
            <Input
              size="compact"
              className="w-44"
              value={skillFilter}
              placeholder="Filter skills"
              aria-label="Filter skills"
              onChange={(event) => setSkillFilter(event.target.value)}
            />
          ) : null
        }
      >
        {toolsPending && tools === null ? (
          <LoadingRows />
        ) : visibleSkills.length === 0 ? (
          <SettingsRow
            title={skills.length === 0 ? "No skills found" : "No skills match the filter"}
            description={
              skills.length === 0
                ? "Agents pick up skills from ~/.agents/skills and a project's .agents/skills."
                : undefined
            }
          />
        ) : (
          visibleSkills.map((skill) => (
            <SkillRow
              key={skill.name}
              skill={{ ...skill, enabled: switching[`skill:${skill.name}`] ?? skill.enabled }}
              settings={settings}
              canWrite={canWrite}
              onToggle={(enabled) => setSkillEnabled(skill, enabled)}
            />
          ))
        )}
      </SettingsSection>

      <SettingsSection
        id="rules"
        title="Rules"
        footer={
          providersWithoutFiles.length === 0 ? undefined : (
            <Text as="p" variant="caption" tone="muted">
              {listNames(
                providersWithoutFiles.map((provider) => providerLabel(provider.provider, settings)),
              )}{" "}
              {providersWithoutFiles.length === 1 ? "reads" : "read"} no instruction file Houston
              can see.
            </Text>
          )
        }
      >
        {rulesQuery.isPending ? (
          <LoadingRows />
        ) : rulesQuery.error !== null ? (
          <SettingsRow title="Couldn't read rule files" description={rulesQuery.error} />
        ) : ruleProviders.length === 0 ? (
          <SettingsRow
            title="No rules files"
            description="Agents read CLAUDE.md, AGENTS.md or GEMINI.md when a project has one."
          />
        ) : (
          ruleProviders.map((provider) => {
            const existing = provider.files.filter((file) => file.exists);
            const openable = existing[0];
            return (
              <SettingsRow
                key={provider.provider}
                title={providerLabel(provider.provider, settings)}
                description={
                  <Text as="span" variant="caption" tone="inherit" mono breakWords>
                    {ruleFilesLabel(provider.files)}
                  </Text>
                }
                status={provider.note ?? missingRuleFilesLabel(provider.files)}
                control={
                  <Button
                    size="compact"
                    variant="ghost"
                    disabled={openable === undefined}
                    onClick={() =>
                      openable === undefined ? undefined : void openRule(openable.path)
                    }
                  >
                    Open
                  </Button>
                }
              />
            );
          })
        )}
      </SettingsSection>

      <SettingsSection
        id="plugins"
        title="Plugins"
        footer={
          (pluginsQuery.data?.unsupportedProviders.length ?? 0) === 0 ? undefined : (
            <Text as="p" variant="caption" tone="muted">
              {listNames(pluginsQuery.data?.unsupportedProviders ?? [])} have no plugin store
              Houston can read.
            </Text>
          )
        }
      >
        {pluginsQuery.isPending ? (
          <LoadingRows />
        ) : pluginsQuery.error !== null ? (
          <SettingsRow title="Couldn't read plugins" description={pluginsQuery.error} />
        ) : (pluginsQuery.data?.plugins.length ?? 0) === 0 ? (
          <SettingsRow
            title="No plugins found"
            description="Plugins are installed by each agent; Houston lists the ones it can read."
          />
        ) : (
          (pluginsQuery.data?.plugins ?? []).map((plugin) => (
            <SettingsRow
              key={`${plugin.provider}:${plugin.id}`}
              title={plugin.name}
              description={`${providerLabel(plugin.provider, settings)} plugin, adds ${contributionsLabel(plugin)}`}
            />
          ))
        )}
      </SettingsSection>

      {dialog === null ? null : (
        <AgentToolsServerDialog
          environmentId={environmentId}
          projectId={projectId}
          existing={
            editingServer === undefined || editingConfig === undefined
              ? undefined
              : { name: editingServer.name, config: editingConfig }
          }
          existingNames={existingNames}
          writeScopeIsProject={writeScopeIsProject}
          initial={
            copyNative === undefined
              ? undefined
              : {
                  name: copyNative.name,
                  ...(copyConfig === undefined ? {} : { config: copyConfig }),
                  envVarNames: copyNative.envVarNames,
                  headerNames: copyNative.headerNames,
                }
          }
          onClose={() => setDialog(null)}
          onSave={saveServers}
          onRemove={
            editingServer === undefined
              ? undefined
              : writeScopeIsProject && editingServer.definedBy !== "project"
                ? undefined
                : () => {
                    setRemoving(editingServer);
                    setDialog(null);
                  }
          }
          onSignOut={
            editingServer === undefined || signedInOwner === undefined
              ? undefined
              : () => void signOutOf(signedInOwner, editingServer.name)
          }
        />
      )}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Agents stop getting this server. Its stored secrets are deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing !== null) removeServer(removing);
                setRemoving(null);
              }}
            >
              Remove server
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}
