import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AuthSettingsWriteScope, AuthTerminalOperateScope, mcpClientScopes } from "./auth.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  agentMemoryLimitBytes,
  ClientSettingsSchema,
  ClientSettingsPatch,
  ClientServerSettingsPatch,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  formatMemoryGiB,
  GIB,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  globalIdleCompaction,
  idleCompactionPatch,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveCompactStaleThreadsOnWake,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  VoiceTranscriptionDestination,
  withIdleCompaction,
} from "./settings.ts";
import { SETTINGS_SECRET_MAX_BYTES } from "./settingsSecretValue.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("theme defaults", () => {
  const themeDefaults = {
    defaultTheme: "grove",
    defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
    defaultAppearance: "dark",
    defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
  } as const;

  it("drops theme defaults from a client's settings patch", () => {
    expect(
      decodeClientServerSettingsPatch({ newWorktreesStartFromOrigin: false, ...themeDefaults }),
    ).toEqual({ newWorktreesStartFromOrigin: false });
  });

  it("lets the server's own patch set them", () => {
    expect(decodeServerSettingsPatch(themeDefaults)).toEqual(themeDefaults);
  });

  it("defaults the appearance to none set", () => {
    expect(decodeServerSettings({}).defaultAppearance).toBe("");
    expect(decodeServerSettings({}).defaultAppearanceSetAt).toBe("");
  });

  it("refuses an appearance that is not light, dark or system", () => {
    expect(() => decodeServerSettings({ defaultAppearance: "sepia" })).toThrow();
  });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("accepts partial custom patches but requires complete stored project rules", () => {
    expect(
      decodeServerSettingsPatch({
        worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } },
      }),
    ).toEqual({ worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } });
    expect(() =>
      decodeServerSettings({
        projectSettingsOverrides: {
          project: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } },
        },
      }),
    ).toThrow();
    expect(
      decodeServerSettings({
        projectSettingsOverrides: {
          project: {
            worktreeCleanup: {
              mode: "custom",
              rules: {
                worktreeAfterDays: null,
                worktreeOnMerge: false,
                worktreeOnDelete: false,
                worktreeUnchanged: false,
              },
            },
          },
        },
      }).projectSettingsOverrides[ProjectId.make("project")]?.worktreeCleanup,
    ).toMatchObject({
      mode: "custom",
      rules: { worktreeSettledAfterDays: null, worktreeKeepWhen: "uncommitted-changes" },
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings usage retention", () => {
  it("defaults to the current window and bounds the stored days", () => {
    expect(decodeServerSettings({}).usageRetentionDays).toBe(365);
    expect(decodeServerSettings({ usageRetentionDays: null }).usageRetentionDays).toBeNull();
    expect(decodeServerSettings({ usageRetentionDays: 365 }).usageRetentionDays).toBe(365);
    expect(() => decodeServerSettings({ usageRetentionDays: 0 })).toThrow();
    expect(() => decodeServerSettings({ usageRetentionDays: 366 })).toThrow();
  });
});

describe("ServerSettings usage price overrides", () => {
  const prices = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };

  it("rejects empty model IDs and incomplete input/output pricing", () => {
    for (const usagePriceOverrides of [
      { " ": prices },
      { "example-model": { inputCostPerMillionTokens: 2 } },
      { "example-model": { outputCostPerMillionTokens: 8 } },
    ]) {
      expect(() => decodeServerSettingsPatch({ usagePriceOverrides })).toThrow();
    }
  });

  it("ignores an invalid model filter without dropping the other settings", () => {
    const valid = { include: [{ provider: "newer-provider", model: "orbit-1" }] };
    expect(decodeServerSettings({ usageModelFilter: valid }).usageModelFilter).toEqual(valid);
    const settings = decodeServerSettings({
      usageModelFilter: { exclude: [{ model: "" }] },
      usageModelAliases: { "drift-9": "orbit-1" },
    });
    expect(settings.usageModelFilter).toBeUndefined();
    expect(settings.usageModelAliases).toEqual({ "drift-9": "orbit-1" });
  });
});

