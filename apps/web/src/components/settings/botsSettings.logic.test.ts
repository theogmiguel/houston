import type { HoustonBot } from "@houston-app/contracts/houston/bots";
import { describe, expect, it } from "vite-plus/test";

import {
  botAccountLabel,
  botAccountOptions,
  botDraftFrom,
  botEffortLabel,
  botModeLabel,
  botModelLabel,
  botProjectLabel,
  botSaveInput,
  claudeBotAccounts,
  diffInstructionLines,
  EMPTY_BOT_DRAFT,
  initialComparison,
  newBotDraft,
  settingsNavGroupsFor,
  validateBotDraft,
} from "./botsSettings.logic";

const bot = (overrides: Partial<HoustonBot> = {}): HoustonBot =>
  ({
    id: "bot-1",
    slug: "digest-writer",
    name: "Digest writer",
    mark: "📰",
    job: "Writes the digest",
    defaultProjectId: "project-api",
    otherProjectIds: ["project-web"],
    modelSelection: { instanceId: "claude-work", model: "opus" },
    askedMode: "auto",
    unattendedFullAccess: false,
    maxAtOnce: 1,
    maxStartsPerDay: 6,
    maxMinutes: 20,
    enabled: true,
    readyMade: null,
    instructions: {
      n: 2,
      sha256: "0".repeat(64),
      acceptedAt: "2026-01-02T00:00:00.000Z",
      acceptedByLabel: "Laptop",
      restoredFrom: null,
    },
    recentChanges: [],
    rowRevision: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  }) as HoustonBot;

describe("the bot editor's draft", () => {
  it("keeps the bot's fields and the newest instructions", () => {
    const draft = botDraftFrom(bot(), "Newest text", ["project-api", "project-web"]);
    expect(draft.name).toBe("Digest writer");
    expect(draft.instructions).toBe("Newest text");
    expect(draft.otherProjectIds).toEqual(["project-web"]);
    expect(draft.askedMode).toBe("auto");
  });

  it("saves the live row as the target and drops the default from other projects", () => {
    const input = botSaveInput(
      { ...EMPTY_BOT_DRAFT, name: "Digest", defaultProjectId: "p1", otherProjectIds: ["p1", "p2"] },
      { botId: "bot-1", expectedRevision: 4 },
    );
    expect(input.target).toEqual({ botId: "bot-1", expectedRevision: 4 });
    expect(input.otherProjectIds).toEqual(["p2"]);
  });

  it("names the field, the value and the bound before the server sees it", () => {
    expect(validateBotDraft(EMPTY_BOT_DRAFT)).toContain("A bot needs a name.");
    const over = {
      ...EMPTY_BOT_DRAFT,
      name: "Digest",
      defaultProjectId: "p1",
      modelSelection: { instanceId: "claude-work", model: "opus" } as never,
      job: "x".repeat(200),
      maxMinutes: 0,
    };
    const errors = validateBotDraft(over);
    expect(errors.join("\n")).toContain("The job line is 200 characters; the limit is 160.");
    expect(errors.join("\n")).toContain("Minutes per run must be 1 to 240.");
  });
});

describe("the instructions difference", () => {
  it("marks the lines a save added and removed, and keeps the rest", () => {
    expect(diffInstructionLines("one\ntwo\nthree", "one\nTWO\nthree")).toEqual([
      { kind: "same", text: "one" },
      { kind: "removed", text: "two" },
      { kind: "added", text: "TWO" },
      { kind: "same", text: "three" },
    ]);
  });

  it("shows a wholly new set as removals then additions", () => {
    expect(diffInstructionLines("old", "new")).toEqual([
      { kind: "removed", text: "old" },
      { kind: "added", text: "new" },
    ]);
  });

  it("starts a comparison with the newest revision against the one before it", () => {
    expect(initialComparison([{ n: 3 }, { n: 2 }, { n: 1 }])).toEqual({ from: 2, to: 3 });
    expect(initialComparison([{ n: 1 }])).toEqual({ from: 1, to: 1 });
    expect(initialComparison([])).toEqual({ from: null, to: null });
  });
});

describe("the editor's labels", () => {
  const accounts = [{ instanceId: "claudeAgent", displayName: "Claude" }];
  const models = [{ slug: "claude-opus-5-5", name: "Opus 5.5" }];
  const efforts = [{ id: "medium", label: "Medium" }];
  const projects = [{ id: "8f7c4e1a-0b2d-4c3e-9f1a-2b3c4d5e6f70", title: "Sample API" }];

  it("names the account, model, effort, mode and project instead of their wire values", () => {
    expect(botAccountLabel(accounts, "claudeAgent")).toBe("Claude");
    expect(botModelLabel(models, "claude-opus-5-5")).toBe("Opus 5.5");
    expect(botEffortLabel(efforts, "medium")).toBe("Medium");
    expect(botModeLabel("auto")).toBe("Auto");
    expect(botProjectLabel(projects, "8f7c4e1a-0b2d-4c3e-9f1a-2b3c4d5e6f70")).toBe("Sample API");
  });

  it("keeps a current value that is not in the list visible as it is", () => {
    expect(botAccountLabel(accounts, "claude-removed")).toBe("claude-removed");
    expect(botModelLabel(models, "claude-opus-9-9")).toBe("claude-opus-9-9");
    expect(botEffortLabel(efforts, "turbo")).toBe("turbo");
    expect(botModeLabel("ask-first")).toBe("ask-first");
    expect(botProjectLabel(projects, "project-removed")).toBe("project-removed");
  });

  it("treats a blank label as missing", () => {
    expect(botAccountLabel([{ instanceId: "claudeAgent", displayName: " " }], "claudeAgent")).toBe(
      "claudeAgent",
    );
    expect(botModelLabel([{ slug: "opus", name: "" }], "opus")).toBe("opus");
    expect(botEffortLabel([{ id: "medium", label: "" }], "medium")).toBe("medium");
  });
});

describe("the settings navigation", () => {
  it("has no Bots section while Labs ▸ Bots is off, and one when it is on", () => {
    const paths = (enabled: boolean) =>
      settingsNavGroupsFor(enabled).flatMap((group) => group.paths);
    expect(paths(false)).not.toContain("/settings/bots");
    expect(paths(true)).toContain("/settings/bots");
  });
});

describe("a bot's account is a Claude account", () => {
  const entries = [
    { instanceId: "codex-work", driverKind: "codex", models: [{ slug: "gpt" }] },
    { instanceId: "claude-work", driverKind: "claudeAgent", models: [{ slug: "opus" }] },
    { instanceId: "claude-home", driverKind: "claudeAgent", models: [{ slug: "sonnet" }] },
  ];

  it("offers every Claude account and leaves a non-Claude one out", () => {
    expect(claudeBotAccounts(entries).map((entry) => entry.instanceId)).toEqual([
      "claude-work",
      "claude-home",
    ]);
    expect(botAccountOptions(entries, null).map((entry) => entry.instanceId)).toEqual([
      "claude-work",
      "claude-home",
    ]);
  });

  it("keeps a bot's current non-Claude account visible so it can be changed", () => {
    expect(botAccountOptions(entries, "codex-work").map((entry) => entry.instanceId)).toEqual([
      "claude-work",
      "claude-home",
      "codex-work",
    ]);
  });

  it("starts a new bot on the first Claude account, never the first provider entry", () => {
    const draft = newBotDraft(["project-api"], entries);
    expect(draft.modelSelection).toEqual({ instanceId: "claude-work", model: "opus" });
    expect(newBotDraft(["project-api"], [entries[0]!]).modelSelection).toEqual({
      instanceId: "",
      model: "",
    });
  });
});
