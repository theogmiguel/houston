import {
  AuthOrchestrationReadScope,
  resolveEnvironmentMachineKind,
  type McpServerConfig,
  type ProviderDriverKind,
} from "@houston-app/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { BlocksIcon, CpuIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../../../hooks/useSettings";
import { useT } from "../../../../i18n/useT";
import { environmentCatalog } from "../../../../connection/catalog";
import { serverEnvironment } from "../../../../state/server";
import { useEnvironmentsWithScope } from "../../../../state/session";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { sourceControlIcon } from "../../../../sourceControlPresentation";
import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { ProviderInstanceIcon } from "../../../chat/ProviderInstanceIcon";
import { EnvironmentMachineIcon } from "../../../EnvironmentMachineIcon";
import { ProviderUpdatesAction } from "../../../ProviderUpdatesAction";
import { Button } from "../../../ui/button";
import { RefreshIcon } from "../../../ui/refresh-icon";
import { TRACKER_ICONS } from "../../IssueTrackerSettings";
import { AddProviderInstanceDialog } from "../../AddProviderInstanceDialog";
import { AgentToolsServerDialog } from "../../AgentToolsServerDialog";
import { InferenceServerDialog } from "../../InferenceServerDialog";
import { SecretProviderDialog } from "../../SecretProviderDialog";
import { SettingsPageContainer, SettingsRow, SettingsSearchTarget } from "../../settingsLayout";
import { searchableSetting } from "../../settingsSearch";
import { LinkRow } from "../../shell/LinkRow";
import { MoreRows } from "../../shell/MoreRows";
import { TabSection } from "../../shell/TabSection";
import { AddConnectionMenu, type AddKind } from "./AddConnectionMenu";
import { AgentMachineRows, AgentSuggestions } from "./AgentMachineRows";
import { ProviderAutoUpdateRow, ProviderUpdateChecksRow } from "./AgentUpdateRows";
import { ConnectionRow, connectionsGrid, connectionsMinWidth } from "./ConnectionCells";
import {
  agentCell,
  agentRows,
  hostCell,
  hostRows,
  inferenceCell,
  inferenceRows,
  mcpCell,
  mcpRowNames,
  trackerCell,
  trackerRows,
  type Cell,
  type MachineSnapshot,
} from "./connectionsModel";
import { ScreenRows } from "./ScreenRows";
import { useMachines, type Machine } from "./useMachines";

type Dialog =
  | { kind: "agent"; machine: Machine; driver?: ProviderDriverKind }
  | { kind: "mcp"; machine: Machine; initial?: { name: string; config: McpServerConfig } }
  | { kind: "inference"; machine: Machine }
  | { kind: "secret"; machine: Machine };

/** A secret's value never travels: the copy starts with it blank for the person to supply. */
function withoutSecrets(config: McpServerConfig): { config: McpServerConfig; hadSecrets: boolean } {
  let hadSecrets = false;
  const blank = <T extends { sensitive: boolean; value: string }>(variables: ReadonlyArray<T>) =>
    variables.map((variable) => {
      if (!variable.sensitive) return variable;
      hadSecrets = true;
      // Redacted would claim the other machine already holds the value.
      return { ...variable, value: "", valueRedacted: false };
    });
  const transport =
    config.transport.type === "stdio"
      ? { ...config.transport, env: blank(config.transport.env) }
      : { ...config.transport, headers: blank(config.transport.headers) };
  return { config: { ...config, transport }, hadSecrets };
}

function machineNote(machine: Machine): string {
  if (machine.primary) return "This computer";
  if (machine.environment.entry.target._tag === "SshConnectionTarget") return "Linked over SSH";
  return machine.environment.displayUrl ?? "Linked";
}

function MachineHeading({
  machine,
  onReconnect,
}: {
  readonly machine: Machine;
  readonly onReconnect: () => void;
}) {
  const t = useT();
  return (
    <div data-machine-column={machine.label} className="flex min-w-0 items-start gap-2 text-body">
      <EnvironmentMachineIcon
        kind={resolveEnvironmentMachineKind(machine.environment.serverConfig)}
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div className="min-w-0">
        <div className="font-semibold break-words">{machine.label}</div>
        {machine.state === "offline" ? (
          <>
            <div className="text-warning-foreground">{t("Offline")}</div>
            <Button variant="outline" size="xs" onClick={onReconnect}>
              {t("Reconnect")}
            </Button>
          </>
        ) : (
          <div className="break-words text-muted-foreground">{t(machineNote(machine))}</div>
        )}
      </div>
    </div>
  );
}

