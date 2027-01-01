import { isDesktopHost } from "~/env";
import { isMacPlatform, isWindowsPlatform, normalizeSearchText } from "~/lib/utils";
import { STATIC_KEYBINDING_COMMANDS, type KeybindingCommand } from "@houston-app/contracts";
import type { EnvironmentId } from "@houston-app/contracts";
import type { EnvironmentConnectionPhase } from "@houston-app/client-runtime/connection";
import {
  sourceControlClients,
  type SourceControlDefinition,
} from "@houston-app/client-runtime/source-control-clients";
import { DEFAULT_KEYBINDINGS } from "@houston-app/shared/keybindings";
import * as Schema from "effect/Schema";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { commandLabel } from "./KeybindingsSettings.logic";
import type { ResolvedSettingsScope } from "./settingsScope";
import {
  findSettingsSection,
  isSettingsSectionId,
  SETTINGS_SECTION_DOM_ID_PREFIX,
  type SettingsSectionId,
} from "./shell/sections";

export type SettingsPath =
  | "/settings/app"
  | "/settings/theme"
  | "/settings/machines"
  | "/settings/storage"
  | "/settings/projects"
  | "/settings/diagnostics"
  | "/settings/voice"
  | "/settings/appearance"
  | "/settings/keybindings"
  | "/settings/snap-shot"
  | "/settings/providers"
  | "/settings/tools"
  | "/settings/inference"
  | "/settings/threads"
  | "/settings/browser"
  | "/settings/devices"
  | "/settings/automations"
  | "/settings/source-control"
  | "/settings/connections"
  | "/settings/task-sources"
  | "/settings/access"
  | "/settings/secrets"
  | "/settings/about"
  | "/settings/archived";

export type SettingsSearchScope =
  | "environment"
  | "environment-defaults"
  | "project-defaults"
  | "project"
  | "checkout"
  | "connections";

export interface SettingsSearchItem {
  readonly id: string;
  readonly title: string;
  readonly to: SettingsPath | "/usage";
  /** The tab section the row belongs to; settings outside Settings have none. */
  readonly section?: SettingsSectionId;
  readonly targetId?: string;
  /** The command a keybinding row sets, for the shortcut its palette row shows. */
  readonly keybindingCommand?: KeybindingCommand;
  readonly searchTerms?: ReadonlyArray<string>;
  /** A name the row had before; it ranks like the title. */
  readonly formerTitle?: string;
  readonly scope?: SettingsSearchScope;
  readonly desktopOnly?: boolean;
  /** Needs a desktop host new enough to open the custom frontend picker. */
  readonly customFrontendOnly?: boolean;
  readonly macOnly?: boolean;
  readonly windowsOnly?: boolean;
  readonly environmentOnly?: boolean;
  readonly providerSettingsOnly?: boolean;
  readonly macProviderSettingsOnly?: boolean;
  readonly localBackendManagementOnly?: boolean;
  readonly localEnvironmentOnly?: boolean;
  readonly wslAvailableOnly?: boolean;
  readonly peerLinksOnly?: boolean;
  readonly secondary?: boolean;
  readonly requiresThreadAutoSettlement?: boolean;
}

export interface SettingsSearchAvailability {
  readonly localEnvironmentDisabled?: boolean;
  readonly hasEnvironment: boolean;
  readonly hasProviderSettingsEnvironment: boolean;
  readonly hasMacProviderSettingsEnvironment: boolean;
  readonly canManageLocalBackend: boolean;
  readonly isWslSettingsRowVisible: boolean;
  readonly hasThreadAutoSettlement: boolean;
  readonly hasPeerLinkHost?: boolean;
}

export const SETTINGS_SECTION_LABELS: Readonly<Record<SettingsPath, string>> = {
  "/settings/threads": "Threads",
  "/settings/app": "App",
  "/settings/connections": "Connections",
  "/settings/diagnostics": "Diagnostics",
  "/settings/projects": "Project details",
  "/settings/voice": "Dictation",
  "/settings/appearance": "Look",
  "/settings/theme": "Theme",
  "/settings/keybindings": "Keybindings",
  "/settings/snap-shot": "SnapShots",
  "/settings/providers": "Agents",
  "/settings/tools": "Tools",
  "/settings/inference": "Local models",
  "/settings/browser": "Browser profiles",
  "/settings/devices": "Devices",
  "/settings/automations": "Automations",
  "/settings/source-control": "Source control",
  "/settings/storage": "Storage",
  "/settings/machines": "Machines",
  "/settings/task-sources": "Task sources",
  "/settings/access": "Access",
  "/settings/secrets": "Secrets",
  "/settings/about": "About",
  "/settings/archived": "Archived threads",
};

/** Where a result lives, as "Tab, Section". */
export function settingsSearchItemLocation(
  item: SettingsSearchItem,
  translate: (source: string) => string = (source) => source,
): string {
  const found = item.section === undefined ? undefined : findSettingsSection(item.section);
  return found
    ? `${translate(found.tab.label)}, ${translate(found.section.title)}`
    : translate("Usage");
}

export function keybindingSearchAnchorId<Command extends KeybindingCommand>(command: Command) {
  return `keybinding-${command}` as const;
}

const KEYBINDING_SEARCH_ITEMS = STATIC_KEYBINDING_COMMANDS.toSorted((left, right) =>
  commandLabel(left).localeCompare(commandLabel(right)),
).map((command) => {
  const defaultKeys = DEFAULT_KEYBINDINGS.filter((binding) => binding.command === command).map(
    (binding) => binding.key,
  );
  return {
    id: keybindingSearchAnchorId(command),
    title: commandLabel(command),
    to: "/settings/keybindings" as const,
    section: "shortcuts" as const,
    keybindingCommand: command,
    searchTerms: [command, ...defaultKeys],
    secondary: true,
    ...(defaultKeys.length === 0 ? { targetId: "keybindings" } : {}),
  };
});

export function sourceControlHostSettingsSearchId(kind: string) {
  return `source-control-host-${kind}` as const;
}

/** Each host's own settings: its accounts and token, or the fields of its settings form. */
export function sourceControlHostSearchItems(
  definitions: ReadonlyArray<SourceControlDefinition>,
): ReadonlyArray<
  SettingsSearchItem & { readonly id: ReturnType<typeof sourceControlHostSettingsSearchId> }
> {
  return definitions.flatMap((definition) => {
    if (!definition.settings) return [];
    const names = [definition.label, ...(definition.searchKeywords ?? [])].join(" ");
    const { credentials } = definition;
    return [
      {
        id: sourceControlHostSettingsSearchId(definition.kind),
        title: credentials
          ? `${definition.label} accounts and token`
          : `${definition.label} credentials`,
        to: "/settings/source-control" as const,
        section: "tools" as const,
        searchTerms: [
          credentials
            ? `${names} ${credentials.cliName} account login user host switch multiple accounts disable sign in token personal access token pat api key credential`
            : `${names} ${Object.keys(definition.settings.fields).join(" ")} token credentials sign in`,
        ],
        environmentOnly: true,
        scope: "environment-defaults" as const,
      },
    ];
  });
}

