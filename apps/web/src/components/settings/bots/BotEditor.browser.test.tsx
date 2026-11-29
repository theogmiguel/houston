import {
  DEFAULT_UNIFIED_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  type ServerProvider,
} from "@houston-app/contracts";
import type { HoustonBot } from "@houston-app/contracts/houston/bots";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../../test/render";
import { BotEditor } from "./BotEditor";

const projectId = "8f7c4e1a-0b2d-4c3e-9f1a-2b3c4d5e6f70";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  displayName: "Claude",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    {
      slug: "claude-opus-5-5",
      name: "Opus 5.5",
      isCustom: false,
      isDefault: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium", isDefault: true },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [],
};

const bot = {
  id: "bot-1",
  slug: "digest-writer",
  name: "Digest writer",
  mark: "📰",
  job: "Writes the digest",
  defaultProjectId: ProjectId.make(projectId),
  otherProjectIds: [],
  modelSelection: {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-5-5",
    options: [{ id: "effort", value: "medium" }],
  },
  askedMode: "auto",
  unattendedFullAccess: false,
  maxAtOnce: 1,
  maxStartsPerDay: 6,
  maxMinutes: 20,
  enabled: true,
  readyMade: null,
  instructions: {
    n: 1,
    sha256: "0".repeat(64),
    acceptedAt: "2026-01-01T00:00:00.000Z",
    acceptedByLabel: "Laptop",
    restoredFrom: null,
  },
  recentChanges: [],
  rowRevision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as HoustonBot;

vi.mock("../../../state/bots", () => ({
  botEnvironment: {
    save: { label: "save" },
    restoreRevision: { label: "restoreRevision" },
    delete: { label: "delete" },
  },
  useBotRevisions: () => ({
    data: { revisions: [], hasMore: false },
    isPending: false,
    refresh: () => undefined,
  }),
  useBotRuns: () => ({ data: { runs: [], hasMore: false }, isPending: false }),
}));

vi.mock(import("../../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: () => () => Promise.resolve({ _tag: "Success", value: { id: "bot-1" } } as never),
}));

function mount() {
  return render(
    <BotEditor
      environmentId={"env" as never}
      bot={bot}
      instructions="Do the work."
      revisions={[]}
      revisionsHasMore={false}
      onRevisionsRefresh={() => undefined}
      projects={[{ id: projectId as never, title: "Sample API" }]}
      settings={DEFAULT_UNIFIED_SETTINGS}
      providers={[provider]}
      onSaved={() => undefined}
      onClose={() => undefined}
    />,
    { router: "/settings/bots" },
  );
}

it("shows names instead of account, model, effort, mode and project wire values", async () => {
  await using screen = await mount();
  const shown = (name: string) =>
    screen.getByRole("combobox", { name }).element().textContent ?? "";

  expect(shown("Account")).toContain("Claude");
  expect(shown("Account")).not.toContain("claudeAgent");
  expect(shown("Model")).toContain("Opus 5.5");
  expect(shown("Model")).not.toContain("claude-opus-5-5");
  expect(shown("Effort")).toContain("Medium");
  expect(shown("Effort")).not.toContain("medium");
  expect(shown("Mode of runs you start")).toContain("Auto");
  expect(shown("Mode of runs you start")).not.toContain("auto");
  expect(shown("Default project")).toContain("Sample API");
  expect(shown("Default project")).not.toContain(projectId);
});