it("drops a hand-edited non-string hidden tag and keeps the rest of the settings", () => {
  const settings = decodeServerSettings({
    hiddenThreadTags: ["private", 123],
    hideTaggedThreads: true,
  });
  expect(settings.hiddenThreadTags).toEqual(["private"]);
  expect(settings.hideTaggedThreads).toBe(true);
});

describe("ServerSettings secret providers", () => {
  const onePassword = (account: string) => ({
    kind: "one_password",
    label: "Personal",
    config: { account },
  });

  it("keeps an unknown kind or a longer label from invalidating the rest of the settings", () => {
    const openbao = { kind: "openbao", label: "V".repeat(65), config: { address: "https://x" } };
    const decoded = decodeServerSettings({
      worktreesDirectory: "/work",
      secretProviders: { vault: openbao, personal: onePassword("my.1password.com") },
    });
    expect(decoded.worktreesDirectory).toBe("/work");
    expect(encodeServerSettings(decoded).secretProviders).toEqual({
      vault: openbao,
      personal: onePassword("my.1password.com"),
    });
  });

  it("accepts slug ids and null removals but no id that is not a slug", () => {
    expect(
      decodeServerSettingsPatch({
        secretProviders: { "1password": onePassword("my.1password.com"), work: null },
      }).secretProviders,
    ).toEqual({ "1password": onePassword("my.1password.com"), work: null });
    for (const id of ["", "My Vault", "a/b", "-vault"]) {
      expect(() =>
        decodeServerSettingsPatch({ secretProviders: { [id]: onePassword("my.1password.com") } }),
      ).toThrow();
    }
    expect(() =>
      decodeServerSettingsPatch({
        secretProviders: { work: { ...onePassword("my.1password.com"), label: "V".repeat(65) } },
      }),
    ).toThrow();
  });

  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("Claude in Chrome and Artifacts settings", () => {
  it("turns both switches on when they are absent", () => {
    const settings = decodeClaudeSettings({});
    expect(settings.claudeInChrome).toBe(true);
    expect(settings.claudeArtifacts).toBe(true);
  });

  it("keeps either explicit value", () => {
    expect(decodeClaudeSettings({ claudeInChrome: false }).claudeInChrome).toBe(false);
    expect(decodeClaudeSettings({ claudeArtifacts: false }).claudeArtifacts).toBe(false);
    expect(decodeClaudeSettings({ claudeArtifacts: true }).claudeArtifacts).toBe(true);
  });

  it("keeps leaner delegated children off unless the user turns it on", () => {
    expect(decodeClaudeSettings({}).leanDelegatedChildren).toBe(false);
    expect(decodeClaudeSettings({ leanDelegatedChildren: true }).leanDelegatedChildren).toBe(true);
  });

  it("keeps compacting stale threads on wake off unless the user turns it on", () => {
    expect(decodeClaudeSettings({}).compactStaleThreadsOnWake).toBe(false);
    expect(
      decodeClaudeSettings({ compactStaleThreadsOnWake: true }).compactStaleThreadsOnWake,
    ).toBe(true);
  });
});

describe("automatic provider updates", () => {
  it("is off unless the user turns it on", () => {
    expect(decodeServerSettings({}).autoUpdateProviders).toBe(false);
    expect(DEFAULT_SERVER_SETTINGS.autoUpdateProviders).toBe(false);
    expect(decodeServerSettings({ autoUpdateProviders: true }).autoUpdateProviders).toBe(true);
  });

  it("round-trips an instance's own opt-in and leaves it absent otherwise", () => {
    const settings = decodeServerSettings({
      providerInstances: {
        codex: { driver: "codex", autoUpdate: true },
        claudeAgent: { driver: "claudeAgent" },
      },
    });
    const codex = ProviderInstanceId.make("codex");
    const claude = ProviderInstanceId.make("claudeAgent");
    expect(settings.providerInstances[codex]?.autoUpdate).toBe(true);
    expect(settings.providerInstances[claude]?.autoUpdate).toBeUndefined();
    expect(encodeServerSettings(settings).providerInstances?.[codex]).toMatchObject({
      autoUpdate: true,
    });
  });
});

describe("resolveCompactStaleThreadsOnWake", () => {
  it("reads the Claude instance switch and refuses a provider that reports no cache expiry", () => {
    const settings = decodeServerSettings({
      providerInstances: {
        claude_wake: {
          driver: "claudeAgent",
          config: { compactStaleThreadsOnWake: true },
        },
        claude_calm: { driver: "claudeAgent" },
        codex_calm: { driver: "codex", config: { compactStaleThreadsOnWake: true } },
      },
    });
    expect(resolveCompactStaleThreadsOnWake(settings, ProviderInstanceId.make("claude_wake"))).toBe(
      true,
    );
    expect(resolveCompactStaleThreadsOnWake(settings, ProviderInstanceId.make("claude_calm"))).toBe(
      false,
    );
    expect(resolveCompactStaleThreadsOnWake(settings, ProviderInstanceId.make("codex_calm"))).toBe(
      false,
    );
    expect(resolveCompactStaleThreadsOnWake(settings, ProviderInstanceId.make("claudeAgent"))).toBe(
      false,
    );
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("reads the mode from the legacy switch, in either form servers saved it", () => {
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: true }))).toBe(
      "beforeCacheExpires",
    );
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: "off" }))).toBe("off");
    expect(globalIdleCompaction(decodeServerSettings({}))).toBe("onReturn");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });

  it("patches the field the server reads", () => {
    expect(
      idleCompactionPatch({ compactIdleThreads: false, idleCompaction: "onReturn" }, "off"),
    ).toEqual({
      idleCompaction: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: "onReturn" }, "off")).toEqual({
      compactIdleThreads: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: false }, "beforeCacheExpires")).toEqual({
      compactIdleThreads: true,
    });
  });
});

