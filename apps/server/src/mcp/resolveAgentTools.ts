import {
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  mcpServerTransportSummary,
  type ProjectId,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ServerProvider,
  type ServerSettings,
} from "@houston-app/contracts";
import { isSkillDisabled } from "@houston-app/shared/agentTools";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";

import type { McpProviderSessionTools } from "@houston-app/provider-core/server/mcpSession";

/**
 * The tools a thread's sessions get: project overrides applied, disabled
 * servers dropped. The fingerprint covers the full config (a rotated secret
 * counts) and is only compared, never sent.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
): McpProviderSessionTools {
  const effective = resolveProjectSettings(settings, projectId).settings;
  const servers: ResolvedMcpServer[] = Object.entries(effective.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name, server]) => ({ name, transport: server.transport }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  return agentTools(servers, effective.disabledSkills);
}

export function agentTools(
  servers: ReadonlyArray<ResolvedMcpServer>,
  skills: ReadonlyArray<string>,
): McpProviderSessionTools {
  const disabledSkills = [...new Set(skills)].toSorted();
  const fingerprint =
    servers.length === 0 && disabledSkills.length === 0
      ? ""
      : JSON.stringify({ servers, disabledSkills });
  return { servers, disabledSkills, fingerprint };
}

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

/**
 * What a project's sessions get, for a client to show. Skills come from the
 * providers' own scans; one a provider's config already turns off is left out,
 * since Houston can only add "off" rules.
 */
export function listAgentTools(input: {
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The folder the thread's agents work in; its scanned skills replace the machine's, as in the composer. */
  readonly cwd?: string | undefined;
}): AgentToolsList {
  const effective = resolveProjectSettings(input.settings, input.projectId).settings;
  const projectEntries =
    input.projectId === null
      ? undefined
      : input.settings.projectSettingsOverrides[input.projectId]?.mcpServers;
  const mcpServers = Object.entries(effective.mcpServers)
    .map(([name, server]): AgentToolsMcpServer => {
      const own = projectEntries !== undefined && Object.hasOwn(projectEntries, name);
      return {
        name,
        summary: mcpServerTransportSummary(server.transport),
        definedBy: own && projectEntries[name]!.transport !== undefined ? "project" : "settings",
        settingsEnabled: server.enabled,
        enabled: server.enabled,
      };
    })
    .toSorted(byName);
  const skills = new Map<
    string,
    { name: string; description?: string; providers: ProviderInstanceId[] }
  >();
  for (const provider of input.providers) {
    const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === input.cwd);
    for (const skill of workspace?.skills ?? provider.skills) {
      if (!skill.enabled) continue;
      const key = skill.name.toLowerCase();
      const entry = skills.get(key) ?? {
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        providers: [],
      };
      if (!entry.providers.includes(provider.instanceId)) entry.providers.push(provider.instanceId);
      skills.set(key, entry);
    }
  }
  return {
    mcpServers,
    skills: [...skills.values()]
      .map((skill): AgentToolsSkill => ({
        ...skill,
        settingsEnabled: !isSkillDisabled(effective.disabledSkills, skill.name),
        enabled: !isSkillDisabled(effective.disabledSkills, skill.name),
      }))
      .toSorted(byName),
  };
}
