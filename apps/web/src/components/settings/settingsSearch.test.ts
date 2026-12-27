import { describe, expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  makeProviderSettingsSchema,
  SourceControlProviderKind,
} from "@houston-app/contracts";
import { UNKNOWN_SOURCE_CONTROL_CLIENT } from "@houston-app/client-runtime/source-control-clients";
import * as Schema from "effect/Schema";

import {
  canChooseCustomFrontend,
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  settingsSectionForAnchor,
  SETTINGS_SECTION_LABELS,
  SETTINGS_SEARCH_ITEMS,
  sourceControlHostSearchItems,
  sourceControlHostSettingsSearchId,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/app",
    section: "window",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing sharing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/app",
    section: "window",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/app",
    section: "window",
  },
];

describe("searchSettings", () => {
  it("finds a setting by its translated title or section", () => {
    const translated = (source: string) =>
      ({ "Automatic updates": "Atualizações automáticas", Window: "Janela" })[source] ?? source;
    const ids = (query: string) => searchSettings(query, ITEMS, translated).map((item) => item.id);

    expect(ids("atualizações")).toEqual(["automatic-updates"]);
    expect(ids("janela")).toContain("automatic-updates");
    expect(ids("automatic")).toEqual(["automatic-updates"]);
  });

  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("lists the Secrets page in search", () => {
    expect(searchSettings("1password").map((item) => item.to)).toContain("/settings/secrets");
  });

  it("matches normalized title substrings", () => {
    expect(searchSettings("  WORD   WRAP  ", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("glass").map((item) => item.id)).toEqual(["setting-glass-opacity"]);
    expect(searchSettings("animations").map((item) => item.id)).toEqual([
      "animations",
      "snap-shot-animations",
    ]);
    expect(searchSettings("thè\u{1ab0}mes")[0]?.id).toBe("theme");
    const localeLowerCase = vi.spyOn(String.prototype, "toLocaleLowerCase").mockReturnValue("gıt");
    try {
      expect(searchSettings("GIT")[0]?.id).toBe("git-fetch-interval");
      expect(localeLowerCase).not.toHaveBeenCalled();
    } finally {
      localeLowerCase.mockRestore();
    }
    expect(searchSettings("xyzzy")).toEqual([]);
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
  });

  it("has no search entries for removed settings", () => {
    expect(SETTINGS_SEARCH_ITEMS.some((item) => String(item.id) === "cli-command")).toBe(false);
    expect(searchSettings("houston command").map((item) => item.id)).not.toContain("cli-command");
    expect(searchSettings("wsl")).toEqual([]);
    expect(searchSettings("update track")).toEqual([]);
    expect(searchSettings("mobile app").map((item) => item.id)).not.toContain("mobile-app");
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      hasMacProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "cursor-keychain-usage",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "houston-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds linked environments on a remote host without local maintenance access", () => {
    const availability = {
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      localEnvironmentDisabled: true,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    };
    const results = (hasPeerLinkHost: boolean) =>
      searchSettings(
        "linked environments",
        filterAvailableSettingsSearchItems({ ...availability, hasPeerLinkHost }),
      );
    expect(results(false).map((item) => item.id)).not.toContain("linked-environments");
    expect(results(true)).toContainEqual(
      expect.objectContaining({
        id: "linked-environments",
        to: "/settings/machines",
        targetId: "linked-environments",
      }),
    );
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });

  it("sends commands without a default binding to the section", () => {
    // thread.stop has a default binding (Escape), so it opens its own row.
    expect(searchSettings("rightPanel.toggleMaximized")[0]).toMatchObject({
      id: "keybinding-rightPanel.toggleMaximized",
      targetId: "keybindings",
    });
    expect(searchSettings("thread.stop")[0]?.targetId).toBeUndefined();
    expect(searchSettings("sidebar.toggle")[0]?.targetId).toBeUndefined();
  });

  it("finds rows by the titles shown on their pages", () => {
    for (const [title, id] of [
      ["Automatic worktree cleanup", "storage-worktrees"],
      ["Delete settled worktrees", "storage-worktrees"],
      ["Delete old browser artifacts", "storage-artifacts"],
      ["Delete old rotated logs", "storage-artifacts"],
      ["Custom search URL", "browser-search-engine"],
      ["Native sessions", "providers"],
      ["CODEX_HOME path", "providers"],
      ["Shadow home path", "providers"],
    ] as const) {
      expect(searchSettings(title)[0]?.id, title).toBe(id);
    }
  });

  it("keeps catalog result ids unique", () => {
    const ids = SETTINGS_SEARCH_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps voice settings on the voice page", () => {
    for (const id of [
      "voice-transcription-destination",
      "voice-microphone",
      "microphone-test",
      "speech-language",
      "speech-models",
      "transcription-test",
      "speech-silence-filtering",
      "speech-dictionary",
      "speech-project-dictionary",
      "speech-post-processing",
      "speech-post-processing-model",
      "speech-correction-word",
      "speech-hardware",
    ] as const) {
      expect(SETTINGS_SEARCH_ITEMS.find((item) => item.id === id)?.to, id).toBe("/settings/voice");
    }
  });

  it("lists no voice item for the retired anchors", () => {
    const ids: readonly string[] = SETTINGS_SEARCH_ITEMS.map((item) => item.id);
    for (const retired of [
      "transcription-environment",
      "local-voice-input",
      "microphone",
      "dictionary",
      "speech-acceleration",
      "speech-model-unload",
      "speech-post-processing-prompt",
    ])
      expect(ids, retired).not.toContain(retired);
  });

  it("scopes the project dictionary to projects and the cleanup model to environments", () => {
    const project = getSettingsSearchTargetScope("speech-project-dictionary")!;
    expect(project.scope).toBe("project-defaults");
    expect(isSettingsSearchScopeAvailable(project.scope, "project")).toBe(true);
    expect(getSettingsSearchTargetScope("speech-post-processing-model")!.scope).toBe("environment");
  });

  it("finds the voice rows by what a person would type", () => {
    expect(searchSettings("send microphone audio")[0]?.id).toBe("voice-transcription-destination");
    expect(searchSettings("project dictionary")[0]?.id).toBe("speech-project-dictionary");
    expect(searchSettings("test microphone")[0]?.id).toBe("microphone-test");
  });
});

describe("settings search targets", () => {
  it("requires an environment for the resolved telemetry export destination", () => {
    const result = searchSettings("OpenTelemetry export").find(
      (item) => item.id === "telemetry-export",
    )!;
    const target = getSettingsSearchTargetScope(result.targetId ?? result.id)!;
    expect(isSettingsSearchScopeAvailable(target.scope, "all")).toBe(false);
    expect(isSettingsSearchScopeAvailable(target.scope, "project")).toBe(false);
    expect(isSettingsSearchScopeAvailable(target.scope, "environment")).toBe(true);
  });

  it("keeps environment-wide settings out of project scopes", () => {
    const updates = getSettingsSearchTargetScope("provider-update-checks")!;
    expect(updates.scope).toBe("environment-defaults");
    expect(isSettingsSearchScopeAvailable(updates.scope, "environment")).toBe(true);
    expect(isSettingsSearchScopeAvailable(updates.scope, "all")).toBe(true);
    expect(isSettingsSearchScopeAvailable(updates.scope, "project")).toBe(false);
    const fallback = getSettingsSearchTargetScope("fallback-model")!;
    expect(fallback.scope).toBe("environment-defaults");
    expect(isSettingsSearchScopeAvailable(fallback.scope, "environment")).toBe(true);
    expect(isSettingsSearchScopeAvailable(fallback.scope, "all")).toBe(true);
    expect(isSettingsSearchScopeAvailable(fallback.scope, "project")).toBe(false);
    const streaming = getSettingsSearchTargetScope("response-streaming")!;
    expect(streaming.scope).toBe("project-defaults");
    expect(isSettingsSearchScopeAvailable(streaming.scope, "project")).toBe(true);
    for (const id of ["plan-mode", "context-window-indicator"]) {
      expect(getSettingsSearchTargetScope(id)!.scope).toBeNull();
    }
  });
});

describe("settings search items match their rows", () => {
  it("keeps the agent device switch available in project scopes", () => {
    const device = getSettingsSearchTargetScope("agent-device-access")!;
    expect(isSettingsSearchScopeAvailable(device.scope, "project")).toBe(true);
  });

  it("lists no item for the removed local simulators row or the project icon controls", () => {
    expect(searchSettings("local simulators").map((item) => item.title)).not.toContain(
      "Local simulators",
    );
    expect(searchSettings("emoji").map((item) => item.id)).not.toContain("project-overview");
  });

  it("names the voice cleanup rows by their visible titles", () => {
    const titles = ["speech-correction-word", "speech-post-processing-model"].map(
      (id) => SETTINGS_SEARCH_ITEMS.find((item) => item.id === id)?.title,
    );
    expect(titles).toEqual(["Correction cue", "Cleanup model"]);
  });

  it("finds the capture sound row by its style choices", () => {
    expect(searchSettings("whoosh")[0]?.id).toBe("snap-shot-sound");
  });

  it("limits the quit shortcut to the desktop host", () => {
    expect(SETTINGS_SEARCH_ITEMS.find((item) => item.id === "quit-shortcut")?.desktopOnly).toBe(
      true,
    );
  });
});

describe("auto-settlement search availability", () => {
  function environment(id: string, { connected = true, loaded = true } = {}) {
    return {
      environmentId: EnvironmentId.make(id),
      connection: { phase: connected ? ("connected" as const) : ("offline" as const) },
      serverConfig: loaded ? { environment: { capabilities: {} } } : null,
    };
  }

  const capable = environment("capable");
  const offline = environment("offline", { connected: false });
  const loading = environment("loading", { loaded: false });
  const environments = [capable, offline, loading];

  it("keeps results discoverable when one connected environment supports them", () => {
    const availability = getThreadAutoSettlementSearchAvailability(environments);
    expect(availability.eligibleEnvironmentIds).toEqual([capable.environmentId]);
    const items = filterAvailableSettingsSearchItems({
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      hasMacProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: availability.eligibleEnvironmentIds.length > 0,
    });
    expect(searchSettings("auto-settle", items).map((item) => item.id)).toEqual([
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "keep-threads-with-pull-requests",
      "days-before-auto-settle",
    ]);
  });

  it.each([offline, loading])(
    "does not render the target on $environmentId or silently fall back",
    (selected) => {
      expect(
        getThreadAutoSettlementSearchAvailability(environments, {
          kind: "environment",
          environmentIds: [selected.environmentId],
        }),
      ).toEqual({ eligibleEnvironmentIds: [capable.environmentId], isTargetAvailable: false });
    },
  );

  it("ignores offline and unloaded targets when all connected targets support the setting", () => {
    const selected = [capable, offline, loading];
    expect(
      getThreadAutoSettlementSearchAvailability(selected, {
        kind: "all",
        environmentIds: selected.map((entry) => entry.environmentId),
      }).isTargetAvailable,
    ).toBe(true);
  });
});

describe("source control host search items", () => {
  const definition = {
    ...UNKNOWN_SOURCE_CONTROL_CLIENT,
    kind: SourceControlProviderKind.make("example"),
    label: "Example",
    searchKeywords: ["sample"],
    settings: makeProviderSettingsSchema({ apiToken: Schema.String }),
  };

  it("lists a host by its label, its keywords, and its settings fields", () => {
    const items = sourceControlHostSearchItems([UNKNOWN_SOURCE_CONTROL_CLIENT, definition]);
    expect(items.map((item) => item.title)).toEqual(["Example credentials"]);
    expect(searchSettings("sample apitoken", items).map((item) => item.id)).toEqual([
      sourceControlHostSettingsSearchId("example"),
    ]);
  });

  it("lists a host with credentials by its accounts, token and CLI", () => {
    const items = sourceControlHostSearchItems([
      {
        ...definition,
        credentials: {
          cliName: "ex",
          cliLabel: "Example CLI",
          loginCommand: "ex login",
          tokenEnvVar: "EX_TOKEN",
          tokenAccess: "access",
          newTokenUrl: (host) => `https://${host}/tokens`,
        },
      },
    ]);
    expect(items.map((item) => item.title)).toEqual(["Example accounts and token"]);
    expect(searchSettings("ex switch accounts", items)).toHaveLength(1);
  });

  it("finds the built-in hosts by their own words", () => {
    expect(searchSettings("codeberg").map((item) => item.id)).toContain("source-control");
    expect(searchSettings("ghes").map((item) => item.id)).toContain(
      sourceControlHostSettingsSearchId("github"),
    );
  });
});

describe("movedSettingsPath", () => {
  it("sends old links to the page their row moved to", () => {
    for (const [from, hash, to] of [
      ["/settings/general", "text-generation-model", "/settings/threads"],
      ["/settings/general", "time-format", "/settings/app"],
      ["/settings/general", "", "/settings/app"],
      ["/settings/chat", "", "/settings/app"],
      ["/settings/diffs", "", "/settings/app"],
      ["/settings/worktrees", "", "/settings/threads"],
      ["/settings/maintenance", "", "/settings/threads"],
      ["/settings/connections", "authorized-clients", "/settings/access"],
      ["/settings/connections", "network-access", "/settings/access"],
      ["/settings/connections", "remote-environments", "/settings/machines"],
      ["/settings/source-control", "worktree-branch-naming", "/settings/threads"],
      ["/settings/appearance", "theme", "/settings/app"],
      ["/settings/storage", "storage-worktrees", "/settings/threads"],
      ["/settings/integrations", "devices", "/settings/devices"],
      ["/settings/labs", "", "/settings/app"],
      ["/settings/beta", "", "/settings/app"],
      ["/settings/projects", "project-defaults", "/settings/threads"],
      ["/settings/scheduled-tasks", "", "/settings/automations"],
      ["/settings/workflows", "", "/settings/automations"],
    ] as const) {
      expect(movedSettingsPath(from, hash)?.to, `${from}#${hash}`).toBe(to);
    }
  });

  it("names the section an old page became", () => {
    expect(movedSettingsPath("/settings/diffs", "")).toEqual({
      to: "/settings/app",
      section: "diffs",
    });
    expect(movedSettingsPath("/settings/workflows", "")).toEqual({ to: "/settings/automations" });
  });

  it("leaves current pages alone", () => {
    expect(movedSettingsPath("/settings/voice", "local-voice-input")).toBeNull();
    expect(movedSettingsPath("/settings/voice", "transcription-environment")).toBeNull();
    expect(movedSettingsPath("/settings/app", "time-format")).toBeNull();
    expect(movedSettingsPath("/settings/storage", "")).toBeNull();
  });
});

describe("settingsSectionForAnchor", () => {
  it("finds the section that holds a row, an old anchor or a section itself", () => {
    for (const [path, hash, section] of [
      ["/settings/threads", "git-fetch-interval", "commits-and-merging"],
      ["/settings/threads", "text-generation", "commits-and-merging"],
      ["/settings/app", "quick-composer", "shortcuts"],
      ["/settings/app", "settings-section-look", "look"],
      ["/settings/connections", "providers", "agents"],
    ] as const) {
      expect(settingsSectionForAnchor(path, hash), hash).toBe(section);
    }
    expect(settingsSectionForAnchor("/settings/app", "no-such-row")).toBeUndefined();
  });
});

describe("the Providers page", () => {
  it("does not repeat the page title as its first section label, and still finds it by that word", () => {
    const section = SETTINGS_SEARCH_ITEMS.find((item) => item.id === "providers")!;
    expect(section.title).not.toBe(SETTINGS_SECTION_LABELS["/settings/providers"]);
    expect(searchSettings("providers", SETTINGS_SEARCH_ITEMS).map((item) => item.id)).toContain(
      "providers",
    );
  });

  it("lists the custom frontend setting only where the host can open the picker", () => {
    const item = SETTINGS_SEARCH_ITEMS.find((candidate) => candidate.id === "custom-frontend");
    expect(item?.desktopOnly).toBe(true);
    expect(item?.customFrontendOnly).toBe(true);

    try {
      vi.stubGlobal("window", { hostBridge: {} });
      expect(canChooseCustomFrontend()).toBe(false);
      vi.stubGlobal("window", { hostBridge: { chooseCustomFrontend: () => Promise.resolve() } });
      expect(canChooseCustomFrontend()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    // Without a window at all (a plain web build server-side) the picker is unavailable.
    expect(canChooseCustomFrontend()).toBe(false);
  });
});
