import { useLocation } from "@tanstack/react-router";
import { FolderIcon, LaptopIcon, LayersIcon, MonitorIcon, ServerIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useT, type Translate } from "../../../i18n/useT";
import type { SidebarProjectSnapshot } from "../../../sidebarProjectGrouping";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../../state/environments";
import { Button } from "../../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSearchInput,
  MenuTrigger,
} from "../../ui/menu";
import { useOptionalSettingsScope } from "../SettingsScopeContext";
import { resolveSettingsScope, type SettingsScopeSearch } from "../settingsScope";
import {
  ALL_ENVIRONMENTS_VALUE,
  ALL_PROJECTS_VALUE,
  environmentAxisValue,
  projectAxisValue,
  projectScopeMenuGroups,
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeEnvironmentAddress,
  settingsScopeEnvironmentLabel,
  settingsScopeEnvironmentLabels,
  settingsScopeProjectMachines,
} from "../settingsScopeAxis";
import { isProjectScopedSettingKey } from "../scopedSettings";
import { normalizeSettingsPathname, type SettingsSectionDef } from "./sections";
import { useSettingsSection } from "./useSettingsSection";

export const SETTINGS_DEVICE_ONLY_PATHS: ReadonlySet<string> = new Set([
  "/settings/appearance",
  "/settings/theme",
  "/settings/keybindings",
  "/settings/snap-shot",
  "/settings/about",
  "/settings/open-source-licenses",
  "/settings/machines",
  // Network access and authorized clients belong to the environment serving this app.
  "/settings/access",
  "/usage",
  "/settings/usage",
]);

/** Tabs whose settings no project can change, so only the machine is worth choosing. */
export const SETTINGS_MACHINE_ONLY_PATHS: ReadonlySet<string> = new Set([
  "/settings/app",
  "/settings/connections",
  "/settings/storage",
]);

/** Whether a project can change anything on a page, so choosing one there means something. */
export function hasProjectAxis(pathname: string, section: SettingsSectionDef | undefined): boolean {
  if (section !== undefined) return section.projectScoped === true;
  return !SETTINGS_MACHINE_ONLY_PATHS.has(pathname);
}

const SCOPE_TRIGGER_CLS = "min-w-0 max-w-72 shrink";
const SCOPE_TRIGGER_ICON_CLS = "size-3.5 shrink-0 text-muted-foreground";
const SCOPE_SECONDARY_CLS = "text-xs text-muted-foreground";
const SCOPE_PATH_CLS = `${SCOPE_SECONDARY_CLS} font-mono`;
const SCOPE_OFFLINE_CLS = SCOPE_SECONDARY_CLS;

interface SettingsScopeMenuProps {
  readonly value: SettingsScopeSearch;
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly environments: readonly EnvironmentPresentation[];
  readonly singleEnvironment: boolean;
  readonly onChange: (next: SettingsScopeSearch) => void;
}

export function AppliesTo() {
  const t = useT();
  const scope = useOptionalSettingsScope();
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const section = useSettingsSection();
  const { environments } = useEnvironments();
  // The Connections tab shows every machine, and an agent's title names its own.
  if (scope === null || pathname === "/settings/connections") return null;
  if (SETTINGS_DEVICE_ONLY_PATHS.has(pathname)) return null;
  const agentScreen = pathname === "/settings/providers";
  const machineOnly = !hasProjectAxis(pathname, section);
  // One machine and nothing chosen leaves nothing to say on a tab without a project axis.
  if (machineOnly && environments.length < 2 && !scope.search.machine) return null;
  const props: SettingsScopeMenuProps = {
    value: scope.search,
    singleEnvironment: scope.singleEnvironment,
    groups: scope.groups,
    environments,
    onChange: scope.selectScope,
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-body text-muted-foreground">
      <span className="shrink-0">{t("Applies to")}</span>
      {machineOnly ? null : <ProjectScopeMenu {...props} />}
      {agentScreen ? null : <EnvironmentScopeMenu {...props} />}
    </div>
  );
}

interface ScopeOption {
  value: string;
  label: string;
  secondary?: string | undefined;
  secondaryMono?: boolean | undefined;
  offline?: boolean | undefined;
  detail?: string | undefined;
}

