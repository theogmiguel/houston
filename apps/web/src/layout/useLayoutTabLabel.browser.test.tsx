import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { ProviderDriverKind, ProviderInstanceId } from "@houston-app/contracts";

import { render } from "../../test/render";
import type { SidebarProviderEntry } from "../components/sidebar/SidebarProviderStack";
import { DraftId as DraftIdValue, useComposerDraftStore } from "../composerDraftStore";
import type { LayoutTab } from "./layoutModel";
import { chatBarIcon, ChatTabIcon, useLayoutTabLabel } from "./useLayoutTabLabel";
import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { applyPreviewServerSnapshot, resetPreviewStateForTests } from "../previewStateStore";
import { useRightPanelStore } from "../rightPanelStore";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () =>
    [
      { environmentId: "env-1", id: "p-notes", title: "notes-app", archivedAt: null },
      {
        environmentId: "env-1",
        id: "p-scratch",
        title: "No project",
        archivedAt: null,
        isScratch: true,
      },
    ] as never,
}));

function Icons({ tabs }: { readonly tabs: readonly LayoutTab[] }) {
  const labelOf = useLayoutTabLabel();
  return (
    <div>
      {tabs.map((tab) => (
        <span key={tab.id} data-tab={tab.id}>
          {labelOf(tab).icon}
        </span>
      ))}
    </div>
  );
}

const pageTab = (kind: "pull-requests" | "tasks"): LayoutTab => ({
  id: kind,
  content: { kind },
});

describe("page tab icons", () => {
  it("gives Pull requests and Tasks each their own icon", async () => {
    await using screen = await render(
      <Icons tabs={[pageTab("pull-requests"), pageTab("tasks")]} />,
    );
    const iconOf = (id: string) =>
      screen.container.querySelector(`[data-tab="${id}"] svg`)?.getAttribute("class") ?? "";
    const icons = ["pull-requests", "tasks"].map(iconOf);
    expect(new Set(icons).size, `icon classes: ${icons.join(" | ")}`).toBe(2);
    expect(iconOf("pull-requests")).toContain("pull-request");
  });
});

describe("chat tab icon", () => {
  const shell = {
    id: "t1",
    environmentId: "env-1",
    runtime: null,
    latestRun: { runId: "run-1" },
    modelSelection: { instanceId: "claude", model: "claude-test" },
    providerInstanceHistory: [],
  } as unknown as EnvironmentThreadShell;
  const claude = {
    instanceId: ProviderInstanceId.make("claude"),
    driverKind: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    displayName: "Claude",
    accentColor: undefined,
    acpRegistryAgentId: undefined,
    acpRegistryIconUrl: undefined,
    models: [],
  } as unknown as SidebarProviderEntry;

  it("shows the provider mark of a thread that has run", async () => {
    await using screen = await render(
      <ChatTabIcon shell={shell} providerEntries={new Map([["claude", claude]])} />,
    );
    const icon = screen.container.querySelector<HTMLElement>("[data-chat-tab-icon]")!;
    expect(icon.querySelector('[data-provider-mark][aria-label="Claude"]')).not.toBeNull();
    const folder = icon.querySelector<SVGElement>("svg.lucide-square-pen")!;
    expect(getComputedStyle(folder).display).toBe("none");
  });

  it("shows the new-thread glyph for a draft, a thread that has not run and an unknown provider", async () => {
    const unsent = { ...shell, latestRun: null } as EnvironmentThreadShell;
    for (const [value, entries] of [
      [null, new Map([["claude", claude]])],
      [unsent, new Map([["claude", claude]])],
      [shell, new Map<string, SidebarProviderEntry>()],
    ] as const) {
      await using screen = await render(<ChatTabIcon shell={value} providerEntries={entries} />);
      const icon = screen.container.querySelector<HTMLElement>("[data-chat-tab-icon]")!;
      expect(icon.querySelector("[data-provider-mark]")).toBeNull();
      const folder = icon.querySelector<SVGElement>("svg.lucide-square-pen")!;
      expect(getComputedStyle(folder).display).not.toBe("none");
    }
  });
});

describe("chat tab mark in the bar", () => {
  const bar = (fields: Record<string, unknown>) => {
    const thread = {
      id: "t-bar",
      environmentId: "env-1",
      title: "Thread",
      runtime: null,
      latestRun: null,
      pendingSubagentRequest: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...fields,
    } as unknown as EnvironmentThreadShell;
    return chatBarIcon(thread, "2026-12-22T12:00:00.000Z");
  };

  it("carries the state by name while the thread needs something", async () => {
    await using screen = await render(<>{bar({ hasPendingApprovals: true })}</>);
    expect(screen.container.querySelector('[role="img"][aria-label="Approval"]')).not.toBeNull();
  });

  it("carries nothing for an idle thread or a chat without one", () => {
    expect(bar({})).toBeNull();
    expect(chatBarIcon(null, "2026-12-22T12:00:00.000Z")).toBeNull();
  });
});