/** For settings that apply to every host. */
const SOURCE_CONTROL_HOST_LABELS = sourceControlClients.definitions
  .map((definition) => definition.label)
  .join(" ");
const SOURCE_CONTROL_HOST_TERMS = sourceControlClients.definitions
  .flatMap((definition) => [definition.label, ...(definition.searchKeywords ?? [])])
  .join(" ");

export const SETTINGS_SEARCH_ITEMS = [
  {
    id: "mcp-servers",
    scope: "project-defaults",
    title: "MCP servers",
    to: "/settings/tools",
    section: "tools",
    searchTerms: [
      "model context protocol tools agent servers github linear sentry playwright postgres url command",
    ],
  },
  {
    id: "mcp-add-server",
    targetId: "mcp-add-server",
    title: "Add MCP server",
    to: "/settings/tools",
    section: "tools",
    scope: "project-defaults",
    searchTerms: ["paste config json toml url command headers secret copy to houston"],
  },
  {
    id: "skills",
    targetId: "skills",
    title: "Skills",
    to: "/settings/tools",
    section: "tools",
    scope: "project-defaults",
    searchTerms: ["skill switch disable hide filter agent"],
  },
  {
    id: "rules",
    targetId: "rules",
    title: "Rules",
    to: "/settings/tools",
    section: "tools",
    scope: "project-defaults",
    searchTerms: ["claude.md agents.md gemini.md cursor rules instruction files open"],
  },
  {
    id: "plugins",
    targetId: "plugins",
    title: "Plugins",
    to: "/settings/tools",
    section: "tools",
    scope: "project-defaults",
    searchTerms: ["plugin installed adds skills commands subagents"],
  },
  {
    id: "inference-servers",
    scope: "environment",
    title: "Inference servers",
    to: "/settings/inference",
    section: "local-models",
    searchTerms: [
      "local model models ollama lm studio llama.cpp vllm sglang openai compatible server gpu context window load",
    ],
  },
  {
    id: "inference-find-servers",
    targetId: "inference-servers",
    title: "Find servers",
    to: "/settings/inference",
    section: "local-models",
    scope: "environment",
    searchTerms: ["discover scan ports listening localhost network model server"],
  },
  {
    id: "inference-add-server",
    targetId: "inference-servers",
    title: "Add inference server",
    to: "/settings/inference",
    section: "local-models",
    scope: "environment",
    searchTerms: ["base url api key max concurrent requests register model server"],
  },
  {
    id: "storage-worktree-keep-when",
    scope: "project-defaults",
    targetId: "storage-worktrees",
    title: "Keep worktrees with",
    to: "/settings/threads",
    section: "cleanup",
    searchTerms: [
      "keep worktrees with local changes any local files uncommitted changes edited tracked files ignored env build output cleanup",
    ],
  },
  {
    id: "storage-delete-now",
    scope: "environment-defaults",
    title: "Delete now",
    to: "/settings/storage",
    section: "cleanup",
    searchTerms: ["storage cleanup run now results report removed kept failed"],
  },
  {
    id: "storage-worktrees",
    scope: "project-defaults",
    title: "Worktree cleanup",
    to: "/settings/threads",
    section: "cleanup",
    searchTerms: [
      "disk storage automatic delete deleted archived threads old inactive merged settled unchanged worktrees retention days project inherit off custom",
    ],
  },
  {
    id: "storage-worktrees-location",
    scope: "environment-defaults",
    title: "Worktree location",
    to: "/settings/threads",
    section: "new-threads",
    searchTerms: ["worktree location folder directory path drive external disk"],
  },
  {
    id: "storage-artifacts",
    scope: "environment-defaults",
    title: "Artifacts and logs",
    to: "/settings/storage",
    section: "cleanup",
    searchTerms: [
      "disk storage delete old browser artifacts screenshots captures rotated logs cleanup retention",
    ],
  },
  {
    id: "project-defaults",
    targetId: "settings-section-new-threads",
    title: "Project defaults and overrides",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: ["model workspace environments projects inheritance checkout"],
  },
  {
    id: "project-overview",
    scope: "project",
    title: "Project overview",
    to: "/settings/projects",
    section: "new-threads",
    searchTerms: ["name checkout remove delete"],
  },
  {
    id: "default-model",
    title: "Model",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: ["default model new thread project provider reasoning effort"],
  },
  {
    id: "fallback-model",
    title: "If the model cannot run",
    to: "/settings/threads",
    section: "new-threads",
    scope: "environment-defaults",
    formerTitle: "Fallback model",
    searchTerms: ["fallback agent provider out of usage new threads"],
    environmentOnly: true,
  },
  {
    id: "default-permissions",
    title: "Access",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: [
      "permissions new thread default runtime mode supervised approvals auto accept edits full access",
    ],
  },
  {
    id: "color-scheme",
    title: "Color scheme",
    to: "/settings/app",
    section: "look",
    searchTerms: ["appearance light dark system mode"],
  },
  {
    id: "theme",
    title: "Theme",
    to: "/settings/app",
    section: "look",
    searchTerms: ["themes appearance colors palette custom import"],
  },
  {
    // Prefixed because the slider control already owns the `appearance-contrast` id.
    id: "setting-appearance-contrast",
    title: "Contrast",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["colors borders interface"],
  },
  {
    // Prefixed because the slider control already owns the `glass-opacity` id.
    id: "setting-glass-opacity",
    title: "Glass opacity",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["transparent transparency solid translucent banners alerts composer"],
  },
  {
    id: "diff-color-scheme",
    title: "Diff colors",
    to: "/settings/app",
    section: "diffs",
    searchTerms: ["red green blue orange additions deletions changes counts palette colorblind"],
  },
  {
    id: "chat-width",
    title: "Chat width",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["wide full width column layout messages composer monitor"],
  },
  {
    id: "thread-details-items",
    title: "Thread details",
    to: "/settings/appearance",
    section: "look",
    searchTerms: [
      "customize show hide panel card environment editor scripts branch pull request git changes servers automations lineage usage limits 5 hour weekly quota tokens context window",
    ],
  },
  {
    id: "sidebar-row-layout",
    title: "Thread rows",
    to: "/settings/appearance",
    section: "look",
    searchTerms: [
      "sidebar thread rows",
      "customize sidebar thread card row layout title project branch worktree tags terminals subagents pull request issues provider environment machine time status spacer line height drag hide",
    ],
  },
  {
    id: "effort-display",
    title: "Effort display",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["reasoning effort thinking bars graph word label level composer"],
  },
  {
    id: "math-rendering",
    title: "Render math",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["latex tex katex equations formulas markdown"],
  },
  {
    id: "web-media",
    title: "Load web images and media automatically",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["privacy remote external video audio pictures markdown click tracking"],
  },
  {
    id: "website-icons",
    title: "Website icons",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["favicon google links tabs tool connector logo privacy"],
  },
  {
    id: "animations",
    title: "Animations",
    to: "/settings/app",
    section: "look",
    searchTerms: ["motion reduce transitions menus dialogs panels"],
  },
  {
    id: "custom-frontend",
    title: "Custom frontend",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["fork vite dev server build folder hot reload interface ui bundled"],
    desktopOnly: true,
    customFrontendOnly: true,
  },
  {
    id: "environment-identification",
    title: "Environment identification",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["dev nightly channel pill label hide none"],
  },
  {
    id: "privacy-mode",
    title: "Privacy mode",
    to: "/settings/app",
    section: "window",
    searchTerms: ["mask hide redact screen recording streaming demo path email token account"],
  },
  {
    id: "interface-font",
    title: "Interface font",
    to: "/settings/app",
    section: "look",
    searchTerms: ["typography family size system sans"],
  },
  {
    id: "prompt-font",
    title: "Prompt font",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["typography family size composer input"],
  },
  {
    id: "code-font",
    title: "Code font",
    to: "/settings/app",
    section: "look",
    searchTerms: ["typography family size monospace code blocks diffs file previews"],
  },
  {
    id: "terminal-font",
    title: "Terminal font",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["typography family size monospace output"],
  },
  {
    id: "separate-fonts",
    title: "Separate fonts",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["typography advanced prompt code terminal font family size individually"],
  },
  {
    id: "font-smoothing",
    title: "Font smoothing",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["typography text grayscale anti aliasing macos thin"],
    macOnly: true,
  },
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["long lines code blocks diffs file previews"],
  },
  {
    id: "composer-context",
    title: "Composer context",
    to: "/settings/appearance",
    section: "look",
  },
  {
    id: "project-grouping",
    title: "Project grouping",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["combine matching repositories environments sidebar"],
  },
  {
    id: "project-order",
    title: "Project order",
    to: "/settings/appearance",
    section: "look",
    searchTerms: ["sort projects sidebar manual created recent"],
  },
  {
    id: "snooze-options",
    title: "Hold options",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["hold presets times later tonight tomorrow next week remind"],
    environmentOnly: true,
    scope: "environment-defaults",
  },
  {
    id: "snooze-limited-threads",
    title: "At a usage limit",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["hold until limits reset usage quota rate wake recover continue"],
  },
  {
    id: "hold-unlimited-threads",
    title: "Also hold threads that have not hit the limit",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["usage quota rate limit account provider window subagent delegate"],
  },
  {
    id: "hold-new-subagents-under-load",
    title: "New sub-agents under load",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: [
      "hold new sub-agents under load memory pressure concurrent runs ceiling subagent delegate queue wait",
    ],
  },
  {
    id: "release-idle-agent-sessions",
    title: "Free an idle agent's memory after",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: [
      "release idle agent sessions after idle timeout memory free release session resume provider process agent minutes",
    ],
  },
  {
    id: "agent-memory-limit",
    title: "Agent memory limit",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["memory limit oom kill ceiling swap cgroup scope agent runaway"],
  },
  {
    id: "agent-memory-pressure-stop",
    title: "Stop agents under memory pressure",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["memory pressure psi stop kill swap thrash scope agent"],
  },
  {
    id: "auto-resume-limited-threads",
    targetId: "snooze-limited-threads",
    title: "Resume after usage limits",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["usage quota rate limit reset recover continue"],
  },
  {
    id: "hold-agent-messages-after-stop",
    title: "Hold agent messages after Stop",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["stop resume automatic agent message scheduled task merge queue"],
  },
  {
    id: "linked-environments-beta",
    title: "Linked environments",
    to: "/settings/app",
    section: "labs",
    scope: "environment",
    searchTerms: ["beta link another machine vps peer agents work there delegate"],
  },
  {
    id: "prompt-suggestions-beta",
    title: "Suggest next prompt",
    to: "/settings/app",
    section: "labs",
    scope: "environment",
    searchTerms: ["beta tab autocomplete predict next message claude codex ghost text"],
  },
  {
    id: "simlock-hosts",
    title: "Simlock device hosts (alpha)",
    to: "/settings/app",
    section: "labs",
    scope: "environment",
    searchTerms: ["beta alpha simlock callstack simulator emulator ios android pool lease gateway"],
  },
  {
    id: "auto-settle-inactive-threads",
    title: "Close inactive threads after",
    to: "/settings/threads",
    section: "cleanup",
    searchTerms: [
      "auto-close inactive threads auto-settle sidebar inactivity days no activity automatically",
    ],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "compact-idle-threads",
    title: "Compact idle threads",
    to: "/settings/threads",
    section: "while-running",
    scope: "environment-defaults",
    searchTerms: ["claude context compaction idle cache tokens usage summary resume"],
  },
  {
    id: "auto-settle-merged-threads",
    title: "When the pull request merges",
    to: "/settings/threads",
    section: "cleanup",
    searchTerms: [
      "auto-close merged threads auto-settle pull request merge closed automatically sidebar",
    ],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "keep-threads-with-pull-requests",
    title: "Inactive threads with a pull request",
    to: "/settings/threads",
    section: "cleanup",
    targetId: "auto-settle-inactive-threads",
    searchTerms: [
      "keep threads with a pr pull request inactivity auto-settle auto-close merge close sidebar",
    ],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "days-before-auto-settle",
    title: "Days of inactivity before auto-close",
    to: "/settings/threads",
    section: "cleanup",
    targetId: "auto-settle-inactive-threads",
    searchTerms: ["auto-settle thread timeout activity sidebar"],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "thread-notifications",
    title: "Finished or failed",
    to: "/settings/threads",
    section: "notifications",
    searchTerms: [
      "thread notifications notification sound alert completion input approval desktop",
    ],
  },
  {
    id: "in-app-notifications",
    title: "While Houston has focus",
    to: "/settings/threads",
    section: "notifications",
    searchTerms: [
      "in-app notifications notification toast popup completion input approval failure",
    ],
  },
  {
    id: "waiting-notifications",
    title: "Question or approval",
    to: "/settings/threads",
    section: "notifications",
    searchTerms: [
      "notify me when a thread waits for me waiting question approval blocked reminder system notice 30 minutes",
    ],
  },
  {
    id: "language",
    title: "Language",
    to: "/settings/app",
    section: "window",
    searchTerms: ["locale translation english português portuguese brasil brazilian idioma"],
  },
  {
    id: "time-format",
    title: "Time format",
    to: "/settings/app",
    section: "window",
    searchTerms: ["timestamp clock locale system browser os 12 hour 24 hour"],
  },
  {
    id: "terminal-shell",
    title: "Shell",
    to: "/settings/app",
    section: "terminal",
    searchTerms: ["terminal interactive shell bash zsh fish powershell cmd git bash path"],
  },
  {
    id: "response-streaming",
    title: "Response streaming",
    to: "/settings/threads",
    section: "while-running",
    scope: "project-defaults",
    searchTerms: ["output token paragraph buffered wait turn legacy"],
  },
  {
    id: "hide-whitespace-changes",
    title: "Hide whitespace changes",
    to: "/settings/app",
    section: "diffs",
    searchTerms: ["diff ignore spaces edits default"],
  },
  {
    id: "default-diff-file-state",
    title: "Default diff file state",
    to: "/settings/app",
    section: "diffs",
    searchTerms: ["collapsed expanded collapse expand files changes tab"],
  },
  {
    id: "diff-layout",
    title: "Diff layout",
    to: "/settings/app",
    section: "diffs",
    searchTerms: ["stacked split side by side unified inline view"],
  },
  {
    id: "proactive-panels",
    title: "Open pull requests and changes panels proactively",
    to: "/settings/app",
    section: "diffs",
    searchTerms: ["proactive automatically open diff pull request pr right panel agent completion"],
  },
  {
    id: "skills-in-slash-menu",
    title: "Show skills in slash menu",
    to: "/settings/app",
    section: "writing",
    searchTerms: ["command menu dollar $ slash /"],
  },
  {
    id: "composer-rich-text",
    title: "Format text as you type",
    to: "/settings/app",
    section: "writing",
    searchTerms: [
      "rich text composer",
      "composer rich text tiptap bold italic markdown styled wysiwyg",
    ],
  },
  {
    id: "comment-button-selection",
    title: "Comment button on selection",
    to: "/settings/app",
    section: "writing",
    searchTerms: ["selection comment cite citation quote floating button text"],
  },
  {
    id: "send-shortcut",
    title: "Send with",
    to: "/settings/app",
    section: "writing",
    searchTerms: ["send shortcut", "enter return command ctrl multiline prompt new line composer"],
  },
  {
    id: "follow-up-behavior",
    title: "Messages sent mid-turn",
    to: "/settings/threads",
    section: "while-running",
    searchTerms: ["follow-up behavior queue steer running turn send default behavior composer"],
  },
  {
    id: "provider-update-checks",
    title: "Provider update checks",
    to: "/settings/connections",
    section: "agents",
    searchTerms: [
      "installed cli versions newer available codex claude cursor grok fx kiro opencode",
    ],
    scope: "environment-defaults",
  },
  {
    id: "provider-auto-update",
    title: "Update provider CLIs automatically",
    to: "/settings/connections",
    section: "agents",
    searchTerms: ["auto update upgrade install newer versions codex claude cursor grok opencode"],
    scope: "environment-defaults",
  },
  {
    id: "continue-threads-after-server-update",
    title: "Continue threads after restarts",
    to: "/settings/threads",
    section: "while-running",
    scope: "project-defaults",
    searchTerms: [
      "resume running active interrupted work restart reboot machine crash desktop update automatically",
    ],
  },
  {
    id: "keep-awake-while-agents-work",
    title: "Computer while agents work",
    to: "/settings/threads",
    section: "while-running",
    scope: "environment-defaults",
    searchTerms: [
      "keep awake while agents work sleep prevent stay awake power laptop lid inhibit suspend idle",
    ],
  },
  {
    id: "background-activity",
    title: "Background activity",
    to: "/settings/threads",
    section: "while-running",
    scope: "environment-defaults",
    searchTerms: [
      "balanced performance battery saver advanced git fetch provider health refresh host power monitor idle policy",
    ],
  },
  {
    id: "new-threads",
    title: "Work in",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: ["new threads default workspace mode draft local worktree"],
  },
  {
    id: "worktree-submodules",
    scope: "project-defaults",
    title: "Submodules",
    to: "/settings/threads",
    section: "new-threads",
    searchTerms: ["git submodule init recursive top-level none worktree houston.json"],
  },
  {
    id: "start-from-origin",
    scope: "project-defaults",
    title: "Start worktrees from",
    to: "/settings/threads",
    section: "new-threads",
    searchTerms: [
      "start from remote new worktrees start remote origin latest fetched branch local",
    ],
  },
  {
    id: "add-project-starts-in",
    title: "Add project base directory",
    to: "/settings/threads",
    section: "new-threads",
    scope: "environment-defaults",
    searchTerms: ["add project base directory folder browser path home"],
  },
  {
    id: "host-folder-clone-layout",
    title: "Clone into host folders",
    to: "/settings/threads",
    section: "new-threads",
    scope: "environment-defaults",
    searchTerms: ["clone destination host owner repository root layout"],
  },
  {
    id: "unpin-confirmation",
    title: "Unpin confirmation",
    to: "/settings/app",
    section: "window",
    searchTerms: ["ask before thread pinned section"],
  },
  {
    id: "archive-confirmation",
    title: "Archive confirmation",
    to: "/settings/app",
    section: "window",
    searchTerms: ["ask before thread second click inline action"],
  },
  {
    id: "delete-confirmation",
    title: "Delete confirmation",
    to: "/settings/app",
    section: "window",
    searchTerms: ["ask before thread chat history"],
  },
  {
    id: "quit-shortcut",
    title: "Quit shortcut",
    to: "/settings/app",
    section: "window",
    searchTerms: ["quit ctrl q hold press twice direct confirmation"],
    desktopOnly: true,
  },
  {
    id: "keep-in-tray",
    title: "Closing the window",
    to: "/settings/app",
    section: "window",
    searchTerms: ["keep in tray close window hide tray background agents keep running"],
    desktopOnly: true,
  },
  {
    id: "text-generation-model",
    title: "Text generation model",
    to: "/settings/threads",
    section: "commits-and-merging",
    scope: "project-defaults",
    searchTerms: ["generated thread titles source control content default provider"],
  },
  {
    id: "text-generation-fallback",
    title: "Text generation fallback",
    to: "/settings/threads",
    section: "commits-and-merging",
    scope: "environment",
    searchTerms: ["local models only cloud privacy background writing titles commit messages"],
  },
  {
    id: "thread-title-instructions",
    title: "Thread title instructions",
    to: "/settings/threads",
    section: "commits-and-merging",
    scope: "project-defaults",
    searchTerms: ["generated thread titles prompt custom style naming rename regenerate"],
  },
  {
    id: "voice-transcription-destination",
    title: "Transcribe with",
    to: "/settings/voice",
    section: "writing",
    searchTerms: [
      "send microphone audio speech voice dictation stt transcription environment machine consent privacy cloud OpenAI Grok xAI OpenRouter API key",
    ],
  },
  {
    id: "voice-microphone",
    title: "Microphone",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["mic input audio device"],
  },
  {
    id: "microphone-test",
    title: "Test microphone",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["test mic audio playback loopback record input level"],
  },
  {
    id: "dictation-shortcut-mode",
    title: "Dictation shortcut",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["speech voice keyboard hotkey hold toggle auto"],
  },
  {
    id: "speech-language",
    title: "Transcription language",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["speech voice translate english auto detect"],
  },
  {
    id: "speech-models",
    title: "Transcription models",
    to: "/settings/voice",
    section: "writing",
    searchTerms: [
      "speech voice stt download whisper parakeet canary accuracy speed benchmark languages",
    ],
  },
  {
    id: "transcription-test",
    title: "Test model",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["test voice speech model transcription recognition"],
  },
  {
    id: "speech-silence-filtering",
    title: "Silence filtering",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["voice speech vad silero pauses noise"],
  },
  {
    id: "remove-filler-words",
    title: "Remove filler words",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["voice speech transcription hesitation um uh cleanup"],
  },
  {
    id: "speech-dictionary",
    title: "Dictionary",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["speech voice transcription vocabulary names glossary alias"],
  },
  {
    id: "speech-project-dictionary",
    title: "Project dictionary",
    to: "/settings/voice",
    section: "writing",
    scope: "project-defaults",
    searchTerms: [
      "speech voice transcription vocabulary shared dictionary team environment glossary",
    ],
  },
  {
    id: "speech-post-processing",
    title: "Clean up transcripts with a provider",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["speech transcription polish clean provider prompt post-processing"],
  },
  {
    id: "speech-post-processing-model",
    title: "Cleanup model",
    to: "/settings/voice",
    section: "writing",
    scope: "environment",
    searchTerms: ["speech voice transcript cleanup provider model post-processing"],
  },
  {
    id: "speech-correction-word",
    title: "Correction cue",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["speech voice cleanup sorry scratch that fix mistake"],
  },
  {
    id: "speech-hardware",
    title: "Transcription hardware and model unloading",
    to: "/settings/voice",
    section: "writing",
    searchTerms: ["speech voice stt advanced gpu cpu acceleration memory unload idle"],
  },
  {
    id: "app-version",
    title: "Version",
    to: "/settings/about",
    section: "window",
    searchTerms: ["about check for updates download install upgrade release"],
  },
  {
    id: "telemetry-export",
    scope: "environment",
    title: "OpenTelemetry export",
    to: "/settings/diagnostics",
    section: "window",
    targetId: "telemetry-export",
    searchTerms: ["OTel OTLP telemetry export endpoints logs traces metrics Grafana"],
  },
  {
    id: "diagnostics",
    title: "Diagnostics",
    to: "/settings/app",
    section: "window",
    searchTerms: ["logs traces processes resource history failures spans cpu memory"],
  },
  {
    id: "open-source-licenses",
    title: "Open source licenses",
    to: "/settings/about",
    section: "window",
  },
  {
    id: "plan-mode",
    title: "Plan mode",
    to: "/settings/app",
    section: "labs",
    searchTerms: ["build plan composer"],
  },
  {
    id: "context-window-indicator",
    title: "Context window indicator",
    to: "/settings/app",
    section: "labs",
    searchTerms: ["composer meter usage tokens circle"],
  },
  {
    id: "tool-call-visibility",
    title: "Tool calls in chat",
    to: "/settings/app",
    section: "labs",
    searchTerms: [
      "beta hide tool calls commands edits searches work log activity quiet chat zen final answers only",
    ],
  },
  {
    id: "keybindings",
    title: "Keybindings",
    to: "/settings/keybindings",
    section: "shortcuts",
    searchTerms: ["keyboard shortcuts hotkeys commands bindings json"],
  },
  ...KEYBINDING_SEARCH_ITEMS,
  {
    id: "quick-composer-shortcut",
    title: "Quick composer shortcut",
    searchTerms: ["global shortcut new thread composer keyboard"],
    to: "/settings/app",
    section: "shortcuts",
    targetId: "quick-composer",
    desktopOnly: true,
  },
  {
    id: "snap-shot-enabled",
    title: "SnapShots",
    searchTerms: ["window capture screenshot"],
    to: "/settings/snap-shot",
    section: "shortcuts",
  },
  {
    id: "snap-shot-accessibility",
    title: "Include app text",
    to: "/settings/snap-shot",
    section: "shortcuts",
    targetId: "snap-shot-enabled",
    searchTerms: [
      "capture accessibility data text UI structure elements privacy omit agent context",
    ],
  },
  {
    id: "snap-shot-shortcut",
    title: "Capture shortcut",
    to: "/settings/snap-shot",
    section: "shortcuts",
    targetId: "snap-shot-enabled",
  },
  {
    id: "snap-shot-sound",
    title: "Capture sound",
    to: "/settings/snap-shot",
    section: "shortcuts",
    targetId: "snap-shot-enabled",
    searchTerms: ["audio style off whoosh click"],
  },
  {
    id: "snap-shot-flash",
    title: "Capture flash",
    to: "/settings/snap-shot",
    section: "shortcuts",
    targetId: "snap-shot-enabled",
  },
  {
    id: "snap-shot-animations",
    title: "Capture animations",
    to: "/settings/snap-shot",
    section: "shortcuts",
    targetId: "snap-shot-enabled",
  },
  {
    id: "providers",
    // The page is already titled Providers, so its first section names what the rows are.
    title: "Connected agents",
    to: "/settings/connections",
    section: "agents",
    searchTerms: [
      "providers agents cli local models self-hosted ollama lm studio llama.cpp vllm sglang codex claude cursor grok fx kiro opencode antigravity google sign in sign out install subscription instances authentication api key models configuration binary path config directory codex_home shadow home endpoint arguments environment variables display name accent color custom favorite hidden auto compact native sessions import resume",
    ],
  },
  {
    id: "usage",
    title: "Usage",
    to: "/usage",
    searchTerms: [
      "usage tokens cost spend limits stats analytics period metric day week month sessions models api price",
    ],
  },
  {
    id: "usage-history-retention",
    title: "Usage history retention",
    to: "/usage",
    targetId: "usage-history-retention",
    searchTerms: ["usage history retention days purge delete older records year keep all"],
  },
  {
    id: "usage-providers",
    title: "Usage providers",
    to: "/settings/connections",
    section: "agents",
    searchTerms: [
      "usage sources CLIProxyAPI CLI proxy hub quota subscription limits management key add remove",
    ],
    providerSettingsOnly: true,
  },
  {
    id: "cursor-keychain-usage",
    title: "Cursor account usage",
    to: "/settings/connections",
    section: "agents",
    searchTerms: ["cursor macOS keychain usage tokens cost limits permission"],
    providerSettingsOnly: true,
    macProviderSettingsOnly: true,
  },
  {
    id: "provider-health-check-interval",
    title: "Health check interval",
    to: "/settings/connections",
    section: "agents",
    searchTerms: ["refresh availability versions auth state models background probes seconds off"],
    providerSettingsOnly: true,
  },
  {
    id: "agent-browser-access",
    title: "Agent tools",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: [
      "agent browser access allow disable enable open drive preview sessions project override",
    ],
  },
  {
    id: "device-sources",
    title: "Device sources",
    to: "/settings/devices",
    section: "devices",
    searchTerms: [
      "device hosts ssh remote mac mini identity key connection eas expo cloud simlock pool gateway local simulators xcode android studio avd",
    ],
  },
  {
    id: "agent-device-access",
    targetId: "agent-browser-access",
    title: "Agents can use devices",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: ["allow simulator emulator ios android drive tools sessions"],
  },
  {
    id: "device-hub",
    targetId: "devices",
    title: "Use devices",
    to: "/settings/devices",
    section: "devices",
    searchTerms: ["device hub simulator emulator ios android install start version"],
  },
  {
    id: "browser-profiles",
    targetId: "browser",
    title: "Browser profiles",
    to: "/settings/browser",
    section: "browser",
  },
  {
    id: "browser-default-profile",
    title: "Default browser profile",
    to: "/settings/app",
    section: "browser",
  },
  {
    id: "browser-default-viewport",
    title: "Default browser viewport",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["preview size width height device desktop mobile rotate"],
  },
  {
    id: "browser-default-zoom",
    title: "Default browser zoom",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["preview page scale tabs percent"],
  },
  {
    id: "browser-default-appearance",
    title: "Default browser appearance",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["preview color scheme light dark system os"],
  },
  {
    id: "browser-recording-frame-rate",
    title: "Browser recording frame rate",
    to: "/settings/app",
    section: "browser",
  },
  {
    id: "browser-recording-key-presses",
    title: "Show key presses in recordings",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["browser preview keyboard shortcuts keystrokes overlay capture"],
  },
  {
    id: "browser-recording-mouse-presses",
    title: "Show mouse presses in recordings",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["browser preview clicks buttons drag overlay capture"],
  },
  {
    id: "browser-link-target",
    title: "Open links in",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["links default browser in-app browser external open"],
  },
  {
    id: "browser-search-engine",
    title: "Search engine",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["address bar duckduckgo google bing brave kagi ecosia custom url"],
  },
  {
    id: "pull-request-links-open-in-app",
    title: "Open pull requests in Houston",
    to: "/settings/app",
    section: "diffs",
    searchTerms: [
      `pr commit links ${SOURCE_CONTROL_HOST_LABELS} browser external click default pull request view panel`,
    ],
  },
  {
    id: "browser-auto-show-floating-preview",
    title: "Auto-show floating preview",
    to: "/settings/app",
    section: "browser",
    searchTerms: ["agent opens browser device simulator pop into view hide"],
  },
  {
    id: "automatic-pull",
    title: "Automatically pull",
    to: "/settings/threads",
    section: "new-threads",
    scope: "project-defaults",
    searchTerms: ["auto pull default branch current checkout fast forward upstream"],
  },
  {
    id: "remove-agent-credits-on-merge",
    title: "Agent credits in commits",
    to: "/settings/threads",
    section: "commits-and-merging",
    scope: "project-defaults",
    searchTerms: [
      "remove agent credits when merging pull request github squash co-authored-by attribution claude codex generated",
    ],
  },
  {
    id: "pull-request-merge-method",
    title: "Merge method",
    to: "/settings/threads",
    section: "commits-and-merging",
    scope: "project-defaults",
    searchTerms: ["default merge method pull request merge squash rebase last selected"],
  },
  {
    id: "issue-trackers",
    scope: "environment-defaults",
    title: "Issue trackers",
    to: "/settings/source-control",
    section: "tools",
    searchTerms: ["linear issues tracker team api key connect bind project"],
  },
  {
    id: "source-control",
    scope: "environment-defaults",
    title: "Source control",
    to: "/settings/source-control",
    section: "tools",
    searchTerms: [
      `version control git ${SOURCE_CONTROL_HOST_TERMS} hosting integrations credentials scan server environment`,
    ],
  },
  {
    id: "git-fetch-interval",
    title: "Git fetch interval",
    to: "/settings/threads",
    section: "commits-and-merging",
    searchTerms: [
      "automatic remote branch refresh background credentials security keys seconds off",
    ],
    environmentOnly: true,
    scope: "environment-defaults",
  },
  {
    id: "worktree-branch-naming",
    scope: "project-defaults",
    title: "Worktree branch naming",
    to: "/settings/threads",
    section: "new-threads",
    searchTerms: ["static semantic prefix custom prompt instructions feat fix refactor chore"],
    environmentOnly: true,
  },
  ...sourceControlHostSearchItems(sourceControlClients.definitions),
  {
    id: "source-control-writing-style",
    scope: "project-defaults",
    title: "Commit message style",
    to: "/settings/threads",
    section: "commits-and-merging",
    searchTerms: [
      "source control writing style repository conventions conventional commits custom instructions change descriptions request titles",
    ],
    environmentOnly: true,
  },
  {
    id: "follow-change-request-templates",
    scope: "project-defaults",
    title: "Follow change request templates",
    to: "/settings/threads",
    section: "commits-and-merging",
    searchTerms: ["repository pr pull request description structure"],
    environmentOnly: true,
  },
  {
    id: "source-control-writer-model",
    title: "Commit messages written by",
    to: "/settings/threads",
    section: "commits-and-merging",
    searchTerms: [
      "source control writer model override generated commit change request pr titles descriptions branch bookmark",
    ],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "review-guides",
    scope: "environment-defaults",
    title: "Review guides (beta)",
    to: "/settings/threads",
    section: "commits-and-merging",
    searchTerms: ["pull request pr guided review guide tour beta experimental"],
    environmentOnly: true,
  },
  {
    id: "review-guide-model",
    title: "Review guide model",
    to: "/settings/threads",
    section: "commits-and-merging",
    // Hidden until review guides are on, so a search lands on the switch that shows it.
    targetId: "review-guides",
    searchTerms: ["pull request pr guided review guide brief maintainer"],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "review-guide-instructions",
    title: "Review guide instructions",
    to: "/settings/threads",
    section: "commits-and-merging",
    targetId: "review-guides",
    searchTerms: ["pull request pr guided review guide preferences taste prompt custom"],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "project-actions",
    scope: "project",
    title: "Actions",
    to: "/settings/projects",
    section: "new-threads",
    searchTerms: ["commands scripts setup run dev server checkout worktree houston.json import"],
  },
  {
    id: "environment-icon",
    scope: "connections",
    title: "Environment icon",
    to: "/settings/access",
    section: "access",
    targetId: "connections-environment",
    searchTerms: ["machine glyph sidebar mac mini studio laptop desktop server cloud vm"],
  },
  {
    id: "network-access",
    scope: "connections",
    title: "Network access",
    to: "/settings/access",
    section: "access",
    targetId: "connections-environment",
    searchTerms: ["expose backend remote pairing sharing local machine interfaces host restart"],
    localBackendManagementOnly: true,
  },
  {
    id: "require-device-approval",
    scope: "connections",
    title: "Require approval for new devices",
    to: "/settings/access",
    section: "access",
    targetId: "authorized-clients",
    searchTerms: [
      "pending approve deny new device pair pairing link code wait authorized clients approval",
    ],
  },
  {
    id: "tailscale-https",
    scope: "connections",
    title: "Tailscale HTTPS",
    to: "/settings/access",
    section: "access",
    targetId: "connections-environment",
    searchTerms: ["serve magicdns endpoint remote secure network"],
    desktopOnly: true,
    localBackendManagementOnly: true,
  },
  {
    id: "wsl-backend",
    scope: "connections",
    title: "WSL backend",
    to: "/settings/access",
    section: "access",
    searchTerms: [
      "windows subsystem linux distro second server projects stop windows backend restart wsl only",
    ],
    desktopOnly: true,
    windowsOnly: true,
    localBackendManagementOnly: true,
    wslAvailableOnly: true,
  },
  {
    id: "connections-environment",
    scope: "connections",
    title: "This machine",
    to: "/settings/access",
    section: "access",
    searchTerms: [
      "connections server backend local remote access administrative permissions scope pairing links qr code authorized clients sessions revoke endpoint",
    ],
  },
  {
    id: "linked-environments",
    scope: "connections",
    peerLinksOnly: true,
    title: "Linked environments",
    to: "/settings/machines",
    section: "machines",
    targetId: "linked-environments",
    searchTerms: ["link peer another machine vps agents work there handoff pairing code"],
  },
  {
    id: "remote-environments",
    scope: "connections",
    title: "Environments",
    to: "/settings/machines",
    section: "machines",
    searchTerms: ["add pair backend host code ssh config agent tunnel saved"],
  },
  {
    id: "load-balancing",
    scope: "connections",
    title: "Load balancing",
    to: "/settings/machines",
    section: "machines",
    searchTerms: [
      "automatic machine environment resources cpu memory capacity preference weight shared projects",
    ],
  },
  {
    id: "pull-request-routing",
    scope: "connections",
    title: "Pull request sharing",
    to: "/settings/machines",
    section: "machines",
    searchTerms: [
      `pull request routing trusted environments shared credentials permissions read actions source control ${SOURCE_CONTROL_HOST_LABELS}`,
    ],
  },
  {
    id: "task-sources-slack",
    scope: "connections",
    title: "Slack intake",
    to: "/settings/task-sources",
    section: "task-sources",
    targetId: "task-sources-slack",
    searchTerms: [
      "slack app mention channel owner reaction request intake bot token app token socket mode",
    ],
  },
  {
    id: "secret-providers",
    title: "Secret providers",
    to: "/settings/secrets",
    section: "secrets",
    searchTerms: ["1password vault credentials api key"],
  },
  {
    id: "secret-providers-add",
    title: "Add secret provider",
    to: "/settings/secrets",
    section: "secrets",
    targetId: "secret-providers",
    searchTerms: ["new 1password vault op cli account"],
  },
  {
    id: "archive",
    scope: "project-defaults",
    title: "Archived threads",
    to: "/settings/archived",
    section: "cleanup",
    searchTerms: ["restore reopen deleted history projects"],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];

