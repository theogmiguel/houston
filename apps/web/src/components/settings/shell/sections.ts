import {
  AppWindowIcon,
  BellIcon,
  BlocksIcon,
  BotIcon,
  BrushCleaningIcon,
  CpuIcon,
  FlaskConicalIcon,
  GitCommitHorizontalIcon,
  GitCompareArrowsIcon,
  GlobeIcon,
  KeyRoundIcon,
  KeyboardIcon,
  ListChecksIcon,
  type LucideIcon,
  PaletteIcon,
  PencilLineIcon,
  PlayIcon,
  ServerIcon,
  ShieldCheckIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  TabletSmartphoneIcon,
  WorkflowIcon,
} from "lucide-react";

export type SettingsTabId = "threads" | "app" | "connections";

export type SettingsSectionId =
  | "new-threads"
  | "while-running"
  | "notifications"
  | "commits-and-merging"
  | "cleanup"
  | "automations"
  | "window"
  | "look"
  | "shortcuts"
  | "terminal"
  | "writing"
  | "diffs"
  | "browser"
  | "labs"
  | "agents"
  | "tools"
  | "local-models"
  | "machines"
  | "devices"
  | "task-sources"
  | "access"
  | "secrets";

export interface SettingsSectionDef {
  readonly id: SettingsSectionId;
  readonly title: string;
  readonly icon: LucideIcon;
  /** Whether a chosen project can change anything here; elsewhere only the machine is chosen. */
  readonly projectScoped?: boolean;
  /** The screen this section opens instead of a page of its tab. */
  readonly to?:
    | "/settings/machines"
    | "/settings/devices"
    | "/settings/task-sources"
    | "/settings/access"
    | "/settings/secrets";
}

/** A group of the section list. Its sections share a route, which shows one of them at a time. */
export interface SettingsTabDef {
  readonly value: SettingsTabId;
  readonly label: string;
  readonly to: "/settings/threads" | "/settings/app" | "/settings/connections";
  readonly sections: readonly SettingsSectionDef[];
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  {
    value: "threads",
    label: "Threads",
    to: "/settings/threads",
    sections: [
      { id: "new-threads", title: "New threads", icon: SquarePenIcon, projectScoped: true },
      { id: "while-running", title: "While running", icon: PlayIcon, projectScoped: true },
      { id: "notifications", title: "Notifications", icon: BellIcon },
      {
        id: "commits-and-merging",
        title: "Commits and merging",
        icon: GitCommitHorizontalIcon,
        projectScoped: true,
      },
      { id: "cleanup", title: "Cleanup", icon: BrushCleaningIcon, projectScoped: true },
      { id: "automations", title: "Automations", icon: WorkflowIcon, projectScoped: true },
    ],
  },
  {
    value: "app",
    label: "App",
    to: "/settings/app",
    sections: [
      { id: "window", title: "Window", icon: AppWindowIcon },
      { id: "look", title: "Look", icon: PaletteIcon },
      { id: "shortcuts", title: "Shortcuts", icon: KeyboardIcon },
      { id: "terminal", title: "Terminal", icon: SquareTerminalIcon },
      { id: "writing", title: "Writing", icon: PencilLineIcon },
      { id: "diffs", title: "Diffs", icon: GitCompareArrowsIcon },
      { id: "browser", title: "Browser", icon: GlobeIcon },
      { id: "labs", title: "Labs", icon: FlaskConicalIcon },
    ],
  },
  {
    value: "connections",
    label: "Connections",
    to: "/settings/connections",
    sections: [
      { id: "agents", title: "Agents", icon: BotIcon },
      { id: "tools", title: "Tools", icon: BlocksIcon },
      { id: "local-models", title: "Local models", icon: CpuIcon },
      { id: "machines", title: "Machines", icon: ServerIcon, to: "/settings/machines" },
      { id: "devices", title: "Devices", icon: TabletSmartphoneIcon, to: "/settings/devices" },
      {
        id: "task-sources",
        title: "Task sources",
        icon: ListChecksIcon,
        to: "/settings/task-sources",
      },
      { id: "access", title: "Access", icon: ShieldCheckIcon, to: "/settings/access" },
      { id: "secrets", title: "Secrets", icon: KeyRoundIcon, to: "/settings/secrets" },
    ],
  },
];

export const SETTINGS_SECTION_DOM_ID_PREFIX = "settings-section-";

/** The element a section renders, kept apart from the anchor ids its rows own. */
export function settingsSectionDomId(id: SettingsSectionId): string {
  return `${SETTINGS_SECTION_DOM_ID_PREFIX}${id}`;
}

export function findSettingsSection(id: SettingsSectionId) {
  for (const tab of SETTINGS_TABS) {
    const section = tab.sections.find((candidate) => candidate.id === id);
    if (section) return { tab, section };
  }
  return undefined;
}

export function isSettingsSectionId(value: unknown): value is SettingsSectionId {
  return SETTINGS_TABS.some((tab) => tab.sections.some((section) => section.id === value));
}

export interface InnerScreenDef {
  readonly tab: SettingsTabId;
  readonly section: SettingsSectionId;
  readonly title: string;
}

/** Every page with a route of its own, and the section it is listed or opened under. */
export const SETTINGS_INNER_SCREENS: Readonly<Record<string, InnerScreenDef>> = {
  "/settings/projects": { tab: "threads", section: "new-threads", title: "Project details" },
  "/settings/archived": { tab: "threads", section: "cleanup", title: "Archived threads" },
  "/settings/storage": { tab: "threads", section: "cleanup", title: "Storage" },
  "/settings/automations": { tab: "threads", section: "automations", title: "Automations" },
  "/settings/about": { tab: "app", section: "window", title: "About" },
  "/settings/diagnostics": { tab: "app", section: "window", title: "Diagnostics" },
  "/settings/open-source-licenses": {
    tab: "app",
    section: "window",
    title: "Open source licenses",
  },
  "/settings/appearance": { tab: "app", section: "look", title: "Look" },
  "/settings/theme": { tab: "app", section: "look", title: "Theme" },
  "/settings/keybindings": { tab: "app", section: "shortcuts", title: "Keybindings" },
  "/settings/snap-shot": { tab: "app", section: "shortcuts", title: "SnapShots" },
  "/settings/voice": { tab: "app", section: "writing", title: "Dictation" },
  "/settings/browser": { tab: "app", section: "browser", title: "Browser profiles" },
  "/settings/providers": { tab: "connections", section: "agents", title: "Agent" },
  "/settings/tools": { tab: "connections", section: "tools", title: "Tools" },
  "/settings/source-control": { tab: "connections", section: "tools", title: "Source control" },
  "/settings/inference": { tab: "connections", section: "local-models", title: "Local models" },
  "/settings/machines": { tab: "connections", section: "machines", title: "Machines" },
  "/settings/devices": { tab: "connections", section: "devices", title: "Devices" },
  "/settings/task-sources": { tab: "connections", section: "task-sources", title: "Task sources" },
  "/settings/access": { tab: "connections", section: "access", title: "Access" },
  "/settings/secrets": { tab: "connections", section: "secrets", title: "Secrets" },
};

const TRAILING_SLASHES = /\/+$/;

export function normalizeSettingsPathname(pathname: string): string {
  return pathname.replace(TRAILING_SLASHES, "") || "/";
}
