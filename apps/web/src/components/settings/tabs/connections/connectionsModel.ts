import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  resolveProviderInstanceEnabled,
  type HoustonAgentToolsServerStatus,
  type IssueTrackerConnection,
  type McpServerConfig,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type SourceControlProviderDiscoveryItem,
} from "@houston-app/contracts";
import type { InferenceServerSnapshot } from "@houston-app/contracts/houston/inference";
import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";

import { isProviderSettingsUpdateCandidate } from "../../../ProviderUpdateLaunchNotification.logic";
import { providerClients } from "../../providerDriverMeta";

/** What one connected machine has reported. `null` means that answer has not arrived yet. */
export interface MachineSnapshot {
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly mcpStatus: ReadonlyArray<HoustonAgentToolsServerStatus> | null;
  readonly mcpStatusError: string | null;
  readonly sourceControl: ReadonlyArray<SourceControlProviderDiscoveryItem> | null;
  readonly sourceControlError: string | null;
  readonly trackers: ReadonlyArray<IssueTrackerConnection> | null;
  readonly inference: ReadonlyArray<InferenceServerSnapshot> | null;
}

export type CellAction = "agent" | "update" | "add" | "copy" | "screen";

export interface Cell {
  readonly tone: "ready" | "attention" | "get" | "quiet" | "pending";
  readonly text: string;
  readonly action?: CellAction | undefined;
  /** Why it failed, shown under the cell. */
  readonly error?: string | undefined;
  readonly errorParams?: Readonly<Record<string, string>> | undefined;
}

const ready = (action: CellAction = "screen"): Cell => ({ tone: "ready", text: "Ready", action });
const attention = (text: string, action: CellAction = "screen"): Cell => ({
  tone: "attention",
  text,
  action,
});
const quiet = (text: string, action: CellAction = "screen"): Cell => ({
  tone: "quiet",
  text,
  action,
});
const get = (text: string, action: CellAction): Cell => ({ tone: "get", text, action });
export const CHECKING: Cell = { tone: "pending", text: "Checking" };

export interface AgentRow {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly name: string;
  /** A further instance of the provider on the row above. */
  readonly nested: boolean;
  readonly accentColor: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
}