const SEARCH_ITEMS_BY_ID = new Map(SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item] as const));

const SETTINGS_CATEGORY_SCOPES: Readonly<
  Partial<Record<SettingsPath | "/usage", SettingsSearchScope>>
> = {
  "/settings/diagnostics": "environment",
  "/settings/projects": "project",
  "/settings/tools": "project-defaults",
  "/settings/inference": "environment",
  "/settings/source-control": "environment-defaults",
  "/settings/storage": "environment-defaults",
  "/settings/connections": "connections",
  "/settings/machines": "connections",
  "/settings/task-sources": "connections",
  "/settings/access": "connections",
  "/settings/archived": "project-defaults",
};

interface SettingsDestination {
  readonly to: SettingsPath | "/usage";
  readonly section?: SettingsSectionId;
}

// Where a removed path lands when its anchor names no row of its own.
const REMOVED_SETTINGS_PATHS: Readonly<Record<string, SettingsDestination>> = {
  "/settings/general": { to: "/settings/app", section: "window" },
  "/settings/chat": { to: "/settings/app", section: "writing" },
  "/settings/diffs": { to: "/settings/app", section: "diffs" },
  "/settings/worktrees": { to: "/settings/threads", section: "cleanup" },
  "/settings/labs": { to: "/settings/app", section: "labs" },
  "/settings/beta": { to: "/settings/app", section: "labs" },
  "/settings/maintenance": { to: "/settings/threads", section: "cleanup" },
  "/settings/integrations": { to: "/settings/app", section: "browser" },
  "/settings/scheduled-tasks": { to: "/settings/automations" },
  "/settings/workflows": { to: "/settings/automations" },
};
// Section anchors that are not search results themselves.
const SECTION_ANCHORS: Readonly<Record<string, SettingsDestination>> = {
  appearance: { to: "/settings/app", section: "look" },
  "appearance-interface": { to: "/settings/appearance" },
  "appearance-chat": { to: "/settings/appearance" },
  typography: { to: "/settings/appearance" },
  "authorized-clients": { to: "/settings/access" },
  "legacy-features": { to: "/settings/app", section: "labs" },
  "text-generation": { to: "/settings/threads", section: "commits-and-merging" },
  "stopped-threads": { to: "/settings/threads", section: "while-running" },
  load: { to: "/settings/threads", section: "while-running" },
  "usage-limits": { to: "/settings/threads", section: "while-running" },
  "auto-settle": { to: "/settings/threads", section: "cleanup" },
  "source-control-defaults": { to: "/settings/threads", section: "commits-and-merging" },
  "storage-cleanup": { to: "/settings/storage" },
  "browser-links": { to: "/settings/app", section: "browser" },
  "browser-agent-access": { to: "/settings/threads", section: "new-threads" },
  "browser-recordings": { to: "/settings/app", section: "browser" },
  "quick-composer": { to: "/settings/app", section: "shortcuts" },
  about: { to: "/settings/about" },
};

