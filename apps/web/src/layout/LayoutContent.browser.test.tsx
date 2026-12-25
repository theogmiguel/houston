import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { selectActiveRightPanel, useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  withPendingChanges,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { useClosedViewStore } from "../closedViewStore";
import { openThreadInLayout } from "../threads/openThreadInLayout";
import { closeLayoutTabByUser } from "./layoutActions";
import { buildLayout } from "./layoutFixtures";
import { countLayoutTabs, selectFocusedTab, type LayoutState } from "./layoutModel";
import { useLayoutStore } from "./layoutStore";
import { setThreadMemberships } from "./threadMembership";

// The socket is the only fake layer: the client runtime hands every connection the in-process session.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
type FakeDriver = import("../../test/fakeEnvironment").FakeDriver;

// The fake server leaves most requests unanswered, which would raise the slow-request toast.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// A new draft reads the project's defaults file, which the fake server never answers.
vi.mock(import("../lib/houstonProjectFileDefaults"), async (original) => ({
  ...(await original()),
  readHoustonProjectFile: async () => null,
}));

/** A thread whose last turn changed one file. */
function threadWithChanges(name: string): FakeThread {
  const thread = withPendingChanges(threadWithHistory(name, 1), [
    { path: "src/App.tsx", additions: 3, deletions: 1 },
  ]);
  const messages = thread.items.flatMap((item) =>
    item.type === "assistant_message"
      ? [
          {
            id: item.messageId,
            threadId: thread.id,
            runId: item.runId,
            nodeId: null,
            role: "assistant" as const,
            text: item.text,
            attachments: [],
            streaming: false,
            createdBy: "agent" as const,
            creationSource: "provider" as const,
            createdAt: item.updatedAt,
            updatedAt: item.updatedAt,
          },
        ]
      : [],
  );
  return { ...thread, messages };
}
const THREADS = [
  ...["thread-a", "thread-b", "thread-c"].map((name) => threadWithHistory(name, 2)),
  threadWithChanges("thread-changes"),
];
installFakeEnvironment(THREADS);
await page.viewport(1400, 900);
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

/** `buildLayout`'s tabs, pointed at the fake environment's threads. */
function layoutOf(shape: string[][][][]): LayoutState {
  const layout = buildLayout(shape);
  return {
    ...layout,
    workspaces: layout.workspaces.map((workspace) => ({
      ...workspace,
      columns: workspace.columns.map((column) => ({
        ...column,
        panes: column.panes.map((pane) => ({
          ...pane,
          tabs: pane.tabs.map((tab) => ({
            ...tab,
            content: {
              kind: "chat" as const,
              target: {
                kind: "server" as const,
                threadRef: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(tab.id)),
              },
            },
          })),
        })),
      })),
    })),
  };
}

const focusedTabId = () => selectFocusedTab(useLayoutStore.getState().layout)?.id ?? null;
const tabCount = () => countLayoutTabs(useLayoutStore.getState().layout);

async function bootAt(path: string, shape: string[][][][] = [[]]) {
  useLayoutStore.getState().reset();
  const layout = layoutOf(shape);
  useLayoutStore.getState().setLayoutFromServer(layout);
  // The server has placed every thread in the layout's first workspace.
  setThreadMemberships(
    THREADS.map((thread) => ({
      environmentId: ENVIRONMENT_ID,
      threadId: thread.id,
      workspaceId: layout.workspaces[0]!.id,
      parentThreadId: null,
      railPosition: null,
    })),
    true,
  );
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return {
    screen,
    router,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      setThreadMemberships([], false);
      useLayoutStore.getState().reset();
    },
  };
}

// Boots the whole app; on a loaded machine that has exceeded the default 15 s budget.
const APP_BOOT_TEST_TIMEOUT_MS = 45_000;

const threadPath = (name: string) => `/${ENVIRONMENT_ID}/${name}`;