function ScopeTrigger({
  ariaLabel,
  label,
  icon,
  offline,
  detail,
}: {
  ariaLabel: string;
  label: string;
  icon: ReactNode;
  offline?: boolean | undefined;
  detail?: string | undefined;
}) {
  const t = useT();
  return (
    <MenuTrigger
      aria-label={`${ariaLabel}: ${label}`}
      render={<Button variant="secondary" size="sm" touch="exempt" />}
      className={SCOPE_TRIGGER_CLS}
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      {offline ? <span className={SCOPE_OFFLINE_CLS}>{t("Offline")}</span> : null}
      {detail ? <span className={SCOPE_SECONDARY_CLS}>{detail}</span> : null}
    </MenuTrigger>
  );
}

function ScopeOptionLabel({ option }: { option: ScopeOption }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate">{option.label}</span>
      {option.secondary ? (
        <span className={option.secondaryMono ? SCOPE_PATH_CLS : SCOPE_SECONDARY_CLS}>
          {option.secondary}
        </span>
      ) : null}
    </span>
  );
}

function ScopeMenu({
  ariaLabel,
  icon,
  label,
  value,
  options,
  allOption,
  searchLabel,
  onChange,
  offline,
  detail,
}: {
  ariaLabel: string;
  icon: ReactNode;
  label: string;
  value: string;
  options: ScopeOption[];
  allOption: ScopeOption | null;
  searchLabel: string;
  onChange: (next: string) => void;
  offline?: boolean | undefined;
  detail?: string | undefined;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const choices = allOption ? [allOption, ...options] : options;
  const searchable = choices.length > 8;
  const needle = query.trim().toLowerCase();
  const visible = searchable
    ? choices.filter((option) =>
        `${option.label} ${option.secondary ?? ""} ${option.value}`.toLowerCase().includes(needle),
      )
    : choices;
  return (
    <Menu
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <ScopeTrigger
        ariaLabel={ariaLabel}
        label={label}
        icon={icon}
        offline={offline}
        detail={detail}
      />
      <MenuPopup align="start" className={searchable ? "w-80" : undefined}>
        <div className="w-72 max-w-full">
          {searchable ? (
            <MenuSearchInput
              autoFocus
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          ) : null}
          <MenuRadioGroup
            value={value}
            onValueChange={(next) => {
              if (typeof next === "string") onChange(next);
            }}
          >
            {visible.length === 0 ? <MenuItem disabled>{t("No matches found.")}</MenuItem> : null}
            {visible.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} closeOnClick>
                <span className="flex min-w-0 items-center gap-2">
                  <ScopeOptionLabel option={option} />
                  {option.detail ? (
                    <span className={SCOPE_SECONDARY_CLS}>{option.detail}</span>
                  ) : null}
                  {option.offline ? (
                    <span className={SCOPE_OFFLINE_CLS}>{t("Offline")}</span>
                  ) : null}
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </div>
      </MenuPopup>
    </Menu>
  );
}

function EnvironmentScopeMenu({
  value,
  groups,
  environments,
  onChange,
  singleEnvironment,
}: SettingsScopeMenuProps) {
  const t = useT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolved = resolveSettingsScope(value, groups, environments);
  const environmentValue = environmentAxisValue(
    value,
    resolved.kind === "checkout" ? resolved.environmentId : null,
  );
  const selected = environments.find(
    (environment) => environment.environmentId === environmentValue,
  );
  const primary = selected?.environmentId === primaryEnvironmentId;
  const project = groups.find((group) => group.projectKey === value.project);
  const memberEnvironmentIds = project
    ? new Set(project.memberProjects.map((member) => member.environmentId))
    : null;
  const options = memberEnvironmentIds
    ? environments.filter((environment) => memberEnvironmentIds.has(environment.environmentId))
    : environments;
  return (
    <ScopeMenu
      ariaLabel={t("Environment scope")}
      icon={
        selected === undefined ? (
          <MonitorIcon aria-hidden className={SCOPE_TRIGGER_ICON_CLS} />
        ) : primary ? (
          <LaptopIcon aria-hidden className={SCOPE_TRIGGER_ICON_CLS} />
        ) : (
          <ServerIcon aria-hidden className={SCOPE_TRIGGER_ICON_CLS} />
        )
      }
      label={
        selected
          ? settingsScopeEnvironmentLabel(selected, environments)
          : environmentValue !== ALL_ENVIRONMENTS_VALUE
            ? t("Unavailable environment")
            : singleEnvironment
              ? t("No environments")
              : t("Every machine")
      }
      value={environmentValue}
      onChange={(next) => onChange(selectEnvironmentAxis(value, next))}
      searchLabel={t("Search environments")}
      offline={selected !== undefined && selected.connection.phase !== "connected"}
      allOption={
        singleEnvironment
          ? null
          : {
              value: ALL_ENVIRONMENTS_VALUE,
              label: t("Every machine"),
              secondary: t("Every connected machine"),
            }
      }
      options={options.map((environment) => {
        const { primary: label } = settingsScopeEnvironmentLabels(environment, environments);
        const isPrimary = environment.environmentId === primaryEnvironmentId;
        return {
          value: environment.environmentId,
          label,
          secondary: isPrimary
            ? t("This machine")
            : settingsScopeEnvironmentLabels(environment, environments).secondary ||
              settingsScopeEnvironmentAddress(environment),
          offline: environment.connection.phase !== "connected",
        };
      })}
    />
  );
}

/** How many settings the project overrides across the machines it lives on. */
function changedSettingCount(
  group: SidebarProjectSnapshot,
  environments: readonly EnvironmentPresentation[],
): number {
  const keys = new Set<string>();
  for (const member of group.memberProjects) {
    const overrides = environments.find(
      (environment) => environment.environmentId === member.environmentId,
    )?.serverConfig?.settings.projectSettingsOverrides?.[member.id];
    for (const key of Object.keys(overrides ?? {})) {
      if (!isProjectScopedSettingKey(key)) continue;
      // Both agent tools are one row, so they count once.
      keys.add(key === "enableAgentDeviceAccess" ? "enableAgentBrowserAccess" : key);
    }
  }
  return keys.size;
}

function changedDetail(count: number, t: Translate): string | undefined {
  if (count === 0) return undefined;
  return count === 1 ? t("1 changed") : t("{count} changed", { count });
}

function ProjectScopeMenu({ value, groups, environments, onChange }: SettingsScopeMenuProps) {
  const t = useT();
  const selected = groups.find((group) => group.projectKey === value.project);
  const projects = projectScopeMenuGroups(groups, value).map((group) => ({
    group,
    machines: settingsScopeProjectMachines(group, environments, true).join(", "),
  }));
  return (
    <ScopeMenu
      ariaLabel={t("Project scope")}
      icon={
        selected === undefined ? (
          <LayersIcon aria-hidden className={SCOPE_TRIGGER_ICON_CLS} />
        ) : (
          <FolderIcon aria-hidden className={SCOPE_TRIGGER_ICON_CLS} />
        )
      }
      label={
        selected?.displayName ?? (value.project ? t("Unavailable project") : t("Every project"))
      }
      value={projectAxisValue(value)}
      onChange={(next) => onChange(selectProjectAxis(value, next))}
      searchLabel={t("Search projects")}
      detail={selected ? changedDetail(changedSettingCount(selected, environments), t) : undefined}
      allOption={{ value: ALL_PROJECTS_VALUE, label: t("Every project") }}
      options={projects.map(({ group, machines }) => {
        const sameName = projects.filter(
          (other) =>
            other.group.projectKey !== group.projectKey &&
            other.group.displayName === group.displayName,
        );
        const secondary =
          sameName.length === 0
            ? undefined
            : sameName.some((other) => other.machines === machines)
              ? `${machines} · ${group.workspaceRoot}`
              : machines;
        return {
          value: group.projectKey,
          label: group.displayName,
          detail: changedDetail(changedSettingCount(group, environments), t),
          secondary: group.archived
            ? [t("Archived"), secondary].filter(Boolean).join(" · ")
            : secondary,
          secondaryMono: secondary?.includes(group.workspaceRoot) ?? false,
        };
      })}
    />
  );
}