/**
 * Where an old settings link now lives, or null when it still opens its own page. The anchor wins:
 * it finds the page its row moved to.
 */
export function movedSettingsPath(pathname: string, hash: string): SettingsDestination | null {
  const items: readonly SettingsSearchItem[] = SETTINGS_SEARCH_ITEMS;
  const anchored = hash
    ? [
        ...items.filter((item) => item.id === hash),
        ...items.filter((item) => item.targetId === hash),
      ]
    : [];
  if (anchored.some((item) => item.to === pathname)) return null;
  const moved = anchored[0] ?? SECTION_ANCHORS[hash] ?? REMOVED_SETTINGS_PATHS[pathname];
  if (moved === undefined || moved.to === pathname) return null;
  return moved.section === undefined ? { to: moved.to } : { to: moved.to, section: moved.section };
}

/** The section of a tab's page that holds an anchor. */
export function settingsSectionForAnchor(
  pathname: string,
  hash: string,
): SettingsSectionId | undefined {
  if (hash.startsWith(SETTINGS_SECTION_DOM_ID_PREFIX)) {
    const id = hash.slice(SETTINGS_SECTION_DOM_ID_PREFIX.length);
    return isSettingsSectionId(id) ? id : undefined;
  }
  const items = (SETTINGS_SEARCH_ITEMS as readonly SettingsSearchItem[]).filter(
    (item) => item.to === pathname,
  );
  const item =
    items.find((candidate) => candidate.id === hash) ??
    items.find((candidate) => candidate.targetId === hash);
  return item?.section ?? SECTION_ANCHORS[hash]?.section;
}