function configString(config: unknown, key: string): string | undefined {
  if (config === null || typeof config !== "object") return undefined;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** The icon an ACP registry agent brings with it; a local command has none. */
export function registryIcon(instance: ProviderInstanceConfig | undefined) {
  if (configString(instance?.config, "source") === "local") return {};
  return {
    acpRegistryAgentId: configString(instance?.config, "agentId"),
    acpRegistryIconUrl: configString(instance?.config, "registryIconUrl"),
  };
}

/** The instances a machine lists: every saved one, plus the built-in slots in use. */
function machineInstances(
  machine: MachineSnapshot,
): Map<ProviderInstanceId, ProviderInstanceConfig> {
  const saved = machine.settings.providerInstances ?? {};
  const instances = new Map<ProviderInstanceId, ProviderInstanceConfig>();
  for (const definition of providerClients.definitions) {
    const driver = definition.driverKind;
    const id = defaultInstanceIdForDriver(driver);
    if (saved[id] !== undefined || definition.hasDefaultInstance === false) continue;
    if (driver === "cursor" && !machine.providers.some((entry) => entry.instanceId === id)) {
      continue;
    }
    if (
      driver === "codex" ||
      driver === "claudeAgent" ||
      resolveProviderInstanceEnabled({ driver })
    ) {
      instances.set(id, { driver });
    }
  }
  for (const [id, instance] of Object.entries(saved)) {
    instances.set(id as ProviderInstanceId, instance);
  }
  return instances;
}

export function agentRows(machines: ReadonlyArray<MachineSnapshot>): AgentRow[] {
  const found = new Map<ProviderInstanceId, ProviderInstanceConfig>();
  for (const machine of machines) {
    for (const [id, instance] of machineInstances(machine)) {
      if (!found.has(id)) found.set(id, instance);
    }
  }
  const order = providerClients.definitions.map((definition) => String(definition.driverKind));
  const rank = (driver: ProviderDriverKind) => {
    const index = order.indexOf(driver);
    return index === -1 ? order.length : index;
  };
  const entries = [...found].toSorted(
    ([leftId, left], [rightId, right]) =>
      rank(left.driver) - rank(right.driver) ||
      Number(rightId === defaultInstanceIdForDriver(right.driver)) -
        Number(leftId === defaultInstanceIdForDriver(left.driver)),
  );
  const seen = new Set<ProviderDriverKind>();
  return entries.map(([instanceId, instance]) => {
    const driver = instance.driver;
    // Registry agents are different programs that share a driver, so none nests under another.
    const nested = driver !== "acpRegistry" && seen.has(driver);
    seen.add(driver);
    return {
      instanceId,
      driver,
      nested,
      name:
        instance.displayName?.trim() || providerClients.get(driver)?.label || String(instanceId),
      accentColor: instance.accentColor,
      ...registryIcon(instance),
    };
  });
}

export function agentCell(machine: MachineSnapshot, row: AgentRow): Cell {
  const instance = machineInstances(machine).get(row.instanceId);
  const provider = machine.providers.find((entry) => entry.instanceId === row.instanceId);
  if (instance === undefined) {
    return provider && !provider.enabled ? quiet("Off", "agent") : get("Add", "add");
  }
  if (providerClients.get(instance.driver) === undefined) return quiet("Unsupported", "agent");
  if (!resolveProviderInstanceEnabled(instance)) return quiet("Off", "agent");
  if (provider === undefined) return CHECKING;
  const readiness = provider.readiness;
  if (readiness?.state === "turnedOff" || provider.status === "disabled") {
    return quiet("Off", "agent");
  }
  if (provider.availability === "unavailable") return quiet("Unsupported", "agent");
  if (provider.updateState?.status === "queued" || provider.updateState?.status === "running") {
    return { tone: "pending", text: "Updating" };
  }
  if (readiness?.state === "notInstalled") {
    return readiness.reason === "missing" ? get("Install", "agent") : attention("Error", "agent");
  }
  if (!provider.installed) return get("Install", "agent");
  if (readiness?.state === "signedOut") return attention("Sign in", "agent");
  if (readiness?.state === "rejected") return attention("Sign in again", "agent");
  if (readiness?.state === "outOfUsage") return attention("Out of usage", "agent");
  if (provider.auth.status === "unauthenticated") return attention("Sign in", "agent");
  const compatibility = provider.compatibilityAdvisory?.status;
  if (compatibility === "broken") return attention("Broken version", "agent");
  if (compatibility === "unsupported") return attention("Unsupported version", "agent");
  if (provider.versionAdvisory?.status === "behind_latest") {
    const cell = attention(
      "Update",
      isProviderSettingsUpdateCandidate(provider) ? "update" : "agent",
    );
    return provider.updateState?.status === "failed"
      ? { ...cell, error: provider.updateState.message ?? "The update failed." }
      : cell;
  }
  if (readiness?.state !== "ready") {
    if (provider.status === "error") return attention("Error", "agent");
    if (provider.status === "warning") return attention("Needs attention", "agent");
  }
  return ready("agent");
}

export function mcpRowNames(machines: ReadonlyArray<MachineSnapshot>): string[] {
  return [
    ...new Set(machines.flatMap((machine) => Object.keys(machine.settings.mcpServers))),
  ].toSorted();
}

export function mcpCell(machine: MachineSnapshot, name: string): Cell {
  const config: McpServerConfig | undefined = machine.settings.mcpServers[name];
  if (config === undefined) return get("Copy here", "copy");
  if (!config.enabled) return quiet("Off");
  if (machine.mcpStatus === null) {
    return machine.mcpStatusError === null ? CHECKING : quiet("Unknown");
  }
  const status = machine.mcpStatus.find((entry) => entry.name === name);
  if (status === undefined) return CHECKING;
  switch (status.state) {
    case "connected":
      return ready();
    case "off":
      return quiet("Off");
    case "needs-sign-in":
      return attention("Sign in");
    default:
      return status.variable === undefined
        ? { ...attention("Error"), error: status.message }
        : {
            ...attention("Error"),
            error: "Needs {variable}, which is not set.",
            errorParams: { variable: status.variable },
          };
  }
}

// Lookarounds rather than \b, so `GITHUB_PAT` matches and `path` does not.
const CREDENTIAL =
  /key|token|secret|pass|pwd|auth|credential|signature|cookie|bearer|dsn|(?<![a-z])pat(?![a-z])/i;
const URL_LIKE = /^[a-z][a-z\d+.-]*:\/\//i;
const FLAG = /^--?[a-z][\w.-]*$/i;
// A word, number, package or path: no spaces, quotes, `=`, `:` or braces to hide a value behind.
const PLAIN = /^[\w@./~^-]*$/;
/** Stands where something was left out, so the person sees what to type. */
const REMOVED = "REMOVED";

/** The address without user, password or query values; nothing of one that does not parse. */
function copyableUrl(value: string): string {
  if (!URL.canParse(value)) return REMOVED;
  const url = new URL(value);
  if (url.username === "" && url.password === "" && url.search === "" && url.hash === "") {
    return value;
  }
  url.username = "";
  url.password = "";
  url.hash = "";
  // A parameter without a value may itself be the token, so its name goes too.
  for (const [key, held] of Array.from(url.searchParams)) {
    if (held === "") url.searchParams.delete(key);
    else url.searchParams.set(key, REMOVED);
  }
  return url.toString();
}

/** Keeps only what is recognisably harmless; anything else is left out. */
function copyableArgument(arg: string, previous: string): string {
  if (FLAG.test(arg)) return CREDENTIAL.test(previous) ? REMOVED : arg;
  if (FLAG.test(previous) && CREDENTIAL.test(previous)) return REMOVED;
  if (URL_LIKE.test(arg)) return copyableUrl(arg);
  if (PLAIN.test(arg)) return arg;
  const equals = arg.indexOf("=");
  const name = arg.slice(0, equals);
  if (equals > 0 && FLAG.test(name) && !CREDENTIAL.test(name)) {
    return `${name}=${copyableArgument(arg.slice(equals + 1), name)}`;
  }
  return equals > 0 && FLAG.test(name) ? `${name}=${REMOVED}` : REMOVED;
}

/**
 * What another machine is offered of an MCP server, for the person to complete: no environment
 * or header value, and only the arguments and URL parts that cannot carry a credential.
 */
export function copyableMcpServer(config: McpServerConfig): McpServerConfig {
  const blank = <T extends { name: string; sensitive: boolean; value: string }>(
    variables: ReadonlyArray<T>,
  ) =>
    variables.map((variable) => ({
      ...variable,
      value: "",
      // What it held is unknown to be public, so what replaces it starts as a secret.
      sensitive: variable.sensitive || variable.value !== "" || CREDENTIAL.test(variable.name),
      // Redacted would claim the other machine already holds the value.
      valueRedacted: false,
    }));
  const { transport } = config;
  return {
    ...config,
    transport:
      transport.type === "stdio"
        ? {
            ...transport,
            args: transport.args.map((arg, index) =>
              copyableArgument(arg, transport.args[index - 1] ?? ""),
            ),
            env: blank(transport.env),
          }
        : {
            ...transport,
            url: copyableUrl(transport.url),
            headers: blank(transport.headers),
          },
  };
}

export function hostRows(machines: ReadonlyArray<MachineSnapshot>) {
  const rows = new Map<string, SourceControlProviderDiscoveryItem>();
  for (const machine of machines) {
    for (const item of machine.sourceControl ?? []) {
      const usable =
        item.auth.status === "authenticated" ||
        (item.status === "available" &&
          sourceControlClients.find(item.kind)?.credentials?.cliName !== undefined);
      if (usable && !rows.has(item.kind)) rows.set(item.kind, item);
    }
  }
  return [...rows.values()];
}

export function hostCell(machine: MachineSnapshot, kind: string): Cell {
  if (machine.sourceControl === null) {
    return machine.sourceControlError === null ? CHECKING : quiet("Unknown");
  }
  const item = machine.sourceControl.find((entry) => entry.kind === kind);
  if (item === undefined) return quiet("Unsupported");
  if (item.auth.status === "authenticated") return ready();
  if (item.status !== "available") return get("Install", "screen");
  return item.auth.status === "unauthenticated" ? attention("Sign in") : quiet("Unknown");
}

export function trackerRows(machines: ReadonlyArray<MachineSnapshot>) {
  const rows = new Map<string, IssueTrackerConnection>();
  for (const machine of machines) {
    for (const tracker of machine.trackers ?? []) {
      if (tracker.connected && !rows.has(tracker.tracker)) rows.set(tracker.tracker, tracker);
    }
  }
  return [...rows.values()];
}

export function trackerCell(machine: MachineSnapshot, trackerKind: string): Cell {
  if (machine.trackers === null) return CHECKING;
  const tracker = machine.trackers.find((entry) => entry.tracker === trackerKind);
  if (tracker === undefined) return quiet("Unsupported");
  if (!tracker.connected) return get("Add", "screen");
  return tracker.account === null ? attention("Sign in") : ready();
}

export function inferenceRows(machines: ReadonlyArray<MachineSnapshot>) {
  const rows = new Map<string, InferenceServerSnapshot>();
  for (const machine of machines) {
    for (const server of machine.inference ?? []) {
      if (!rows.has(server.id)) rows.set(server.id, server);
    }
  }
  return [...rows.values()];
}

export function inferenceCell(machine: MachineSnapshot, serverId: string): Cell {
  if (machine.inference === null) return CHECKING;
  const server = machine.inference.find((entry) => entry.id === serverId);
  if (server === undefined) return get("Add", "add");
  if (!server.enabled) return quiet("Off");
  switch (server.status) {
    case "ready":
      return ready();
    case "checking":
      return CHECKING;
    case "unreachable":
      return { ...attention("Unreachable"), error: server.message };
    case "error":
      return { ...attention("Error"), error: server.message };
  }
}