function McpDialog({
  dialog,
  onClose,
  onSave,
}: {
  readonly dialog: Extract<Dialog, { kind: "mcp" }>;
  readonly onClose: () => void;
  readonly onSave: (servers: Record<string, McpServerConfig>) => void;
}) {
  const settings = useEnvironmentSettings(dialog.machine.environmentId);
  return (
    <AgentToolsServerDialog
      environmentId={dialog.machine.environmentId}
      projectId={null}
      existingNames={new Set(Object.keys(settings.mcpServers))}
      writeScopeIsProject={false}
      initial={dialog.initial}
      onClose={onClose}
      onSave={(drafts) =>
        onSave(Object.fromEntries(drafts.map((draft) => [draft.name, draft.config])))
      }
    />
  );
}

function AddDialogs({
  dialog,
  onClose,
  onSaveMcp,
}: {
  readonly dialog: Dialog;
  readonly onClose: () => void;
  readonly onSaveMcp: (machine: Machine, servers: Record<string, McpServerConfig>) => void;
}) {
  const navigate = useNavigate();
  const { environmentId, label, snapshot } = dialog.machine;
  if (dialog.kind === "agent") {
    return (
      <AddProviderInstanceDialog
        open
        environmentId={environmentId}
        environmentLabel={label}
        initialDriver={dialog.driver}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        onCreated={(instanceId) => {
          void navigate({
            to: "/settings/providers",
            search: { machine: environmentId, instanceId } as never,
          });
        }}
      />
    );
  }
  if (dialog.kind === "mcp") {
    return (
      <McpDialog
        dialog={dialog}
        onClose={onClose}
        onSave={(servers) => {
          onSaveMcp(dialog.machine, servers);
          onClose();
        }}
      />
    );
  }
  if (dialog.kind === "inference") {
    return (
      <InferenceServerDialog
        environmentId={environmentId}
        environmentLabel={label}
        existingIds={new Set((snapshot?.inference ?? []).map((server) => String(server.id)))}
        onClose={onClose}
        onSaved={onClose}
      />
    );
  }
  return (
    <SecretProviderDialog
      environmentId={environmentId}
      environmentLabel={label}
      existingIds={new Set(Object.keys(snapshot?.settings.secretProviders ?? {}))}
      onClose={onClose}
    />
  );
}