export function getSettingsSearchTargetScope(targetId: string) {
  const items: readonly SettingsSearchItem[] = SETTINGS_SEARCH_ITEMS;
  const item =
    items.find((candidate) => candidate.id === targetId) ??
    items.find((candidate) => candidate.targetId === targetId);
  return item
    ? {
        title: item.title,
        scope: item.scope ?? SETTINGS_CATEGORY_SCOPES[item.to] ?? null,
        ...(item.requiresThreadAutoSettlement ? { requiresThreadAutoSettlement: true } : {}),
      }
    : null;
}

interface AutoSettlementSearchEnvironment {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: object | null;
}

export function getThreadAutoSettlementSearchAvailability(
  environments: readonly AutoSettlementSearchEnvironment[],
  scope?: Pick<ResolvedSettingsScope, "kind" | "environmentIds">,
) {
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const eligibleEnvironmentIds = connected.map((environment) => environment.environmentId);
  const selected = connected.filter((environment) =>
    scope?.environmentIds.includes(environment.environmentId),
  );
  return {
    eligibleEnvironmentIds,
    isTargetAvailable:
      scope !== undefined &&
      scope.kind !== "unavailable" &&
      selected.length > 0 &&
      selected.every((environment) => eligibleEnvironmentIds.includes(environment.environmentId)),
  };
}