describe("chat tab title", () => {
  const draftSession = (projectId: string, threadId: string) =>
    ({
      environmentId: "env-1",
      projectId,
      threadId,
      logicalProjectKey: `env-1:${projectId}`,
      createdAt: "2026-11-19T00:00:00.000Z",
      runtimeMode: "default",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      envMode: "local",
      startFromOrigin: false,
    }) as never;
  const draftTab = (draftId: string): LayoutTab => ({
    id: `chat:${draftId}`,
    content: { kind: "chat", target: { kind: "draft", draftId: DraftIdValue.make(draftId) } },
  });
  function Labels({ tabs }: { readonly tabs: readonly LayoutTab[] }) {
    const labelOf = useLayoutTabLabel();
    return (
      <div>
        {tabs.map((tab) => {
          const label = labelOf(tab);
          return (
            <span key={tab.id} data-title={tab.id} data-tooltip={label.tooltip ?? ""}>
              {label.title}
            </span>
          );
        })}
      </div>
    );
  }

  it("names the draft's project in the tab and its tooltip", async () => {
    using _restore = {
      [Symbol.dispose]: () => useComposerDraftStore.setState({ draftThreadsByThreadKey: {} }),
    };
    useComposerDraftStore.setState({
      draftThreadsByThreadKey: { "draft-notes": draftSession("p-notes", "thread-notes") },
    });
    await using screen = await render(<Labels tabs={[draftTab("draft-notes")]} />);
    const title = screen.container.querySelector<HTMLElement>('[data-title="chat:draft-notes"]')!;
    expect(title.textContent).toBe("New thread · notes-app");
    expect(title.dataset.tooltip).toBe("New thread · notes-app");
  });

  it("keeps a scratch draft's tab titled New thread", async () => {
    using _restore = {
      [Symbol.dispose]: () => useComposerDraftStore.setState({ draftThreadsByThreadKey: {} }),
    };
    useComposerDraftStore.setState({
      draftThreadsByThreadKey: { "draft-scratch": draftSession("p-scratch", "thread-scratch") },
    });
    await using screen = await render(<Labels tabs={[draftTab("draft-scratch")]} />);
    const title = screen.container.querySelector<HTMLElement>('[data-title="chat:draft-scratch"]')!;
    expect(title.textContent).toBe("New thread");
    expect(title.dataset.tooltip).toBe("");
  });
});

describe("browser tab title", () => {
  it("names the page the browser shows, not just Browser", async () => {
    const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-checkout"));
    using _restore = {
      [Symbol.dispose]: () => {
        useRightPanelStore.getState().removeThread(threadRef);
        resetPreviewStateForTests();
      },
    };
    useRightPanelStore.getState().openBrowser(threadRef, "tab-1");
    const tab: LayoutTab = {
      id: "browser-tab",
      content: { kind: "surface", threadRef, surfaceId: "browser:tab-1" },
    };
    function Title() {
      return <span data-title="">{useLayoutTabLabel()(tab).title}</span>;
    }
    await using screen = await render(
      <AppAtomRegistryProvider>
        <Title />
      </AppAtomRegistryProvider>,
    );
    const title = screen.container.querySelector<HTMLElement>("[data-title]")!;
    expect(title.textContent).toBe("Browser");

    applyPreviewServerSnapshot(threadRef, {
      tabId: "tab-1",
      updatedAt: "2026-12-13T00:00:00.000Z",
      navStatus: {
        _tag: "Success",
        url: "http://localhost:5790/checkout",
        title: "Checkout · Acme",
      },
    } as never);

    await vi.waitFor(() => expect(title.textContent).toBe("Checkout · Acme"));
  });
});

describe("tool tab icons", () => {
  const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-tools"));
  const surfaceTab = (surfaceId: string): LayoutTab => ({
    id: surfaceId,
    content: { kind: "surface", threadRef, surfaceId },
  });

  it("draws pull request, linked pull requests and side chat tabs with their own icons", async () => {
    using _restore = {
      [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(threadRef),
    };
    const panel = useRightPanelStore.getState();
    panel.openPullRequest(threadRef, {
      projectId: "p-notes",
      repository: "acme/notes",
      number: 7,
    });
    panel.open(threadRef, "pull-requests");
    panel.openSideChat(threadRef, ThreadId.make("thread-side"));
    const tabs = useRightPanelStore
      .getState()
      .byThreadKey[scopedThreadKey(threadRef)]!.surfaces.map((surface) => surfaceTab(surface.id));
    expect(tabs).toHaveLength(3);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <Icons tabs={tabs} />
      </AppAtomRegistryProvider>,
    );
    const classes = tabs.map(
      (tab) =>
        screen.container.querySelector(`[data-tab="${tab.id}"] svg`)?.getAttribute("class") ?? "",
    );
    expect(classes[0]).toContain("pull-request");
    expect(classes[1]).toContain("pull-request");
    expect(classes[2]).toContain("messages-square");
    for (const name of classes) expect(name).not.toContain("square-dashed");
  });
});