export function ConnectionsTab() {
  const t = useT();
  const navigate = useNavigate();
  const machines = useMachines();
  const snapshots = machines.flatMap((machine): MachineSnapshot[] =>
    machine.snapshot === null ? [] : [machine.snapshot],
  );
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // What the last action on a cell failed with, shown on that cell.
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [updating, setUpdating] = useState<ReadonlySet<string>>(new Set());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const refreshable = useEnvironmentsWithScope(
    machines.filter((machine) => machine.state === "ready").map((machine) => machine.environment),
    AuthOrchestrationReadScope,
  );
  const reachable = machines.filter((machine) => machine.state === "ready");
  const named = machines.length > 1;
  const loading = machines.some((machine) => machine.state === "loading");

  const cellKey = (machine: Machine, row: string) => `${machine.environmentId}\0${row}`;
  const settle = (
    key: string,
    result: Awaited<ReturnType<typeof updateSettings>> | Awaited<ReturnType<typeof updateProvider>>,
  ) => {
    setFailures((current) => {
      const next = { ...current };
      delete next[key];
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        next[key] = error instanceof Error ? error.message : "The request failed.";
      }
      return next;
    });
  };
  const withOutcome = (machine: Machine, row: string, cell: Cell): Cell => {
    const key = cellKey(machine, row);
    if (updating.has(key)) return { tone: "pending", text: "Updating" };
    const error = failures[key];
    return error === undefined ? cell : { ...cell, error };
  };

  const saveMcp = async (machine: Machine, servers: Record<string, McpServerConfig>) => {
    const result = await updateSettings({
      environmentId: machine.environmentId,
      input: { patch: { mcpServers: servers } },
    });
    for (const name of Object.keys(servers)) settle(cellKey(machine, `mcp:${name}`), result);
  };

  const openScreen = (
    machine: Machine,
    to: "/settings/tools" | "/settings/source-control" | "/settings/inference",
    hash?: string,
  ) => {
    void navigate({
      to,
      search: { machine: machine.environmentId } as never,
      ...(hash === undefined ? {} : { hash }),
    });
  };

  const onAdd = (kind: AddKind, machine: Machine | undefined) => {
    if (kind === "machine") {
      void navigate({ to: "/settings/machines", state: { addEnvironment: true } as never });
      return;
    }
    if (machine === undefined) return;
    switch (kind) {
      case "agent":
      case "mcp":
      case "inference":
      case "secret":
        setDialog({ kind, machine });
        return;
      case "source-control":
        openScreen(machine, "/settings/source-control", searchableSetting("source-control").id);
        return;
      case "issue-tracker":
        openScreen(machine, "/settings/source-control", searchableSetting("issue-trackers").id);
        return;
      case "device":
      case "task-source":
        void navigate({
          to: kind === "device" ? "/settings/devices" : "/settings/task-sources",
          search: { machine: machine.environmentId } as never,
        });
        return;
    }
  };

  const openAgent = (machine: Machine, instanceId: string) => {
    void navigate({
      to: "/settings/providers",
      search: { machine: machine.environmentId, instanceId } as never,
    });
  };

  const rows = agentRows(snapshots);
  const hosts = hostRows(snapshots);
  const trackers = trackerRows(snapshots);
  const mcpNames = mcpRowNames(snapshots);
  const servers = inferenceRows(snapshots);

  const refresh = async () => {
    setIsRefreshing(true);
    await Promise.all(
      reachable
        .filter((machine) => refreshable.has(machine.environmentId))
        .map((machine) =>
          refreshProviders({
            environmentId: machine.environmentId,
            input: { refreshModels: true, reloadSecrets: true },
          }),
        ),
    );
    setIsRefreshing(false);
  };

  const emptyRow = (title: string) => <SettingsRow title={loading ? t("Loading") : t(title)} />;

  return (
    <SettingsPageContainer>
      <div className="-mx-1 overflow-x-auto px-1 pb-1">
        {/* A clipping card, unlike a hidden-overflow one, lets the name column stick. */}
        <div
          className="flex flex-col gap-8 **:data-[slot=settings-group]:overflow-clip"
          style={connectionsMinWidth(machines.length)}
        >
          <div className="grid items-start gap-x-4 px-4" style={connectionsGrid(machines.length)}>
            <div className="sticky left-0 z-10 -ms-4 bg-background">
              <AddConnectionMenu machines={machines} onAdd={onAdd} />
            </div>
            {machines.map((machine) => (
              <MachineHeading
                key={machine.environmentId}
                machine={machine}
                onReconnect={() => void retryNow(machine.environmentId)}
              />
            ))}
          </div>

          <TabSection
            id="agents"
            headerAction={
              <span className="flex items-center gap-2">
                <ProviderUpdatesAction />
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={isRefreshing || refreshable.size === 0}
                  aria-busy={isRefreshing}
                  aria-label={t("Refresh provider status")}
                  onClick={() => void refresh()}
                >
                  <RefreshIcon refreshing={isRefreshing} />
                </Button>
              </span>
            }
          >
            <SettingsSearchTarget id={searchableSetting("providers").id}>
              <div className="divide-y divide-border">
                {reachable.map((machine) => (
                  <AgentSuggestions key={machine.environmentId} machine={machine} />
                ))}
                {rows.length === 0 ? emptyRow("No agents yet") : null}
                <div className="divide-y divide-border px-4">
                  {rows.map((row) => (
                    <ConnectionRow
                      key={row.instanceId}
                      name={row.name}
                      nested={row.nested}
                      machines={machines}
                      mark={
                        <ProviderInstanceIcon
                          driverKind={row.driver}
                          displayName={row.name}
                          accentColor={row.accentColor}
                          acpRegistryAgentId={row.acpRegistryAgentId}
                          acpRegistryIconUrl={row.acpRegistryIconUrl}
                          showBadge={Boolean(row.accentColor)}
                          className="size-4"
                          iconClassName="size-4"
                        />
                      }
                      cell={(machine) =>
                        withOutcome(
                          machine,
                          `agent:${row.instanceId}`,
                          agentCell(machine.snapshot!, row),
                        )
                      }
                      onOpen={() => {
                        const machine =
                          reachable.find(
                            (candidate) => agentCell(candidate.snapshot!, row).action !== "add",
                          ) ?? reachable[0];
                        if (machine) openAgent(machine, row.instanceId);
                      }}
                      onPress={(machine, cell) => {
                        if (cell.action === "add") {
                          setDialog({ kind: "agent", machine, driver: row.driver });
                          return;
                        }
                        if (cell.action !== "update") {
                          openAgent(machine, row.instanceId);
                          return;
                        }
                        const key = cellKey(machine, `agent:${row.instanceId}`);
                        setUpdating((current) => new Set(current).add(key));
                        void updateProvider({
                          environmentId: machine.environmentId,
                          input: { provider: row.driver, instanceId: row.instanceId },
                        }).then((result) => {
                          setUpdating((current) => {
                            const next = new Set(current);
                            next.delete(key);
                            return next;
                          });
                          settle(key, result);
                        });
                      }}
                    />
                  ))}
                </div>
              </div>
            </SettingsSearchTarget>
            <MoreRows
              targetIds={[
                "provider-update-checks",
                "provider-auto-update",
                searchableSetting("provider-health-check-interval").id,
                searchableSetting("usage-providers").id,
                searchableSetting("cursor-keychain-usage").id,
              ]}
            >
              <ProviderUpdateChecksRow />
              <ProviderAutoUpdateRow />
              {reachable.map((machine, index) => (
                <AgentMachineRows
                  key={machine.environmentId}
                  machine={machine}
                  named={named}
                  anchor={index === 0}
                />
              ))}
            </MoreRows>
          </TabSection>

          <TabSection id="tools">
            {hosts.length + trackers.length + mcpNames.length === 0 ? null : (
              <div className="divide-y divide-border px-4">
                {hosts.map((host) => {
                  const definition = sourceControlClients.find(host.kind);
                  const Icon = definition ? sourceControlIcon(definition) : BlocksIcon;
                  return (
                    <ConnectionRow
                      key={host.kind}
                      name={host.label}
                      machines={machines}
                      mark={<Icon className="size-4" aria-hidden />}
                      cell={(machine) => hostCell(machine.snapshot!, host.kind)}
                      onPress={(machine) =>
                        openScreen(
                          machine,
                          "/settings/source-control",
                          searchableSetting("source-control").id,
                        )
                      }
                    />
                  );
                })}
                {trackers.map((tracker) => {
                  const Icon = TRACKER_ICONS[tracker.tracker] ?? BlocksIcon;
                  return (
                    <ConnectionRow
                      key={tracker.tracker}
                      name={tracker.displayName}
                      machines={machines}
                      mark={<Icon className="size-4" aria-hidden />}
                      cell={(machine) => trackerCell(machine.snapshot!, tracker.tracker)}
                      onPress={(machine) =>
                        openScreen(
                          machine,
                          "/settings/source-control",
                          searchableSetting("issue-trackers").id,
                        )
                      }
                    />
                  );
                })}
                {mcpNames.map((name) => (
                  <ConnectionRow
                    key={name}
                    name={name}
                    machines={machines}
                    mark={<BlocksIcon className="size-4" aria-hidden />}
                    cell={(machine) =>
                      withOutcome(machine, `mcp:${name}`, mcpCell(machine.snapshot!, name))
                    }
                    onPress={(machine, cell) => {
                      if (cell.action !== "copy") {
                        openScreen(machine, "/settings/tools", searchableSetting("mcp-servers").id);
                        return;
                      }
                      const source = snapshots.find(
                        (snapshot) => snapshot.settings.mcpServers[name] !== undefined,
                      )?.settings.mcpServers[name];
                      if (source === undefined) return;
                      const { config, hadSecrets } = withoutSecrets(source);
                      if (hadSecrets) {
                        setDialog({ kind: "mcp", machine, initial: { name, config } });
                      } else {
                        void saveMcp(machine, { [name]: config });
                      }
                    }}
                  />
                ))}
              </div>
            )}
            <LinkRow label="MCP servers, skills, rules and plugins" to="/settings/tools" />
            <LinkRow label="Source control and issue trackers" to="/settings/source-control" />
          </TabSection>

          <TabSection id="local-models">
            {servers.length === 0 ? null : (
              <div className="divide-y divide-border px-4">
                {servers.map((server) => (
                  <ConnectionRow
                    key={server.id}
                    name={server.displayName}
                    machines={machines}
                    mark={<CpuIcon className="size-4" aria-hidden />}
                    cell={(machine) => inferenceCell(machine.snapshot!, server.id)}
                    onPress={(machine, cell) => {
                      if (cell.action === "add") setDialog({ kind: "inference", machine });
                      else openScreen(machine, "/settings/inference");
                    }}
                  />
                ))}
              </div>
            )}
            <LinkRow label="Inference servers" to="/settings/inference" />
          </TabSection>
        </div>
      </div>

      <ScreenRows machines={machines} />

      {dialog === null ? null : (
        <AddDialogs
          dialog={dialog}
          onClose={() => setDialog(null)}
          onSaveMcp={(machine, patch) => void saveMcp(machine, patch)}
        />
      )}
    </SettingsPageContainer>
  );
}