it(
  "a chat tab draws no header row; its branch and details toggle end the pane's tab bar",
  async () => {
    await using app = await bootAt(threadPath("thread-a"));
    const bar = () =>
      app.screen.container.querySelector("[data-layout-tab-bar] [data-layout-bar-actions]");
    await vi.waitFor(() => {
      expect(bar()?.querySelector('[aria-label="Toggle thread details panel"]')).not.toBeNull();
    });
    expect(
      app.screen.container.querySelector("[data-layout-chat-tab] [data-chat-header]"),
    ).toBeNull();
    expect([...bar()!.querySelectorAll("button")].map((button) => button.ariaLabel)).toEqual([
      expect.stringMatching(/^Branch .+: show thread details$/u),
      "Toggle thread details panel",
    ]);
    expect(app.screen.container.querySelector('[aria-label="Toggle right panel"]')).toBeNull();
    expect(app.screen.container.querySelector('[aria-label="Toggle terminal drawer"]')).toBeNull();
    expect(selectFocusedTab(useLayoutStore.getState().layout)?.content.kind).toBe("chat");
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a chat tab lists the files a turn changed under its answer and opens their diff",
  async () => {
    await using app = await bootAt(threadPath("thread-changes"));
    const link = page.getByRole("button", { name: /^Open diff for .*src\/App\.tsx$/u });
    await expect.element(link).toBeVisible();
    await link.click();
    await vi.waitFor(() => {
      expect(
        selectActiveRightPanel(
          useRightPanelStore.getState().byThreadKey,
          scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("thread-changes")),
        ),
      ).toBe("diff");
    });
    expect(app.router.state.location.pathname).toContain("thread-changes");
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a pull requests tab draws no floating details toggle over its header",
  async () => {
    await using app = await bootAt(threadPath("thread-a"));
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector("[data-layout-tab-add]")).not.toBeNull();
    });
    await app.router.navigate({ to: "/pull-requests", search: {} as never });
    await vi.waitFor(() => {
      expect(
        app.screen.container.querySelector('[data-layout-page-tab="pull-requests"]'),
      ).not.toBeNull();
      expect(
        app.screen.container.querySelector('[data-layout-page-tab="pull-requests"] h1'),
      ).not.toBeNull();
    });
    const page = app.screen.container.querySelector('[data-layout-page-tab="pull-requests"]')!;
    expect(page.querySelector("[data-workspace-titlebar-controls]")).toBeNull();
    expect(page.querySelector('[aria-label="Toggle right panel"]')).toBeNull();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a tasks route opens a Tasks tab in the layout instead of replacing the window",
  async () => {
    await using app = await bootAt(threadPath("thread-a"));
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector("[data-layout-tab-add]")).not.toBeNull();
    });
    await app.router.navigate({ to: "/tasks", search: {} as never });
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector('[data-layout-page-tab="tasks"]')).not.toBeNull();
    });
    expect(selectFocusedTab(useLayoutStore.getState().layout)?.content.kind).toBe("tasks");
    expect(app.screen.container.querySelector("[data-layout-chat-tab]")).not.toBeNull();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "an issues route opens an Issues tab in the layout instead of replacing the window",
  async () => {
    await using app = await bootAt(threadPath("thread-a"));
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector("[data-layout-tab-add]")).not.toBeNull();
    });
    await app.router.navigate({ to: "/issues", search: {} as never });
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector('[data-layout-page-tab="issues"]')).not.toBeNull();
    });
    expect(selectFocusedTab(useLayoutStore.getState().layout)?.content.kind).toBe("issues");
    expect(app.screen.container.querySelector("[data-layout-chat-tab]")).not.toBeNull();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

const rowStartingWith = (container: Element, label: string) =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-layout-launcher-row]")).find((row) =>
    row.textContent?.startsWith(label),
  );