export function isSettingsSearchScopeAvailable(
  requiredScope: SettingsSearchScope | null,
  scopeKind: ResolvedSettingsScope["kind"],
): boolean {
  switch (requiredScope) {
    case null:
    case "connections":
      return true;
    case "environment":
    case "checkout":
      return requiredScope === scopeKind;
    case "project":
      return scopeKind === "project" || scopeKind === "checkout";
    case "environment-defaults":
      return scopeKind === "environment" || scopeKind === "all";
    case "project-defaults":
      return (
        scopeKind === "environment" ||
        scopeKind === "all" ||
        scopeKind === "project" ||
        scopeKind === "checkout"
      );
  }
}

/** Whether a chosen project has its own value for the setting a result opens. */
export function keepsProjectScope(item: Pick<SettingsSearchItem, "id">): boolean {
  const scope = getSettingsSearchTargetScope(item.id)?.scope;
  return scope === "project-defaults" || scope === "project" || scope === "checkout";
}

export function searchableSetting(id: SettingsSearchItemId): {
  readonly id: string;
  readonly title: string;
} {
  const { id: anchorId, title } = SEARCH_ITEMS_BY_ID.get(id)!;
  return { id: anchorId, title };
}

/** An older desktop host has no picker to open, so its Settings row is absent too. */
export function canChooseCustomFrontend(): boolean {
  return typeof window !== "undefined" && window.hostBridge?.chooseCustomFrontend !== undefined;
}

