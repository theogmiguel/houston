import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@houston-app/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { QuickComposerView } from "./QuickComposerView";
import type { QuickComposerBotOption, QuickComposerProjectOption } from "./quickComposer.logic";

const settings = vi.hoisted(() => ({ sendShortcut: "enter" as ClientSettings["sendShortcut"] }));

vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector?: (value: ClientSettings) => unknown) => {
    const value = { ...DEFAULT_CLIENT_SETTINGS, sendShortcut: settings.sendShortcut };
    return selector ? selector(value) : value;
  }) as never,
}));

function useSendShortcut(sendShortcut: ClientSettings["sendShortcut"]): Disposable {
  settings.sendShortcut = sendShortcut;
  return {
    [Symbol.dispose]: () => {
      settings.sendShortcut = "enter";
    },
  };
}

const projects: ReadonlyArray<QuickComposerProjectOption> = [
  {
    key: "env:houston",
    environmentId: "env" as QuickComposerProjectOption["environmentId"],
    projectId: "houston" as QuickComposerProjectOption["projectId"],
    title: "Houston",
  },
  {
    key: "env:web",
    environmentId: "env" as QuickComposerProjectOption["environmentId"],
    projectId: "web" as QuickComposerProjectOption["projectId"],
    title: "Web",
  },
  {
    key: "env:other",
    environmentId: "env" as QuickComposerProjectOption["environmentId"],
    projectId: "other" as QuickComposerProjectOption["projectId"],
    title: "Other",
  },
];

const bots: ReadonlyArray<QuickComposerBotOption> = [
  {
    id: "bot-1",
    environmentId: "env" as QuickComposerBotOption["environmentId"],
    name: "Digest writer",
    defaultProjectKey: "env:houston",
    projectKeys: ["env:houston", "env:web"],
    limitedUntil: "2026-12-01T15:45:00.000Z",
  },
];

function screenFor(
  onSubmit: Parameters<typeof QuickComposerView>[0]["onSubmit"],
  composerBots: ReadonlyArray<QuickComposerBotOption> = [],
) {
  const onClose = vi.fn();
  return {
    onClose,
    screen: render(
      <QuickComposerView
        projects={projects}
        bots={composerBots}
        initialProjectKey={projects[0]!.key}
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    ),
  };
}

async function typePrompt(prompt: string) {
  const editor = document.querySelector<HTMLElement>('[data-testid="composer-editor"]');
  expect(editor, "the quick composer renders the shared prompt editor").not.toBeNull();
  await userEvent.click(editor!);
  await userEvent.type(editor!, prompt);
}

it("closes the window when the server accepts the thread", async () => {
  const onSubmit = vi.fn().mockResolvedValue({ ok: true });
  const { screen, onClose } = screenFor(onSubmit);
  await using _mounted = await screen;
  await typePrompt("Fix the flaky test");
  const start = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Start thread",
  );
  expect(start).toBeDefined();
  await act(async () => start!.click());
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Fix the flaky test" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("keeps the text and shows the server's reason when it refuses", async () => {
  const onSubmit = vi.fn().mockResolvedValue({
    ok: false,
    message: "Provider refused the request: credentials rejected.",
  });
  const { screen, onClose } = screenFor(onSubmit);
  await using _mounted = await screen;
  await typePrompt("Fix the flaky test");
  const start = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Start thread",
  );
  expect(start).toBeDefined();
  await act(async () => start!.click());
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("credentials rejected");
  expect(document.querySelector('[data-testid="composer-editor"]')?.textContent).toContain(
    "Fix the flaky test",
  );
});

it("starts the thread on Enter with the default send shortcut", async () => {
  const onSubmit = vi.fn().mockResolvedValue({ ok: true });
  const { screen } = screenFor(onSubmit);
  await using _mounted = await screen;
  await typePrompt("Fix the flaky test");
  await userEvent.keyboard("{Enter}");
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it("keeps Enter as a line break and starts the thread on Ctrl+Enter when the send shortcut is Ctrl+Enter", async () => {
  using _shortcut = useSendShortcut("mod-enter");
  const onSubmit = vi.fn().mockResolvedValue({ ok: true });
  const { screen } = screenFor(onSubmit);
  await using _mounted = await screen;
  await typePrompt("Fix the flaky test");
  await userEvent.keyboard("{Enter}");
  expect(onSubmit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("Ctrl/Cmd+Enter starts the thread");
});

it("shows no Bot picker when the environment has no switched-on bot", async () => {
  const onSubmit = vi.fn().mockResolvedValue({ ok: true });
  const { screen } = screenFor(onSubmit);
  await using mounted = await screen;
  expect(mounted.container.querySelector('[aria-label="Bot"]')).toBeNull();
});

it("picks a bot, narrows Project to its projects and asks it", async () => {
  const onSubmit = vi.fn().mockResolvedValue({ ok: true });
  const { screen } = screenFor(onSubmit, bots);
  await using _mounted = await screen;

  await userEvent.click(page.getByRole("combobox", { name: "Bot" }));
  await userEvent.click(page.getByRole("option", { name: "Digest writer" }));
  await expect
    .element(page.getByRole("combobox", { name: "Project" }))
    .toHaveTextContent("Houston");
  expect(document.body.textContent).toContain("limited until");

  await userEvent.click(page.getByRole("combobox", { name: "Project" }));
  const projectOptions = [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.textContent,
  );
  expect(projectOptions).toContain("Web");
  expect(projectOptions).not.toContain("Other");
  await userEvent.keyboard("{Escape}");

  await typePrompt("Summarise the open pull requests");
  const start = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Start thread",
  );
  await act(async () => start!.click());
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      bot: expect.objectContaining({ id: "bot-1" }),
      project: expect.objectContaining({ projectId: "houston" }),
      prompt: "Summarise the open pull requests",
    }),
  );
});

it("refuses by name when the picked bot disappears, never an ordinary thread", async () => {
  const onSubmit = vi.fn().mockResolvedValue({ ok: true });
  const onClose = vi.fn();
  const ui = (composerBots: ReadonlyArray<QuickComposerBotOption>) => (
    <QuickComposerView
      projects={projects}
      bots={composerBots}
      initialProjectKey={projects[0]!.key}
      onSubmit={onSubmit}
      onClose={onClose}
    />
  );
  const screen = await render(ui(bots));
  await using _mounted = screen;
  await userEvent.click(page.getByRole("combobox", { name: "Bot" }));
  await userEvent.click(page.getByRole("option", { name: "Digest writer" }));
  await typePrompt("Fix the flaky test");

  await screen.rerender(ui([]));
  expect(document.body.textContent).toContain("no longer available");
  const start = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Start thread",
  );
  expect(start).toBeDefined();
  await act(async () => start!.click());
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
