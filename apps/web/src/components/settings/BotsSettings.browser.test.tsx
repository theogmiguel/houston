import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { BotsSettings } from "./BotsSettings";

const mocks = vi.hoisted(() => ({
  botsState: "on" as "on" | "off",
  commandCalls: [] as Array<string>,
  commandArgs: [] as Array<{ readonly label: string; readonly args: ReadonlyArray<unknown> }>,
  revisionsRefresh: 0,
  manyRevisions: false,
}));

const bot = {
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
};

const revisions = [
  {
    n: 2,
    text: "New line",
    sha256: "2".repeat(64),
    acceptedAt: "2026-01-02T00:00:00.000Z",
    acceptedByLabel: "Laptop",
    restoredFrom: null,
  },
  {
    n: 1,
    text: "Old line",
    sha256: "1".repeat(64),
    acceptedAt: "2026-01-01T00:00:00.000Z",
    acceptedByLabel: "Laptop",
    restoredFrom: null,
  },
];

const runs = [
  {
    id: "run-3",
    botId: "bot-1",
    botName: "Digest writer",
    kind: "unattended",
    projectId: "project-api",
    threadId: "bot-run-3",
    revisionN: 2,
    state: "stopped",
    reason: "Labs ▸ Bots was turned off",
    startedAt: "2026-01-03T10:00:00.000Z",
    endedAt: "2026-01-03T10:01:00.000Z",
  },
  {
    id: "run-2",
    botId: "bot-1",
    botName: "Digest writer",
    kind: "asked",
    projectId: "project-api",
    threadId: "bot-run-2",
    revisionN: 2,
    state: "failed",
    reason: "provider refused",
    startedAt: "2026-01-02T10:00:00.000Z",
    endedAt: "2026-01-02T10:01:00.000Z",
  },
  {
    id: "run-1",
    botId: "bot-1",
    botName: "Digest writer",
    kind: "asked",
    projectId: "project-api",
    threadId: null,
    revisionN: 1,
    state: "finished",
    reason: "no result handed back",
    startedAt: "2026-01-01T10:00:00.000Z",
    endedAt: "2026-01-01T10:01:00.000Z",
  },
];

const projects = [
  { id: "project-api", environmentId: "env", title: "API" },
  { id: "project-web", environmentId: "env", title: "Web" },
];

const settings = {
  providerInstances: { "claude-work": { driver: "claudeAgent", config: {} } },
  projectSettingsOverrides: {},
};

vi.mock("./SettingsScopeContext", () => ({
  useSettingsScope: () => ({
    target: { environmentId: "env" },
    connectedEnvironments: [{ environmentId: "env" }],
  }),
  useOptionalSettingsScope: () => null,
}));

vi.mock("../../state/bots", () => ({
  botEnvironment: {
    setEnabled: { label: "setEnabled" },
    save: { label: "save" },
    restoreRevision: { label: "restoreRevision" },
    delete: { label: "delete" },
  },
  useBots: () => ({
    data:
      mocks.botsState === "off"
        ? { state: "off", stopping: 0, bots: [] }
        : { state: "on", stopping: 0, bots: [bot] },
    isPending: false,
    error: null,
  }),
  useBotRevisions: (_environmentId: string, _botId: string, before?: number | null) => {
    if (mocks.manyRevisions) {
      const all = Array.from({ length: 25 }, (_, index) => {
        const n = 25 - index;
        return {
          n,
          text: `Line ${n}`,
          sha256: String(n).repeat(64),
          acceptedAt: "2026-01-02T00:00:00.000Z",
          acceptedByLabel: "Laptop",
          restoredFrom: null,
        };
      });
      const page =
        before === undefined || before === null
          ? all.slice(0, 20)
          : all.filter((revision) => revision.n < before);
      return {
        data: { revisions: page, hasMore: (page.at(-1)?.n ?? 1) > 1 },
        isPending: false,
        refresh: () => {
          mocks.revisionsRefresh += 1;
        },
      };
    }
    return {
      data: { revisions, hasMore: false },
      isPending: false,
      refresh: () => {
        mocks.revisionsRefresh += 1;
      },
    };
  },
  useBotRuns: () => ({ data: { runs, hasMore: false }, isPending: false }),
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand:
    (command: { readonly label: string }) =>
    (...args: ReadonlyArray<unknown>) => {
      mocks.commandCalls.push(command.label);
      mocks.commandArgs.push({ label: command.label, args });
      return Promise.resolve({ _tag: "Success", value: { id: "bot-1" } } as never);
    },
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: () => settings as never,
}));

function mount() {
  mocks.commandCalls = [];
  mocks.commandArgs = [];
  mocks.revisionsRefresh = 0;
  return render(<BotsSettings />, { router: "/settings/bots" });
}