export function filterAvailableSettingsSearchItems(
  availability: SettingsSearchAvailability,
): ReadonlyArray<SettingsSearchItem> {
  const items: ReadonlyArray<SettingsSearchItem> = SETTINGS_SEARCH_ITEMS;
  return items.filter(
    (item) =>
      (!item.environmentOnly || availability.hasEnvironment) &&
      (!item.providerSettingsOnly || availability.hasProviderSettingsEnvironment) &&
      (!item.macProviderSettingsOnly || availability.hasMacProviderSettingsEnvironment) &&
      (!item.localBackendManagementOnly || availability.canManageLocalBackend) &&
      (!item.localEnvironmentOnly || !availability.localEnvironmentDisabled) &&
      (!item.wslAvailableOnly || availability.isWslSettingsRowVisible) &&
      (!item.requiresThreadAutoSettlement || availability.hasThreadAutoSettlement) &&
      (!item.peerLinksOnly || availability.hasPeerLinkHost === true),
  );
}

/** The settings that exist on this platform and app channel. */
export function settingsForThisPlatform(
  items: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  return items.filter(
    (item) =>
      (isDesktopHost || item.desktopOnly !== true) &&
      (!item.customFrontendOnly || canChooseCustomFrontend()) &&
      (!item.macOnly || isMacPlatform(platform)) &&
      (!item.windowsOnly || isWindowsPlatform(platform)),
  );
}