describe("ClientSettings environment identification", () => {
  it("defaults to the pill", () => {
    expect(decodeClientSettings({}).environmentIdentificationMode).toBe("pill");
  });

  it.each(["artwork", "nightly-artwork", "dev-artwork", "pill", "none"])(
    "still decodes the stored mode %s",
    (mode) => {
      expect(decodeClientSettings({ environmentIdentificationMode: mode })).toMatchObject({
        environmentIdentificationMode: mode,
      });
    },
  );
});

describe("ClientSettings language", () => {
  it("defaults to English", () => {
    expect(decodeClientSettings({}).language).toBe("en");
  });

  it("round-trips a saved language", () => {
    const saved = decodeClientSettings({ language: "pt-BR" });
    expect(decodeClientSettings(encodeClientSettings(saved)).language).toBe("pt-BR");
  });

  it("accepts a language in a patch", () => {
    expect(decodeClientSettingsPatch({ language: "pt-BR" })).toEqual({ language: "pt-BR" });
  });
});

describe("ClientSettings notifications", () => {
  it("requires opt-in when existing settings omit notification preferences", () => {
    expect(decodeClientSettings({}).notificationMode).toBe("off");
    expect(decodeClientSettings({}).inAppNotificationsEnabled).toBe(false);
    expect(decodeClientSettings({}).notifyWhenThreadWaits).toBe(false);
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("inAppNotificationsEnabled");
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("notificationMode");
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("notifyWhenThreadWaits");
  });
});