it("shows no bot surface while Labs ▸ Bots is off", async () => {
  mocks.botsState = "off";
  await using screen = await mount();
  mocks.botsState = "on";
  expect(screen.container.textContent).toContain("Bots are off. Turn on Labs ▸ Bots.");
  expect(screen.container.textContent).not.toContain("Digest writer");
});

it("lists a bot, its history, a difference and how its last runs ended", async () => {
  await using screen = await mount();
  expect(screen.container.textContent).toContain("Digest writer");
  expect(screen.container.textContent).toContain("claude-work · opus");

  await userEvent.click(screen.getByRole("button", { name: /Digest writer/ }));
  expect(screen.container.textContent).toContain("Instructions history");
  expect(screen.container.textContent).toContain("Revision 1");
  expect(screen.container.textContent).toContain("Last runs");
  expect(screen.container.textContent).toContain("Finished");
  expect(screen.container.textContent).toContain("Failed");
  expect(screen.container.textContent).toContain("no result handed back");
  expect(screen.container.textContent).toContain("Stopped");
  expect(screen.container.textContent).toContain("Stopped · Labs ▸ Bots was turned off");
  const difference = screen.container.querySelector<HTMLElement>(
    '[aria-label="Instructions difference"]',
  );
  expect(difference?.textContent).toContain("Old line");
  expect(difference?.textContent).toContain("New line");
});

it("saves only after the editor's own check names the missing field", async () => {
  await using screen = await mount();
  await userEvent.click(screen.getByRole("button", { name: /Digest writer/ }));
  const name = screen.getByLabelText("Name");
  await userEvent.clear(name);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.container.querySelector('[role="alert"]')?.textContent).toContain(
    "A bot needs a name.",
  );
  expect(mocks.commandCalls).not.toContain("save");
});

it("restores an earlier revision as a new one", async () => {
  await using screen = await mount();
  await userEvent.click(screen.getByRole("button", { name: /Digest writer/ }));
  await userEvent.click(screen.getByRole("button", { name: "Restore" }));
  expect(mocks.commandCalls).toContain("restoreRevision");
});

it("saves the editor's own payload against the revision it read, then refreshes history", async () => {
  await using screen = await mount();
  await userEvent.click(screen.getByRole("button", { name: /Digest writer/ }));
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(mocks.commandCalls).toContain("save");
  expect(mocks.commandArgs.at(-1)).toEqual({
    label: "save",
    args: [
      {
        environmentId: "env",
        input: expect.objectContaining({
          target: { botId: "bot-1", expectedRevision: 2 },
          name: "Digest writer",
          job: "Writes the digest",
          modelSelection: { instanceId: "claude-work", model: "opus" },
        }),
      },
    ],
  });
  expect(mocks.revisionsRefresh).toBe(1);
});

it("switches a bot off from the list", async () => {
  await using screen = await mount();
  await userEvent.click(screen.getByRole("switch", { name: "Digest writer on" }));
  expect(mocks.commandCalls).toContain("setEnabled");
});

it("loads any two revisions, even older than twenty, and restores the oldest", async () => {
  mocks.manyRevisions = true;
  await using screen = await mount();
  await userEvent.click(screen.getByRole("button", { name: /Digest writer/ }));
  const text = () => screen.container.textContent ?? "";
  expect(text()).toContain("Revision 25");
  expect(text()).not.toContain("Revision 1 ·");

  await userEvent.click(screen.getByRole("button", { name: "Load older revisions" }));
  await vi.waitFor(() => expect(text()).toContain("Revision 1 ·"));

  await userEvent.click(page.getByRole("combobox", { name: "Compare from revision" }));
  await userEvent.click(page.getByRole("option", { name: "Revision 1" }));
  await userEvent.click(page.getByRole("combobox", { name: "Compare with revision" }));
  await userEvent.click(page.getByRole("option", { name: "Revision 24" }));
  const difference = screen.container.querySelector<HTMLElement>(
    '[aria-label="Instructions difference"]',
  );
  expect(difference?.textContent).toContain("Line 1");
  expect(difference?.textContent).toContain("Line 24");

  const oldest = [...screen.container.querySelectorAll("li")].find((item) =>
    item.textContent?.includes("Revision 1 ·"),
  );
  const restore = oldest?.querySelector("button");
  expect(restore).not.toBeNull();
  await act(() => (restore as HTMLElement).click());
  expect(mocks.commandArgs.at(-1)).toMatchObject({
    label: "restoreRevision",
    args: [{ environmentId: "env", input: { botId: "bot-1", n: 1, expectedRevision: 2 } }],
  });
  mocks.manyRevisions = false;
});