/** `translate` adds the displayed title and section to the fields a query can match. */
export function searchSettings(
  query: string,
  items: ReadonlyArray<SettingsSearchItem> = SETTINGS_SEARCH_ITEMS,
  translate: (source: string) => string = (source) => source,
): ReadonlyArray<SettingsSearchItem> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const queryTokens = normalizedQuery.split(" ");

  return settingsForThisPlatform(items)
    .flatMap((item, index) => {
      const title = normalizeSearchText(translate(item.title));
      const fields = [
        title,
        normalizeSearchText(item.title),
        normalizeSearchText(settingsSearchItemLocation(item, translate)),
        normalizeSearchText(settingsSearchItemLocation(item)),
        normalizeSearchText(item.to === "/usage" ? "" : SETTINGS_SECTION_LABELS[item.to]),
        normalizeSearchText(item.formerTitle ?? ""),
        ...(item.searchTerms ?? []).map(normalizeSearchText),
      ];
      if (!queryTokens.every((token) => fields.some((field) => field.includes(token)))) return [];

      const exactPhraseField = fields.findIndex((field) => field.includes(normalizedQuery));
      const titleRank = (name: string) =>
        name === normalizedQuery
          ? 5
          : name.startsWith(normalizedQuery)
            ? 4
            : name.includes(normalizedQuery)
              ? 3
              : queryTokens.every((token) => name.includes(token))
                ? 2
                : 0;
      const rank =
        Math.max(titleRank(title), titleRank(normalizeSearchText(item.formerTitle ?? ""))) ||
        (exactPhraseField >= 0 ? 1 : 0);
      return [{ item, index, rank }];
    })
    .toSorted(
      (left, right) =>
        Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false) ||
        right.rank - left.rank ||
        left.index - right.index,
    )
    .map(({ item }) => item);
}

// These rows only exist with separate fonts on, so a search jump to one turns them on.
const ADVANCED_TYPOGRAPHY_TARGET_IDS: ReadonlySet<string> = new Set([
  "prompt-font",
  "terminal-font",
]);

export function isAdvancedTypographyTarget(targetId: string): boolean {
  return ADVANCED_TYPOGRAPHY_TARGET_IDS.has(targetId);
}

/**
 * Opens the persisted section a search result lives in before jumping to it, so
 * its row is mounted to scroll to. The terminal reads the same flag, so it must
 * stay on after the jump.
 */
export function revealSettingsSearchTarget(targetId: string): void {
  if (isAdvancedTypographyTarget(targetId)) {
    writeLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, true, false, Schema.Boolean);
  }
}
