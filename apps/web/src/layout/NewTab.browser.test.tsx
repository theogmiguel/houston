import { createMemoryHistory } from "@tanstack/react-router";
import { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform takes longer than a test step.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../test/loadedLayout";
import { render } from "../../test/render";
import { closeLayoutTabByUser, openLayoutNewTab } from "./layoutActions";
import { selectFocusedTab } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const BOOT_TIMEOUT_MS = 45_000;
const THREADS = [threadWithHistory("open-thread", 1)];
const THREAD_ID = ThreadId.make(THREADS[0]!.id);

async function openApp() {
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
  loadEmptyLayout();
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${THREAD_ID}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  return app;
}

const focused = () => selectFocusedTab(useLayoutStore.getState().layout)!;

const launcherChat = () =>
  document.querySelector<HTMLElement>(`[data-layout-chat-tab="${focused().id}"]`);

async function newTab() {
  openLayoutNewTab();
  await vi.waitFor(() => expect(focused().content.kind).toBe("launcher"));
  await vi.waitFor(
    () => expect(launcherChat()?.querySelector('[data-testid="composer-editor"]')).toBeTruthy(),
    { timeout: 10_000 },
  );
  const content = focused().content;
  return { tabId: focused().id, draftId: content.kind === "launcher" ? content.id : "" };
}

const editor = () => launcherChat()!.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;

const storedDraftText = (draftId: string) =>
  useComposerDraftStore.getState().draftsByThreadKey[draftId]?.prompt ?? "";

const row = (label: string) =>
  [...launcherChat()!.querySelectorAll<HTMLElement>("[data-layout-launcher-row]")].find(
    (candidate) => candidate.textContent?.startsWith(label),
  );

it(
  "shows the composer with its chips and rows, and gives every new tab its own draft",
  async () => {
    using _environment = installFakeEnvironment(THREADS, {
      workspaceFiles: true,
      projectTitle: "only-project",
      scratchWorkspaceRoot: "/workspace/scratch",
    });
    await using _app = await openApp();
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();

    const first = await newTab();
    expect(launcherChat()!.querySelectorAll("[data-layout-launcher-chip]").length).toBeGreaterThan(
      1,
    );
    expect(row("Changes")).toBeTruthy();
    expect(row("Tasks")).toBeTruthy();
    const noProject = [...launcherChat()!.querySelectorAll("[data-layout-launcher-chip]")].find(
      (chip) => chip.textContent === "No project",
    )!;
    expect(noProject.getAttribute("aria-disabled")).toBeNull();
    // The chips name the project; the row under the composer does not repeat it.
    await vi.waitFor(() => expect(launcherChat()!.textContent).toContain("Local checkout"));
    expect(launcherChat()!.textContent!.split("only-project")).toHaveLength(2);
    await userEvent.click(editor());
    await userEvent.keyboard("first tab text");
    await vi.waitFor(() => expect(storedDraftText(first.draftId)).toBe("first tab text"));

    const second = await newTab();
    expect(second.draftId).not.toBe(first.draftId);
    expect(editor().textContent).not.toContain("first tab text");

    // Closing the tab keeps what was typed and offers it back.
    closeLayoutTabByUser(first.tabId);
    await expect.element(page.getByText("Draft closed")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Reopen" }));
    await vi.waitFor(() => expect(focused().content.kind).toBe("chat"));
    await vi.waitFor(() => expect(editor().textContent).toContain("first tab text"));
    // And it is what a reload reads back.
    const persisted = useComposerDraftStore.persist.getOptions().partialize!(
      useComposerDraftStore.getState(),
    ) as unknown as { capturedState: ReturnType<typeof useComposerDraftStore.getState> };
    expect(persisted.capturedState.draftsByThreadKey[first.draftId]?.prompt).toBe("first tab text");
  },
  BOOT_TIMEOUT_MS,
);

it(
  "opens a surface or a page in place of the launcher tab",
  async () => {
    using _environment = installFakeEnvironment(THREADS, { workspaceFiles: true });
    await using _app = await openApp();
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();

    const surface = await newTab();
    await userEvent.click(row("Files")!);
    await vi.waitFor(() => expect(focused().content.kind).toBe("surface"));
    expect(focused().id).not.toBeNull();
    expect(document.querySelector(`[data-layout-chat-tab="${surface.tabId}"]`)).toBeNull();

    const listPage = await newTab();
    await userEvent.click(row("Tasks")!);
    await vi.waitFor(() => expect(focused().content.kind).toBe("tasks"));
    expect(focused().id).toBe(listPage.tabId);
  },
  BOOT_TIMEOUT_MS,
);

it(
  "answers the shortcut a row shows for the thread that row belongs to",
  async () => {
    using _environment = installFakeEnvironment(THREADS, { workspaceFiles: true });
    await using _app = await openApp();
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();

    const tab = await newTab();
    await vi.waitFor(() => expect(row("Changes")?.textContent).toContain("Ctrl+D"));
    await userEvent.click(editor());
    await userEvent.keyboard("{Control>}d{/Control}");

    await vi.waitFor(() =>
      expect(focused().content).toMatchObject({
        kind: "surface",
        threadRef: { threadId: THREAD_ID },
      }),
    );
    expect(document.querySelector(`[data-layout-chat-tab="${tab.tabId}"]`)).toBeNull();
  },
  BOOT_TIMEOUT_MS,
);

it(
  "turns the launcher tab into the chat when its message is sent",
  async () => {
    using _environment = installFakeEnvironment(THREADS, { workspaceFiles: true });
    await using _app = await openApp();
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();

    const tab = await newTab();
    const surfaceOfChat = launcherChat();
    await userEvent.click(editor());
    await userEvent.keyboard("ship it");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => expect(focused().content.kind).toBe("chat"));
    expect(focused().id).toBe(tab.tabId);
    expect(focused().content).toEqual({
      kind: "chat",
      target: { kind: "draft", draftId: tab.draftId },
    });
    // The same element: nothing remounted around the composer.
    expect(launcherChat()).toBe(surfaceOfChat);
  },
  BOOT_TIMEOUT_MS,
);

it(
  "leaves no draft behind for a new tab nobody touched",
  async () => {
    using _environment = installFakeEnvironment(THREADS, { workspaceFiles: true });
    await using _app = await openApp();
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();

    const tab = await newTab();
    closeLayoutTabByUser(tab.tabId);
    expect(page.getByText("Draft closed").query()).toBeNull();
    // The next new tab forgets the empty draft of the closed one.
    await newTab();

    await vi.waitFor(() =>
      expect(
        Object.values(
          useComposerDraftStore.getState().logicalProjectDraftThreadKeyByLogicalProjectKey,
        ),
      ).not.toContain(tab.draftId),
    );
    expect(useComposerDraftStore.getState().draftThreadsByThreadKey[tab.draftId]).toBeUndefined();
  },
  BOOT_TIMEOUT_MS,
);
