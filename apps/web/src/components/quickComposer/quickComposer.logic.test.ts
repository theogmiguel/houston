import type { HoustonBot } from "@houston-app/contracts/houston/bots";
import { describe, expect, it } from "vite-plus/test";

import {
  formatLimitedUntil,
  quickComposerBotOptions,
  quickComposerBotRefusal,
  quickComposerProjectKey,
  quickComposerProjectsForBot,
  type QuickComposerProjectOption,
} from "./quickComposer.logic";

const environmentId = "env" as QuickComposerProjectOption["environmentId"];
const projects: ReadonlyArray<QuickComposerProjectOption> = [
  {
    key: quickComposerProjectKey(environmentId, "api" as never),
    environmentId,
    projectId: "api" as never,
    title: "API",
  },
  {
    key: quickComposerProjectKey(environmentId, "web" as never),
    environmentId,
    projectId: "web" as never,
    title: "Web",
  },
  {
    key: quickComposerProjectKey(environmentId, "other" as never),
    environmentId,
    projectId: "other" as never,
    title: "Other",
  },
];

const bot = (overrides: Partial<HoustonBot> = {}): HoustonBot =>
  ({
    id: "bot-1",
    name: "Digest writer",
    defaultProjectId: "api",
    otherProjectIds: ["web"],
    enabled: true,
    limitedUntil: null,
    ...overrides,
  }) as HoustonBot;

describe("the quick composer's bot picker", () => {
  it("offers only switched-on bots and their live projects", () => {
    const options = quickComposerBotOptions({
      bots: [
        { environmentId, bot: bot() },
        { environmentId, bot: bot({ id: "bot-2", name: "Off", enabled: false }) },
      ],
      projects,
    });
    expect(options.map((option) => option.id)).toEqual(["bot-1"]);
    expect(options[0]?.defaultProjectKey).toBe("env:api");
    expect(options[0]?.projectKeys).toEqual(["env:api", "env:web"]);
  });

  it("limits Project to the chosen bot's projects", () => {
    const [chosen] = quickComposerBotOptions({ bots: [{ environmentId, bot: bot() }], projects });
    expect(quickComposerProjectsForBot(projects, chosen!).map((project) => project.title)).toEqual([
      "API",
      "Web",
    ]);
    expect(quickComposerProjectsForBot(projects, null)).toHaveLength(3);
  });

  it("says limited until before the click, for a limited account", () => {
    const [chosen] = quickComposerBotOptions({
      bots: [{ environmentId, bot: bot({ limitedUntil: "2026-12-01T15:45:00.000Z" }) }],
      projects,
    });
    const label = formatLimitedUntil(chosen!.limitedUntil, Date.parse("2026-12-01T10:00:00.000Z"));
    expect(label).toContain("limited until");
    expect(formatLimitedUntil(null)).toBeNull();
  });
});

describe("what a click at a bot refuses before it is sent", () => {
  it("refuses an image-only prompt and a bot that disappeared, by name", async () => {
    expect(
      quickComposerBotRefusal({
        botSelected: true,
        botMissing: false,
        prompt: "   ",
        imageCount: 1,
      }),
    ).toContain("A bot needs a message to answer");
    expect(
      quickComposerBotRefusal({
        botSelected: true,
        botMissing: true,
        prompt: "Hello",
        imageCount: 0,
      }),
    ).toContain("no longer available");
    expect(
      quickComposerBotRefusal({
        botSelected: true,
        botMissing: false,
        prompt: "Hello",
        imageCount: 0,
      }),
    ).toBeNull();
    expect(
      quickComposerBotRefusal({
        botSelected: false,
        botMissing: false,
        prompt: "",
        imageCount: 1,
      }),
    ).toBeNull();
  });
});