it(
  "the launcher opens the thread's surface as a tab beside the chat",
  async () => {
    await using app = await bootAt(threadPath("thread-a"));
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector("[data-layout-tab-add]")).not.toBeNull();
    });
    app.screen.container.querySelector<HTMLButtonElement>("[data-layout-tab-add]")!.click();
    await vi.waitFor(() => {
      expect(rowStartingWith(app.screen.container, "Changes")).toBeDefined();
    });
    rowStartingWith(app.screen.container, "Changes")!.click();
    await vi.waitFor(() => {
      expect(app.screen.container.querySelector("[data-layout-surface-tab]")).not.toBeNull();
    });
    expect(app.screen.container.querySelector("[data-layout-chat-tab]")).not.toBeNull();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "the launcher of an empty workspace turns into a draft tab when its message is sent",
  async () => {
    await using app = await bootAt("/");
    const editor = await vi.waitFor(() => {
      const found = app.screen.container.querySelector<HTMLElement>(
        '[data-new-tab-launcher] [data-testid="composer-editor"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    await userEvent.click(editor);
    await userEvent.keyboard("ship it{Enter}");
    await vi.waitFor(() => {
      expect(app.router.state.location.pathname).toMatch(/^\/draft\//);
      expect(app.screen.container.querySelector("[data-layout-chat-tab]")).not.toBeNull();
    });
    const focused = selectFocusedTab(useLayoutStore.getState().layout);
    expect(focused?.content).toMatchObject({ kind: "chat", target: { kind: "draft" } });
    expect(tabCount()).toBe(1);
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "opening a thread focuses the tab that already shows it, and opens one that is not shown",
  async () => {
    await using app = await bootAt(threadPath("thread-a"), [[[["thread-a", "thread-b"]]]]);
    await vi.waitFor(() => expect(focusedTabId()).toBe("thread-a"));

    const open = (name: string) =>
      openThreadInLayout(
        {
          navigate: (options) => app.router.navigate(options),
          pathname: () => app.router.state.location.pathname,
        },
        scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name)),
      );
    await open("thread-b");
    await vi.waitFor(() => expect(focusedTabId()).toBe("thread-b"));
    expect(tabCount()).toBe(2);
    expect(app.router.state.location.pathname).toBe(threadPath("thread-b"));

    await open("thread-c");
    await vi.waitFor(() => {
      expect(app.router.state.location.pathname).toBe(threadPath("thread-c"));
      expect(selectFocusedTab(useLayoutStore.getState().layout)?.content).toMatchObject({
        kind: "chat",
        target: { threadRef: { threadId: "thread-c" } },
      });
    });
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a related thread takes over its opener's tab, and the same tab returns to the opener",
  async () => {
    await using app = await bootAt(threadPath("thread-a"), [[[["thread-a", "thread-c"]]]]);
    await vi.waitFor(() => expect(focusedTabId()).toBe("thread-a"));
    const tabId = focusedTabId()!;
    const open = (from: string, to: string) =>
      openThreadInLayout(
        {
          navigate: (options) => app.router.navigate(options),
          pathname: () => app.router.state.location.pathname,
        },
        scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(to)),
        { from: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(from)) },
      );
    const tabLabel = () =>
      app.screen.container.querySelector(`[data-layout-pane-tab="${tabId}"]`)?.textContent ?? "";

    await open("thread-a", "thread-b");
    await vi.waitFor(() => {
      expect(app.router.state.location.pathname).toBe(threadPath("thread-b"));
      expect(tabLabel()).toContain("Thread thread-b");
    });
    expect(focusedTabId()).toBe(tabId);
    expect(tabCount()).toBe(2);

    await open("thread-b", "thread-a");
    await vi.waitFor(() => {
      expect(app.router.state.location.pathname).toBe(threadPath("thread-a"));
      expect(tabLabel()).toContain("Thread thread-a");
    });
    expect(focusedTabId()).toBe(tabId);
    expect(tabCount()).toBe(2);

    closeLayoutTabByUser(tabId);
    expect(useClosedViewStore.getState().entries[0]).toMatchObject({
      kind: "chat",
      threadRef: { environmentId: ENVIRONMENT_ID, threadId: "thread-a" },
    });
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a sidebar row opens its thread in the layout without a grid holding it",
  async () => {
    await using app = await bootAt("/");
    const row = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        `[data-sidebar-row="${ENVIRONMENT_ID}:thread-b"]`,
      );
      expect(found).not.toBeNull();
      return found!;
    });
    row.click();
    await vi.waitFor(() => {
      expect(app.router.state.location.pathname).toBe(threadPath("thread-b"));
      expect(selectFocusedTab(useLayoutStore.getState().layout)?.content).toMatchObject({
        kind: "chat",
        target: { threadRef: { threadId: "thread-b" } },
      });
    });
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);

it(
  "a grid link focuses the workspace with the grid's id and leaves the retired route",
  async () => {
    await using app = await bootAt("/grid/w1", [[[["thread-a"]]], [[["thread-b"]]]]);
    await vi.waitFor(() => {
      expect(useLayoutStore.getState().layout.focusedWorkspaceId).toBe("w1");
      expect(app.router.state.location.pathname).not.toMatch(/^\/grid\//);
    });
    await vi.waitFor(() => expect(focusedTabId()).toBe("thread-b"));
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);