describe("ClientSettings text selection", () => {
  it("shows the comment button unless the device turns it off", () => {
    expect(decodeClientSettings({}).showCommentButtonOnSelection).toBe(true);
    expect(decodeClientSettings({ showCommentButtonOnSelection: false })).toMatchObject({
      showCommentButtonOnSelection: false,
    });
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("showCommentButtonOnSelection");
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("ClientSettings animations", () => {
  it("plays animations by default", () => {
    expect(decodeClientSettings({}).animationsEnabled).toBe(true);
  });

  it("ignores the retired panel animation duration", () => {
    const settings = decodeClientSettings({ panelAnimationDurationMs: 150 });

    expect(settings.animationsEnabled).toBe(true);
    expect(encodeClientSettings(settings)).not.toHaveProperty("panelAnimationDurationMs");
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const grok = ProviderDriverKind.make("grok");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: grok, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: {} })).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: grok, config: { enabled: true } })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings worktree defaults", () => {
  it("defaults the thread env mode to inherit and keeps stored values", () => {
    expect(decodeServerSettings({}).defaultThreadEnvMode).toBeNull();
    expect(decodeServerSettings({ defaultThreadEnvMode: "worktree" }).defaultThreadEnvMode).toBe(
      "worktree",
    );
    expect(
      decodeServerSettings({ defaultThreadEnvMode: "remote" }).defaultThreadEnvMode,
    ).toBeNull();
    expect(
      decodeServerSettingsPatch({ defaultThreadEnvMode: null }).defaultThreadEnvMode,
    ).toBeNull();
  });

  it("keeps an inherited thread env mode off the wire for older clients", () => {
    const encode = Schema.encodeSync(ServerSettings);
    expect("defaultThreadEnvMode" in encode(decodeServerSettings({}))).toBe(false);
    expect(
      encode(decodeServerSettings({ defaultThreadEnvMode: "worktree" })).defaultThreadEnvMode,
    ).toBe("worktree");
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    { legacy: " \t\n ", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

describe("ServerSettings environment icon", () => {
  it("decodes a kind from a newer server as null instead of failing the snapshot", () => {
    expect(decodeServerSettings({ environmentIcon: "toaster" }).environmentIcon).toBeNull();
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

// `deviceHosts` as it was decoded before EAS hosts existed: an SSH host needs a target.
const decodeOlderDeviceHostSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    deviceHosts: Schema.Array(Schema.Struct({ id: Schema.String, target: Schema.String })),
  }),
);

it("keeps EAS hosts out of the SSH host list servers and clients before EAS hosts decode", () => {
  const settings = decodeDeviceHostSettings({
    deviceHosts: [{ id: "mini", label: "Mac mini", target: "user@mini" }],
    easDeviceHosts: [{ kind: "eas", id: "eas", label: "EAS Simulator" }],
  });
  const wire = encodeServerSettings(settings);
  expect(decodeOlderDeviceHostSettings(wire).deviceHosts).toEqual([
    { id: "mini", target: "user@mini" },
  ]);
  expect(settings.easDeviceHosts.map((host) => host.id)).toEqual(["eas"]);
});

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before EAS hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

describe("ClientSettings microphone", () => {
  it("defaults to auto dictation and accepts the other shortcut modes", () => {
    expect(decodeClientSettings({}).voiceShortcutMode).toBe("auto");
    expect(decodeClientSettingsPatch({ voiceShortcutMode: "hold" }).voiceShortcutMode).toBe("hold");
    expect(decodeClientSettingsPatch({ voiceShortcutMode: "toggle" }).voiceShortcutMode).toBe(
      "toggle",
    );
    expect(() => decodeClientSettingsPatch({ voiceShortcutMode: "invalid" })).toThrow();
  });
  it("accepts microphone selection patches", () => {
    expect(decodeClientSettingsPatch({ voiceMicrophone: "studio-mic" }).voiceMicrophone).toBe(
      "studio-mic",
    );
  });

  it("keeps dictation preferences on the device and drops the old environment pin", () => {
    const decoded = decodeClientSettings({
      voiceTranscriptionEnvironmentId: "environment-2",
      speechPostProcessingEnabled: true,
    });
    expect(decoded).not.toHaveProperty("voiceTranscriptionEnvironmentId");
    expect(decoded).not.toHaveProperty("speechPostProcessingEnabled");
    expect(decoded).toMatchObject({
      speechLanguage: "auto",
      speechTranslateToEnglish: false,
      speechCustomWords: [],
      speechSilenceFiltering: true,
      speechRemoveFillerWords: true,
      speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
      speechCorrectionWord: "",
    });
    expect(() => decodeClientSettingsPatch({ speechCorrectionWord: "x".repeat(51) })).toThrow();
  });
});

describe("VoiceTranscriptionDestination", () => {
  const decode = Schema.decodeUnknownSync(VoiceTranscriptionDestination);
  const environmentId = "environment-1";

  it("keeps decoding an environment destination", () => {
    expect(decode({ kind: "environment", environmentId })).toEqual({
      kind: "environment",
      environmentId,
    });
  });

  it("accepts a cloud grant per provider and requires an exact model for OpenRouter", () => {
    for (const provider of ["openai", "xai"]) {
      expect(decode({ kind: "cloud", environmentId, provider })).toMatchObject({ provider });
    }
    expect(() => decode({ kind: "cloud", environmentId, provider: "openrouter" })).toThrow();
    expect(
      decode({ kind: "cloud", environmentId, provider: "openrouter", model: "acme/voice-1" }),
    ).toMatchObject({ model: "acme/voice-1" });
    expect(() =>
      decode({ kind: "cloud", environmentId, provider: "openrouter", model: "openrouter/auto" }),
    ).toThrow();
  });
});

describe("ServerSettings cloud speech credentials", () => {
  it("defaults to no keys and accepts literals and references per provider", () => {
    expect(DEFAULT_SERVER_SETTINGS.cloudSpeechCredentials).toEqual({
      openai: "",
      xai: "",
      openrouter: "",
    });
    const reference = { provider: "vault", reference: "voice/key" };
    expect(
      decodeServerSettingsPatch({ cloudSpeechCredentials: { openai: "sk-1", xai: reference } }),
    ).toEqual({ cloudSpeechCredentials: { openai: "sk-1", xai: reference } });
  });

  it("refuses a key over the credential bound, naming the sizes", () => {
    const oversize = "k".repeat(SETTINGS_SECRET_MAX_BYTES + 1);
    expect(() =>
      decodeServerSettingsPatch({ cloudSpeechCredentials: { openrouter: oversize } }),
    ).toThrow(`over the limit of ${SETTINGS_SECRET_MAX_BYTES} bytes`);
  });
});

describe("ServerSettings speech", () => {
  it("stores the model and resources on the environment", () => {
    expect(DEFAULT_SERVER_SETTINGS).toMatchObject({
      speechModelId: "handy-computer/parakeet-unified-en-0.6b-gguf",
      speechAcceleration: "auto",
      speechModelUnloadTimeout: "min_15",
      speechProjectCustomWords: [],
      speechPostProcessingModelSelection: null,
    });
    expect(DEFAULT_SERVER_SETTINGS).not.toHaveProperty("speechLanguage");
    expect(DEFAULT_SERVER_SETTINGS).not.toHaveProperty("speechCustomWords");
    expect(DEFAULT_SERVER_SETTINGS).not.toHaveProperty("speechPostProcessingEnabled");
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("speechProjectCustomWords");
  });

  it("decodes the cleanup model that older servers defaulted to as unset", () => {
    const legacyDefault = {
      instanceId: "codex",
      model: "gpt-6-luna",
      options: [{ id: "reasoningEffort", value: "low" }],
    };
    expect(
      decodeServerSettings({ speechPostProcessingModelSelection: legacyDefault })
        .speechPostProcessingModelSelection,
    ).toBeNull();
    const chosen = { instanceId: "codex", model: "gpt-6-luna", options: [] };
    expect(
      decodeServerSettings({ speechPostProcessingModelSelection: chosen })
        .speechPostProcessingModelSelection,
    ).toEqual(chosen);
    expect(
      decodeServerSettingsPatch({ speechPostProcessingModelSelection: null })
        .speechPostProcessingModelSelection,
    ).toBeNull();
  });

  it("reads the retired dictation keys only through legacySpeech", () => {
    const legacySpeech = {
      speechLanguage: "pt",
      speechCustomWords: [{ term: "Houston", aliases: [] }],
      speechPostProcessingPrompt: { mode: "custom" as const, customInstructions: "Keep names." },
    };
    expect(decodeServerSettings({ legacySpeech }).legacySpeech).toEqual(legacySpeech);
    expect(decodeServerSettings({ speechLanguage: "pt" })).not.toHaveProperty("speechLanguage");
    expect(() => decodeServerSettings({ legacySpeech: { speechLanguage: "x" } })).toThrow();
  });
});

describe("ClientSettings composer context strip", () => {
  it("keeps the strip out of active threads unless the user turned it on", () => {
    expect(decodeClientSettings({}).persistComposerContextStrip).toBe(false);
    expect(
      decodeClientSettings({ persistComposerContextStrip: true }).persistComposerContextStrip,
    ).toBe(true);
  });
});

describe("ClientSettingsSchema wordWrap", () => {
  it("defaults to no wrapping so code keeps its indentation", () => {
    expect(decodeClientSettings({}).wordWrap).toBe(false);
  });

  it("keeps a saved choice to wrap", () => {
    expect(decodeClientSettings({ wordWrap: true }).wordWrap).toBe(true);
  });
});

describe("ClientSettingsSchema sidebarShowNeedsYou", () => {
  it("leaves the section unset until the user chooses, so the device decides", () => {
    expect(decodeClientSettings({}).sidebarShowNeedsYou).toBeUndefined();
  });

  it("keeps a saved opt-in", () => {
    expect(decodeClientSettings({ sidebarShowNeedsYou: true }).sidebarShowNeedsYou).toBe(true);
  });

  it("keeps a saved opt-out", () => {
    expect(decodeClientSettings({ sidebarShowNeedsYou: false }).sidebarShowNeedsYou).toBe(false);
  });
});

describe("auto-close on merge", () => {
  it("is off unless the user turned it on", () => {
    expect(DEFAULT_SERVER_SETTINGS.sidebarAutoSettleOnMerge).toBe(false);
    expect(decodeServerSettings({}).sidebarAutoSettleOnMerge).toBe(false);
    expect(decodeServerSettings({ sidebarAutoSettleOnMerge: true }).sidebarAutoSettleOnMerge).toBe(
      true,
    );
  });
});

describe("terminal shell", () => {
  it("starts new terminals with the system default", () => {
    expect(DEFAULT_SERVER_SETTINGS.terminalShell).toBe("");
    expect(decodeServerSettings({}).terminalShell).toBe("");
  });

  it("trims a saved shell and accepts it through a settings patch", () => {
    expect(decodeServerSettings({ terminalShell: "  /bin/zsh " }).terminalShell).toBe("/bin/zsh");
    expect(decodeServerSettingsPatch({ terminalShell: " /bin/fish " })).toEqual({
      terminalShell: "/bin/fish",
    });
  });
});

describe("remote control security settings", () => {
  it("defaults to any transport and encryption off", () => {
    expect(DEFAULT_SERVER_SETTINGS.remoteTransportPolicy).toBe("any");
    expect(DEFAULT_SERVER_SETTINGS.e2eeMode).toBe("off");
    expect(decodeServerSettings({}).remoteTransportPolicy).toBe("any");
    expect(decodeServerSettings({}).e2eeMode).toBe("off");
  });

  it("accepts each policy and mode through a settings patch", () => {
    expect(decodeServerSettingsPatch({ remoteTransportPolicy: "private-e2ee-only" })).toEqual({
      remoteTransportPolicy: "private-e2ee-only",
    });
    for (const e2eeMode of ["off", "prefer", "require"] as const) {
      expect(decodeServerSettingsPatch({ e2eeMode })).toEqual({ e2eeMode });
    }
    expect(() => decodeServerSettingsPatch({ e2eeMode: "always" as never })).toThrow();
  });
});

describe("ServerSettings agent memory limit", () => {
  it("defaults to auto without rewriting a file that lacks the key", () => {
    expect(DEFAULT_SERVER_SETTINGS.agentMemoryLimit).toBe("auto");
    expect(decodeServerSettings({}).agentMemoryLimit).toBe("auto");
  });

  it("accepts off and a whole number of GiB through a patch", () => {
    expect(decodeServerSettings({ agentMemoryLimit: "off" }).agentMemoryLimit).toBe("off");
    expect(decodeServerSettings({ agentMemoryLimit: 12 }).agentMemoryLimit).toBe(12);
    expect(decodeServerSettingsPatch({ agentMemoryLimit: 12 })).toEqual({ agentMemoryLimit: 12 });
  });

  it("rejects values outside 1..1024 GiB and other strings", () => {
    for (const value of [0, -1, 1.5, 1025, "lots"]) {
      expect(() => decodeServerSettings({ agentMemoryLimit: value })).toThrow();
      expect(() => decodeServerSettingsPatch({ agentMemoryLimit: value })).toThrow();
    }
  });

  it("resolves auto to 8 GiB and formats a limit readably", () => {
    expect(agentMemoryLimitBytes("auto")).toBe(8 * GIB);
    expect(agentMemoryLimitBytes("off")).toBeUndefined();
    expect(agentMemoryLimitBytes(12)).toBe(12 * GIB);
    expect(formatMemoryGiB(8 * GIB)).toBe("8 GiB");
    expect(formatMemoryGiB(26.5 * GIB)).toBe("26.5 GiB");
  });
});

describe("ServerSettings agent memory pressure stop", () => {
  it("defaults to off without rewriting a file that lacks the key", () => {
    expect(DEFAULT_SERVER_SETTINGS.agentMemoryPressureStop).toBe("off");
    expect(decodeServerSettings({}).agentMemoryPressureStop).toBe("off");
  });

  it("accepts auto and off through a patch", () => {
    expect(decodeServerSettings({ agentMemoryPressureStop: "auto" }).agentMemoryPressureStop).toBe(
      "auto",
    );
    expect(decodeServerSettingsPatch({ agentMemoryPressureStop: "off" })).toEqual({
      agentMemoryPressureStop: "off",
    });
  });

  it("rejects any other value on the existing settings error path", () => {
    for (const value of ["on", true, 1]) {
      expect(() => decodeServerSettings({ agentMemoryPressureStop: value })).toThrow();
      expect(() => decodeServerSettingsPatch({ agentMemoryPressureStop: value })).toThrow();
    }
  });
});

describe("workflow settings", () => {
  it("leave webhooks and tracker polling off until a person turns them on", () => {
    const settings = decodeServerSettings({});
    expect(settings.workflowsEnabled).toBe(false);
    expect(settings.workflowWebhooksEnabled).toBe(false);
    expect(settings.workflowForgePollingEnabled).toBe(false);
    // No cap above the project's own default mode until a person sets one.
    expect(settings.workflowMaxRuntimeMode).toBeNull();
  });

  it("need the terminal scope an agent's MCP or CLI session never holds", () => {
    for (const patch of [
      { workflowsEnabled: true },
      { workflowWebhooksEnabled: true },
      { workflowForgePollingEnabled: true },
      { workflowSkippedRunsKept: 5 },
      { workflowMaxRuntimeMode: "full-access" },
    ] as const) {
      expect(requiredScopesForServerSettingsPatch(patch)).toEqual([
        AuthSettingsWriteScope,
        AuthTerminalOperateScope,
      ]);
    }
    for (const access of ["read-only", "approval-required", "auto", "full-access"] as const) {
      expect(mcpClientScopes(access)).not.toContain(AuthTerminalOperateScope);
    }
  });

  it("leave other settings on the settings scope alone", () => {
    expect(requiredScopesForServerSettingsPatch({ newWorktreesStartFromOrigin: false })).toEqual([
      AuthSettingsWriteScope,
    ]);
  });
});
