import { flushSync } from "react-dom";
import { AudioPreview } from "../files/AudioPreview";
import { page, userEvent } from "vite-plus/test/browser";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@houston-app/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  StrictMode,
  type ComponentProps,
  type ReactElement,
  useSyncExternalStore,
} from "react";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, type ToolCallVisibility } from "@houston-app/contracts/settings";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";

import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { TimelineChangesRow } from "./TimelineChangesRow";
import { MessagesTimeline } from "./MessagesTimeline";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  type PendingApproval,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import { remarkThoughtPreview } from "./TimelineWorkEntryRow.logic";
import { parseMarkdownWithMath } from "@houston-app/shared/markdownMath";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { toastManager } from "../ui/toast";
import { ComposerFailureProvider } from "./composerFailure";
import type { CitedHistory } from "./citationProcedure";
import type { TimelineNavigation, TimelineViewport } from "./timelineViewport";
import { rememberTimelinePosition } from "./timelineScrollAnchoring";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@houston-app/shared/composerContextClipboard";
import { serializeAssistantCitation } from "@houston-app/shared/assistantCitations";
import { collectComposerContextReferences } from "@houston-app/shared/composerContextReferences";
import type { ThreadStatusPill } from "../Sidebar.logic";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found",
  data: null as unknown,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const audioAsset = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const asset = {
    url: "",
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    publish: (url: string) => {
      asset.url = url;
      for (const listener of listeners) listener();
    },
  };
  return asset;
});
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) => {
      const url = useSyncExternalStore(audioAsset.subscribe, () => audioAsset.url);
      const state = actual.useAssetUrlState(...args);
      if (url === "resolving") return { _tag: "Loading" };
      return url ? { _tag: "Success", url } : state;
    }) as typeof actual.useAssetUrlState,
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenTurnDiff: () => {},
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(
  element: ReactElement,
  {
    width = 900,
    pane = false,
    ...options
  }: { router?: false; width?: number; pane?: boolean } = {},
) {
  const container = document.createElement("div");
  if (pane) container.setAttribute("data-layout-pane-id", "pane-1");
  container.style.cssText = `height: 1200px; width: ${width}px; display: flex; flex-direction: column;`;
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function renderTimeline(
  entries: ReadonlyArray<Entry>,
  props: Partial<TimelineProps> = {},
  options: { width?: number; pane?: boolean } = {},
) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
    options,
  );
}

/** A capture viewport (1440x900 by default) for one test, restoring the previous size on dispose. */
async function desktopViewport(width = 1440, height = 900): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function setup({ scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }> } = {}) {
  environmentQuery.data = { tasks: scheduledTasks };
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

describe("MessagesTimeline opening", () => {
  const TALL_IMAGE = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1200"><rect width="600" height="1200"/></svg>',
  )}`;

  async function advanceToOpeningScroll(viewport: HTMLElement) {
    for (let frame = 0; frame < 30 && viewport.scrollTop === 0; frame++) {
      await act(() => vi.advanceTimersByTimeAsync(16));
    }
    expect(viewport.scrollTop).toBeGreaterThan(0);
  }

  const distanceFromEnd = (viewport: HTMLElement) =>
    viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;

  const isShown = (element: Element | null) =>
    element?.checkVisibility({ opacityProperty: true }) === true;

  // Resolves once the browser has delivered resize observations, the list's among them. Fake
  // timers do not drive rendering, so without it the list may not know a row grew.
  const sizesObserved = (element: Element) =>
    new Promise<void>((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(element);
    });

  // Thirty replies, the last one ending in `ending`, opened at its end above a composer.
  async function openThread(ending = "") {
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    const screen = await render(
      <MessagesTimeline
        {...props}
        contentInsetEndAdjustment={120}
        timelineEntries={Array.from({ length: 30 }, (_, index) =>
          message(
            `${`Context ${index}\n\n`.repeat(8)}${index === 29 ? ending : ""}`,
            { role: "assistant" },
            `opening-${index}`,
          ),
        )}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    const lastRow = () => screen.container.querySelector('[data-message-id="opening-29"]');
    return Object.assign(screen, { viewport, lastRow });
  }

  it("shows a thread opened at its end right after its scroll, clear of the composer", async () => {
    await using _viewport = await desktopViewport();
    using _timers = fakeTimers();
    await using screen = await openThread();
    const { viewport, lastRow } = screen;

    await advanceToOpeningScroll(viewport);
    // Three frames, well inside the 100 ms the list otherwise waits after its scroll.
    await act(() => vi.advanceTimersByTimeAsync(48));

    expect(isShown(lastRow())).toBe(true);
    expect(distanceFromEnd(viewport)).toBeLessThan(1);
    expect(lastRow()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      viewport.getBoundingClientRect().bottom - 120,
    );
  });

  // Short replies opened at their end while the thread syncs, one long answer still to arrive. Follow
  // lets go as ChatView's does, and each update lands before the browser can draw a frame, as on a
  // busy machine.
  async function openBeforeLongAnswer() {
    const props = baseProps();
    const reply = (id: number, text: string) =>
      message(text, { role: "assistant" }, `catching-up-${id}`);
    const cached = Array.from({ length: 12 }, (_, id) => reply(id, "Ready."));
    const answer = reply(12, "A paragraph of the long answer.\n\n".repeat(80));
    const navigations: TimelineNavigation[] = [];
    let state = { inset: 151, entries: cached, following: true, syncing: true };
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    };
    const update = (next: Partial<typeof state>) => {
      state = { ...state, ...next };
      flushSync(() => listeners.forEach((listener) => listener()));
    };
    const attach = (viewport: TimelineViewport) =>
      viewport.subscribe((navigation) => {
        navigations.push(navigation);
        update({ following: false });
      });
    function CatchingUp() {
      const { inset, entries, following, syncing } = useSyncExternalStore(subscribe, () => state);
      return (
        <MessagesTimeline
          {...props}
          contentInsetEndAdjustment={inset}
          timelineEntries={entries}
          liveFollowEnabled={following}
          syncing={syncing}
          onViewportAttach={attach}
        />
      );
    }
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    const screen = await render(<CatchingUp />, { container });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const row = (id: number) =>
      screen.container.querySelector(`[data-message-id="catching-up-${id}"]`);
    await advanceToOpeningScroll(viewport);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(isShown(row(11))).toBe(true);
    return Object.assign(screen, {
      viewport,
      navigations,
      update,
      row,
      withAnswer: [...cached, answer],
      settle: async () => {
        // The browser reports its own scrolls in the frame that delivers the sizes.
        await act(() => sizesObserved(viewport));
        await act(() => vi.advanceTimersByTimeAsync(1000));
        expect(viewport.scrollHeight).toBeGreaterThan(3 * viewport.clientHeight);
      },
    });
  }

  it("ends at a long answer that arrives as the composer shrinks", async () => {
    await using _viewport = await desktopViewport();
    using _timers = fakeTimers();
    await using screen = await openBeforeLongAnswer();
    const { viewport, update } = screen;
    const opened = viewport.scrollTop;

    // The browser moves the scroll up with the shrinking composer, and says so only once the
    // answer has made the content taller.
    update({ inset: 117, syncing: false });
    expect(viewport.scrollTop).toBeLessThan(opened);
    update({ entries: screen.withAnswer });

    await screen.settle();
    expect(screen.navigations).toEqual([]);
    expect(distanceFromEnd(viewport)).toBeLessThan(1);
  });

  it("stays with a reader who scrolls up as a long answer arrives", async () => {
    await using _viewport = await desktopViewport();
    using _timers = fakeTimers();
    await using screen = await openBeforeLongAnswer();
    const { viewport, update, row } = screen;

    update({ syncing: false, entries: screen.withAnswer });
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
    viewport.scrollTop -= 100;
    const { top } = row(11)!.getBoundingClientRect();

    await screen.settle();
    expect(screen.navigations[0]).toEqual({ source: "wheel", direction: "up" });
    expect(Math.abs(row(11)!.getBoundingClientRect().top - top)).toBeLessThan(2);
  });

  it("lets a reader leave in one jump while the reply grows", async () => {
    await using _viewport = await desktopViewport();
    using _timers = fakeTimers();
    await using screen = await openBeforeLongAnswer();
    const { viewport, update, row } = screen;
    update({ syncing: false });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    screen.navigations.length = 0;

    // Moving focus to an earlier link scrolls with no wheel, touch or key event of ours, and rows
    // can arrive before the browser reports it.
    viewport.scrollTop -= 300;
    const { top } = row(5)!.getBoundingClientRect();
    update({ entries: screen.withAnswer });

    await screen.settle();
    expect(screen.navigations).toEqual([{ source: "scroll" }]);
    expect(Math.abs(row(5)!.getBoundingClientRect().top - top)).toBeLessThan(2);
  });

  it("holds a thread ending in an image until the image has its size", async () => {
    onTestFinished(() => void (audioAsset.url = ""));
    audioAsset.url = "resolving";
    await using _viewport = await desktopViewport();
    using _timers = fakeTimers();
    await using screen = await openThread("![Tall](/tmp/tall.png)");
    const { viewport, lastRow } = screen;

    await advanceToOpeningScroll(viewport);
    await act(() => vi.advanceTimersByTimeAsync(48));
    expect(isShown(lastRow())).toBe(false);

    await act(async () => audioAsset.publish(TALL_IMAGE));
    const image = lastRow()!.querySelector("img")!;
    if (!image.complete) {
      await act(() => new Promise((resolve) => image.addEventListener("load", resolve)));
    }
    await act(() => sizesObserved(lastRow()!));
    for (let step = 0; step < 40 && !isShown(lastRow()); step++) {
      await act(() => vi.advanceTimersByTimeAsync(4));
    }

    expect(isShown(lastRow())).toBe(true);
    expect(lastRow()!.querySelector("img")!.getBoundingClientRect().height).toBe(480);
    expect(distanceFromEnd(viewport)).toBeLessThan(1);
  });

  it("does not wait for an image that is already loaded", async () => {
    onTestFinished(() => void (audioAsset.url = ""));
    const cached = new Image();
    cached.src = TALL_IMAGE;
    await cached.decode();
    audioAsset.url = TALL_IMAGE;
    await using _viewport = await desktopViewport();
    using _timers = fakeTimers();
    await using screen = await openThread("![Tall](/tmp/tall.png)");
    const { viewport, lastRow } = screen;

    await advanceToOpeningScroll(viewport);
    await act(() => vi.advanceTimersByTimeAsync(48));

    expect(isShown(lastRow())).toBe(true);
    expect(lastRow()!.querySelector("img")!.getBoundingClientRect().height).toBe(480);
    expect(distanceFromEnd(viewport)).toBeLessThan(1);
  });

  // A lazy image nothing displays never loads, so it stays unfinished for as long as the test runs.
  // Its address is one no other test loads, or the browser would have it ready.
  const unfinished = {
    src: `${TALL_IMAGE}%3C!--unfinished--%3E`,
    loading: "lazy",
    style: { display: "none" },
  } as const;
  it.each([
    {
      content: "a row marked as waiting for its size",
      node: <i data-size-pending="" />,
      waits: true,
    },
    { content: "an unfinished image", node: <img alt="" {...unfinished} />, waits: true },
    {
      content: "an unfinished image in a box CSS fixes",
      node: <img alt="" data-fixed-box="" {...unfinished} />,
      waits: false,
    },
  ])("waits at most 100 ms after the opening scroll for $content", async ({ node, waits }) => {
    using _timers = fakeTimers();
    const listRef = createRef<LegendListRef | null>();
    await using screen = await render(
      <LegendList
        ref={listRef}
        style={{ height: 600, width: 400 }}
        data={Array.from({ length: 30 }, (_, index) => index)}
        keyExtractor={String}
        initialScrollAtEnd
        // A footer puts the opening scroll's target past the end, as the timeline's does, so the
        // scroll never reads as arrived and only the list's own wait ends it.
        ListFooterComponent={<div style={{ height: 120 }} />}
        renderItem={({ item }) => (
          <div data-row={item} style={{ height: 100 }}>
            {item === 29 ? node : null}
          </div>
        )}
      />,
    );
    const lastRow = () => screen.container.querySelector('[data-row="29"]');

    await advanceToOpeningScroll(listRef.current!.getScrollableNode()!);
    await act(() => vi.advanceTimersByTimeAsync(48));
    expect(isShown(lastRow())).toBe(!waits);
    await act(() => vi.advanceTimersByTimeAsync(80));
    expect(isShown(lastRow())).toBe(true);
  });
});

describe("MessagesTimeline work rows", () => {
  it("keeps the worked-for heading in place when expanded at the bottom", async () => {
    const props = baseProps();
    const runId = RunId.make("completed-run");
    const container = document.createElement("div");
    // Keep the heading on screen so Playwright does not scroll it before clicking.
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    await using screen = await render(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          ...Array.from({ length: 12 }, (_, index) =>
            message(`Earlier context ${index}`, {}, `context-${index}`),
          ),
          message("Progress details\n\n".repeat(50), { role: "assistant", runId }, "progress"),
          message("Done", { role: "assistant", runId }, "final"),
        ]}
      />,
      { container },
    );
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toBeVisible();
    const viewport = props.listRef.current!.getScrollableNode()!;
    // Legend keeps rows transparent and unclickable until its initial scroll settles.
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
      expect(heading.element().checkVisibility({ opacityProperty: true })).toBe(true);
    });
    expect(viewport.scrollTop).toBeGreaterThan(0);
    const top = heading.element().getBoundingClientRect().top;
    const height = viewport.scrollHeight;
    using _timers = fakeTimers();
    await heading.click();
    await act(() => vi.advanceTimersByTime(1000));
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(height + 500);
      expect(heading.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
        500,
      );
    });
  });

  it("keeps an expanded turn in place when a dropped connection comes back", async () => {
    const props = baseProps();
    const runId = RunId.make("completed-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      message("Progress details\n\n".repeat(50), { role: "assistant", runId }, "progress"),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    const timeline = (syncing: boolean) => (
      <MessagesTimeline {...props} timelineEntries={entries} syncing={syncing} />
    );
    await using screen = await render(timeline(false), { container });
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
      expect(heading.element().checkVisibility({ opacityProperty: true })).toBe(true);
    });
    const height = viewport.scrollHeight;
    await heading.click();
    await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(height + 500));
    const { top } = heading.element().getBoundingClientRect();
    using _timers = fakeTimers();

    await screen.rerender(timeline(true));
    await screen.rerender(timeline(false));
    await act(() => vi.advanceTimersByTimeAsync(1000));

    expect(heading.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
  });

  it.each(["delegated", "legacy", "missing"] as const)(
    "uses the reported task for %s completion notifications",
    async (source) => {
      setup();
      const now = DateTime.makeUnsafe(CREATED_AT);
      const childThreadId = ThreadId.make("shared-child");
      const task = (
        id: string,
        status: OrchestrationV2Subagent["status"],
        result: string,
        title: string,
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(id),
        threadId: ThreadId.make("thread-1"),
        runId: null,
        parentNodeId: NodeId.make("parent-root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Simplify delivery",
        title,
        model: null,
        status,
        result,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const tasks = [
        task("original", "interrupted", "Old interrupted progress", "Original task"),
        task("continued", "completed", "Final implementation report", "Continued task"),
        task("follow-up", "completed", "Follow-up explanation", "Follow-up task"),
      ];
      using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
        Atom.make({
          projection: { subagents: tasks, turnItems: [], visibleTurnItems: [] },
        }) as never,
      );
      const onOpenThread = vi.fn();
      await using screen = await renderTimeline(
        (source === "delegated" ? ["continued", "follow-up"] : [source]).map((id) =>
          work(`notification-${id}`, {
            label: "Notification fallback",
            tone: "info",
            itemType: "notification",
            projectedItem: v2Item("notification", {
              id: `notification-${id}`,
              source:
                source === "legacy"
                  ? { kind: "subagent", childThreadId }
                  : { kind: "delegated_task", childThreadId, taskIds: [NodeId.make(id)] },
              outcome: "completed",
              summary: "Notification fallback",
            }),
          }),
        ),
        { onOpenThread },
      );
      if (source === "delegated") {
        expect(screen.text()).toContain("Continued task");
        expect(screen.text()).toContain("Follow-up task");
        expect(screen.text()).not.toContain("Original task");
        await click(screen.buttons("Open Continued task")[0]!);
        expect(onOpenThread).toHaveBeenCalledWith(childThreadId);
      } else if (source === "legacy") {
        expect(screen.text()).toContain("Original task");
      } else {
        expect(screen.text()).toContain("Notification fallback");
        expect(screen.text()).not.toContain("Original task");
      }
    },
  );
});

describe("MessagesTimeline top fade", () => {
  it("dissolves the rows at the top edge of the 800px capture frame once scrolled", async () => {
    await using _viewport = await desktopViewport(800, 900);
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 780px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <MessagesTimeline
        {...props}
        topFadeEnabled
        timelineEntries={Array.from({ length: 30 }, (_, index) =>
          message(`Context ${index}\n\n`.repeat(8), { role: "assistant" }, `narrow-${index}`),
        )}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 400;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).not.toBe("none"));
    const style = getComputedStyle(viewport);
    expect(style.maskImage).toContain("linear-gradient");
    expect(style.maskSize.split(",")[0]).toBe("100% 49px");
  });

  it("fades rows under the header when a long thread opens already scrolled to its end", async () => {
    await using _viewport = await desktopViewport();
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <MessagesTimeline
        {...props}
        topFadeEnabled
        timelineEntries={Array.from({ length: 30 }, (_, index) =>
          message(`Context ${index}\n\n`.repeat(8), { role: "assistant" }, `open-${index}`),
        )}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    // No scroll event is dispatched: the list settles at its end by itself.
    await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).not.toBe("none"));
    expect(getComputedStyle(viewport).maskImage).toContain("linear-gradient");
    expect(getComputedStyle(viewport).maskSize.split(",")[0]).toBe("100% 49px");
  });

  it("fades rows under the header only while the list is scrolled", async () => {
    await using _viewport = await desktopViewport();
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <MessagesTimeline
        {...props}
        topFadeEnabled
        timelineEntries={Array.from({ length: 30 }, (_, index) =>
          message(`Context ${index}\n\n`.repeat(8), { role: "assistant" }, `fade-${index}`),
        )}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).toBe("none"));

    await act(() => {
      viewport.scrollTop = 400;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).not.toBe("none"));
    expect(getComputedStyle(viewport).transitionProperty).not.toContain("mask");

    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).toBe("none"));
  });
});

describe("MessagesTimeline fade before the composer", () => {
  const COMPOSER_INSET = 120;
  const entries = (prefix: string) =>
    Array.from({ length: 30 }, (_, index) =>
      message(`Context ${index}\n\n`.repeat(8), { role: "assistant" }, `${prefix}-${index}`),
    );

  it("dissolves the rows above the composer's overlay, scrolled or not", async () => {
    await using _viewport = await desktopViewport();
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <MessagesTimeline
        {...props}
        contentInsetEndAdjustment={COMPOSER_INSET}
        timelineEntries={entries("end-fade")}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).not.toBe("none"));
    const sizes = getComputedStyle(viewport).maskSize.split(",");
    // No band under the header at the top of the list; the end band covers the overlay and the gap above it.
    expect(sizes[0]!.trim()).toBe("100% 0px");
    expect(sizes[1]!.trim()).toBe(`100% ${COMPOSER_INSET + 16}px`);
    expect(getComputedStyle(viewport).getPropertyValue("--timeline-end-fade-height")).toBe("22px");
  });

  it("leaves the last row whole when the thread is at its end, in a narrow pane too", async () => {
    await using _viewport = await desktopViewport(500, 900);
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 480px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <MessagesTimeline
        {...props}
        contentInsetEndAdjustment={COMPOSER_INSET}
        timelineEntries={[
          ...entries("end-row"),
          message("The very last line", { role: "assistant" }, "end-row-last"),
        ]}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(viewport.scrollTop + viewport.clientHeight).toBeGreaterThanOrEqual(
        viewport.scrollHeight - 1,
      );
    });
    const lastLine = [...container.querySelectorAll<HTMLElement>("p")].find(
      (node) => node.textContent === "The very last line",
    )!;
    const fadeStart = viewport.getBoundingClientRect().bottom - (COMPOSER_INSET + 16);
    expect(lastLine.getBoundingClientRect().bottom).toBeLessThanOrEqual(fadeStart + 0.5);
  });

  it("draws no end band while nothing floats over the list", async () => {
    await using _viewport = await desktopViewport();
    const props = baseProps();
    const container = document.createElement("div");
    container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
    await using _screen = await render(
      <MessagesTimeline {...props} topFadeEnabled timelineEntries={entries("no-end")} />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 400;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(getComputedStyle(viewport).maskImage).not.toBe("none"));
    expect(getComputedStyle(viewport).maskSize.split(",")[1]!.trim()).toBe("100% 0px");
  });
});

describe("MessagesTimeline messages", () => {
  it("settles when equally long messages have very different rendered heights", async () => {
    const props = baseProps();
    const tall = message("a\n\n".repeat(6000), { role: "assistant" }, "tall");
    const earlier = Array.from({ length: 80 }, (_, index) =>
      message(
        `<details><summary>Reply ${index}</summary>${"compact ".repeat(2250)}</details>`,
        { role: "assistant" },
        `earlier-${index}`,
      ),
    );
    let nestedCommits = 0;
    let maxNestedCommits = 0;
    const onRender = (_id: string, phase: string) => {
      nestedCommits = phase === "nested-update" ? nestedCommits + 1 : 0;
      maxNestedCommits = Math.max(maxNestedCommits, nestedCommits);
    };
    const timeline = (entries: Entry[]) => (
      <Profiler id="timeline" onRender={onRender}>
        <MessagesTimeline {...props} timelineEntries={entries} />
      </Profiler>
    );
    await using screen = await renderElement(timeline([tall]));
    await vi.waitFor(() =>
      expect(props.listRef.current?.getState().sizeAtIndex(0)).toBeGreaterThan(100_000),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await screen.rerender(timeline([...earlier, tall]));
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
    });
    await vi.waitFor(async () => {
      await act(() => {
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(screen.text().includes("Reply 0")).toBe(true);
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeGreaterThan(0);
    });
    expect(maxNestedCommits).toBeLessThan(20);
  });

  it("keeps the first and last message headings reachable from either end", async () => {
    setup();
    const props = baseProps();
    // Folded messages at both ends: their headings must not live inside the fold.
    const entries = Array.from({ length: 120 }, (_, index) =>
      index === 0
        ? message("First turn", { scheduledTaskId: TASK_ID }, "turn-0")
        : index === 119
          ? message(
              "Last turn",
              { createdBy: "agent", senderThreadId: ThreadId.make("thread-sender") },
              "turn-119",
            )
          : message(
              `Turn ${index}:\n\n${"x ".repeat(200)}`,
              { role: index % 2 === 0 ? "user" : "assistant" },
              `turn-${index}`,
            ),
    );
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={entries} />,
    );
    const headings = () => [...screen.container.querySelectorAll("h3")];
    const headingFor = (text: string) =>
      headings().find((heading) => heading.parentElement?.textContent?.includes(text));
    const viewport = props.listRef.current!.getScrollableNode()!;
    // A screen reader scrolls the heading it moves to into view.
    const expectHeadingInView = async (text: string, neighbour: string) => {
      await act(() => headingFor(text)!.scrollIntoView({ block: "start" }));
      await vi.waitFor(() => expect(screen.text()).toContain(neighbour));
      const row = headingFor(text)!.parentElement!.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      expect(row.top).toBeLessThan(view.bottom);
      expect(row.bottom).toBeGreaterThan(view.top);
    };

    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    expect(screen.text()).not.toContain("Turn 60:");
    // Wrapping follows DOM order, so the ends must also sit first and last.
    await vi.waitFor(() => {
      expect(headings()[0]).toBe(headingFor("First turn"));
      expect(headings().at(-1)).toBe(headingFor("Last turn"));
    });

    await expectHeadingInView("First turn", "Turn 1:");
    expect(headingFor("Last turn")).toBeDefined();
    await expectHeadingInView("Last turn", "Turn 118:");
  });

  it("keeps rows in item order after a reload or thread switch, before any timer runs", async () => {
    setup();
    // NVDA's browse mode keeps the first DOM order it reads, so a timer that sorts rows later is too late.
    using _timers = fakeTimers();
    const thread = (name: string) =>
      Array.from({ length: 120 }, (_, index) =>
        message(
          `${name} turn ${index}:\n\n${"x ".repeat(200)}`,
          { role: index % 2 === 0 ? "user" : "assistant" },
          `${name}-${index}`,
        ),
      );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={thread("A")} />,
    );
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const expectItemOrder = () => {
      const turns = turnsInDomOrder();
      expect(turns).toEqual(turns.toSorted((a, b) => a - b));
    };

    expect(screen.text()).toContain("A turn 118:");
    expect(turnsInDomOrder()).toContain(0);
    expectItemOrder();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-other`}
        timelineEntries={thread("B")}
      />,
    );
    expect(screen.text()).toContain("B turn 118:");
    expect(screen.text()).not.toContain("A turn");
    expectItemOrder();
  });

  it("puts rows back in item order soon after a continuous scroll stops", async () => {
    setup();
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={Array.from({ length: 120 }, (_, index) =>
          message(
            `Turn ${index}:\n\n${"x ".repeat(200)}`,
            { role: index % 2 === 0 ? "user" : "assistant" },
            `turn-${index}`,
          ),
        )}
      />,
    );
    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    using _timers = fakeTimers();
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/Turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const viewport = props.listRef.current!.getScrollableNode()!;

    const scroll = async (by: number) => {
      for (let step = 0; step < 40; step++) {
        await act(() => {
          viewport.scrollTop += by;
          viewport.dispatchEvent(new Event("scroll"));
          vi.advanceTimersByTime(16);
        });
      }
      // Wrapping right after a scroll must still reach the first and last message.
      expect(turnsInDomOrder()[0]).toBe(0);
      expect(turnsInDomOrder().at(-1)).toBe(119);
    };

    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(300);
    });
    await scroll(300);
    expect(turnsInDomOrder().filter((turn) => turn > 0 && turn < 100).length).toBeGreaterThan(0);
    await scroll(-300);

    await act(() => vi.advanceTimersByTime(300));
    const turns = turnsInDomOrder();
    expect(turns).toEqual(turns.toSorted((a, b) => a - b));
  });

  it("preserves XML-like tags and comparisons in user messages as text", async () => {
    const source = [
      'Without reading a file, do you have <global-agent-instructions scope="workspace">',
      'Before <nested data-value="a&b">inside</nested> after',
      "</global-agent-instructions> in your context?",
      "Comparison: 2 < 3 and 5 > 4.",
    ];
    await using screen = await renderTimeline([message(source.join("\n"))]);
    for (const line of source) expect(screen.text()).toContain(line);
    expect(screen.container.querySelector("global-agent-instructions, nested")).toBeNull();
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__houstonXss = 1</script><img src="x" onerror="globalThis.__houstonXss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __houstonXss?: number }).__houstonXss).toBeUndefined();
  });

  it("renders sanitized raw HTML in assistant messages", async () => {
    await using screen = await renderTimeline([
      message(
        [
          '<details onclick="globalThis.__houstonXss = 1">',
          "<summary>Safe details</summary>",
          "<script>globalThis.__houstonXss = 2</script>",
          '<img src="x" onerror="globalThis.__houstonXss = 3">',
          '<a href="javascript:globalThis.__houstonXss = 4">Unsafe link</a>',
          "</details>",
        ].join(""),
        { role: "assistant" },
      ),
    ]);
    expect(screen.container.querySelector("[data-markdown-details]")?.textContent).toContain(
      "Safe details",
    );
    expect(screen.text()).not.toContain("<details");
    expect(screen.container.querySelector("script, [onclick], [onerror]")).toBeNull();
    expect(screen.container.innerHTML).not.toContain("javascript:");
    await click(screen.button("Safe details"));
    expect((globalThis as { __houstonXss?: number }).__houstonXss).toBeUndefined();
  });
});

const CITATION_REQUEST = {
  key: "activation-1",
  citation: {
    version: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: ThreadId.make("thread-cited"),
    messageId: MessageId.make("cited"),
    text: "the cited answer",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  },
} satisfies NonNullable<TimelineProps["citationRequest"]>;

describe("MessagesTimeline citations", () => {
  it("lands a citation present at mount under StrictMode", async () => {
    await using _screen = await renderElement(
      <StrictMode>
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("A question", {}, "question"),
            message("the cited answer", { role: "assistant" }, "cited"),
          ]}
          citationRequest={CITATION_REQUEST}
          citationHistory={{ _tag: "found" }}
        />
      </StrictMode>,
      // The test router mounts route content without StrictMode's effect replay.
      { router: false },
    );
    // StrictMode replays effect cleanups on mount; the activation must survive them.
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("opens the superseded attempt that folds the cited response", async () => {
    const runId = RunId.make("run-steered");
    const attempt = (id: string, ordinal: number, status: "superseded" | "running") => ({
      id: RunAttemptId.make(id),
      runId,
      attemptOrdinal: ordinal,
      rootNodeId: `node-${id}` as never,
      status,
      completedAt: null,
    });
    const superseded = attempt("attempt-1", 1, "superseded");
    const active = attempt("attempt-2", 2, "running");
    const inAttempt = (entry: Entry, entryAttempt: typeof superseded): Entry => ({
      ...entry,
      attempt: entryAttempt,
    });
    await using _screen = await renderTimeline(
      [
        inAttempt(message("Build it", { runId }, "question"), superseded),
        inAttempt(message("the cited answer", { role: "assistant", runId }, "cited"), superseded),
        inAttempt(message("Change direction", { runId }, "steer"), active),
        inAttempt(message("Current response", { role: "assistant", runId }, "current"), active),
      ],
      {
        latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
        citationRequest: CITATION_REQUEST,
        citationHistory: { _tag: "found" },
      },
    );
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("waits for cited history to load before giving up on a response outside the window", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const props = baseProps();
    const citationRequest = CITATION_REQUEST;
    const recent = message("A recent question", {}, "recent");
    const timeline = (entries: Entry[], citationHistory: CitedHistory) => (
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        citationRequest={citationRequest}
        citationHistory={citationHistory}
      />
    );
    await using screen = await renderElement(timeline([recent], { _tag: "loading" }));
    await expect.element(screen.getByText("A recent question")).toBeVisible();

    await screen.rerender(
      timeline([message("the cited answer", { role: "assistant" }, "cited"), recent], {
        _tag: "found",
      }),
    );
    await expect.element(screen.getByText("the cited answer")).toBeVisible();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("MessagesTimeline automation prompts", () => {
  it("folds an automation prompt into a bubble titled by its task", async () => {
    setup({ scheduledTasks: [{ id: TASK_ID, title: "Nightly triage" }] });
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    const row = screen.button(/^Automation/);
    expect(row.textContent).toContain("Nightly triage");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("close duplicates");

    await click(row);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Open automation",
    );
    expect(link?.getAttribute("href")).toContain(`taskId=${TASK_ID}`);
    expect(screen.buttons(/copy/i)).not.toHaveLength(0);
  });

  it("falls back to the prompt's first line without a task title", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    expect(screen.button(/^Automation/).textContent).toContain("Triage the inbox");
  });

  it("leaves ordinary user messages as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([message(AUTOMATION_PROMPT)]);
    expect(screen.buttons(/^Automation/)).toHaveLength(0);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
  });

  it("reveals a find match beyond the folded automation prompt's initial viewport", async () => {
    setup();
    const prompt = `${"Inspect the next item.\n\n".repeat(16)}Close duplicates.`;
    await using screen = await renderTimeline([message(prompt, { scheduledTaskId: TASK_ID })], {
      findExpanded: true,
      findQuery: "duplicates",
      activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
    });
    await vi.waitFor(() =>
      expect(screen.button(/^Automation/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "duplicates")[0]!;
    const details = screen.container.querySelector("[data-thread-find-text]")!;
    expect(range.getBoundingClientRect().top - details.getBoundingClientRect().top).toBeGreaterThan(
      384,
    );
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      details.getBoundingClientRect().bottom,
    );
  });

  it("shows edit-from-here once an automation prompt is expanded", async () => {
    setup();
    const runId = RunId.make("run-1");
    await using screen = await renderTimeline(
      [
        message(
          AUTOMATION_PROMPT,
          { scheduledTaskId: TASK_ID, runId, inputIntent: "turn_start" },
          "user-1",
        ),
        message("Done", { role: "assistant", runId }, "assistant-1"),
      ],
      {
        supportsConversationRollback: true,
        threadStartCheckpointReady: true,
        turnDiffSummaries: [
          {
            runId,
            checkpointTurnCount: 1,
            checkpointRef: "checkpoint-1" as never,
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("assistant-1"),
            completedAt: CREATED_AT,
          },
        ],
      },
    );
    expect(screen.buttons("Edit from here")).toHaveLength(0);
    await click(screen.button(/^Automation/));
    expect(screen.buttons("Edit from here")).toHaveLength(1);
  });
});

const SENDER_THREAD_ID = ThreadId.make("thread-sender");
const AGENT_MESSAGE = "Review finished\n\nThe migration drops the index before backfilling it.";

describe("MessagesTimeline agent messages", () => {
  const LONG_AGENT_MESSAGE = `${"Checked the next file.\n\n".repeat(8)}The migration drops the index.`;
  const bubbleOf = (container: HTMLElement) =>
    container.querySelector<HTMLElement>("[data-user-message-attribution] > div")!;

  it("marks a prompt another agent sent with an icon inside its bubble, not a line above it", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
    ]);
    const marker = screen.container.querySelector<HTMLElement>("[data-user-message-source]")!;
    expect(marker.getAttribute("aria-label")).toBe("Sent by an agent");
    expect(marker.textContent).toBe("");
    const bubble = bubbleOf(screen.container);
    const box = bubble.getBoundingClientRect();
    const iconBox = marker.getBoundingClientRect();
    expect(bubble.contains(marker)).toBe(true);
    expect(iconBox.left - box.left).toBeLessThan(20);
    expect(iconBox.top - box.top).toBeLessThan(16);
    expect(screen.container.querySelectorAll("[data-user-message-source]")).toHaveLength(1);
  });

  it("draws a user bubble as a bordered card fill without a lifted shadow", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
    ]);
    const style = getComputedStyle(bubbleOf(screen.container));
    expect(style.borderTopWidth).toBe("1px");
    expect(style.borderTopStyle).toBe("solid");
    expect(style.boxShadow).toBe("none");
  });

  it("keeps the timestamp hidden until the row is hovered or focused", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
    ]);
    const stamp = screen.container.querySelector<HTMLElement>("[data-user-message-timestamp]")!;
    expect(getComputedStyle(stamp).opacity).toBe("0");
    await userEvent.hover(bubbleOf(screen.container));
    await vi.waitFor(() => expect(getComputedStyle(stamp).opacity).toBe("1"));
  });

  it("shows a short agent prompt in full, as a bubble with the user bubble's padding", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
    ]);
    const bubble = bubbleOf(screen.container);
    const style = getComputedStyle(bubble);
    expect([style.paddingTop, style.paddingRight, style.paddingBottom]).toEqual([
      "10px",
      "14px",
      "10px",
    ]);
    expect(screen.text()).toContain("The migration drops the index before backfilling it.");
    expect(screen.buttons("Show more")).toHaveLength(0);
  });

  it("folds a long agent prompt on whole lines and opens it from a click on the text or its inline button", async () => {
    setup();
    await using screen = await renderTimeline([
      message(LONG_AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
    ]);
    const body = () => screen.container.querySelector<HTMLElement>("[data-user-message-body]")!;
    await vi.waitFor(() => expect(body().dataset.userMessageCollapsed).toBe("true"));
    // Four whole lines (one per paragraph here) end the box; nothing is masked or cut.
    const box = body().getBoundingClientRect();
    const paragraphs = [...body().querySelectorAll("p")];
    const shown = paragraphs.filter((p) => p.getBoundingClientRect().bottom <= box.bottom + 1);
    expect(shown).toHaveLength(4);
    expect(Math.abs(shown[3]!.getBoundingClientRect().bottom - box.bottom)).toBeLessThanOrEqual(1);
    expect(getComputedStyle(body()).maskImage).toBe("none");
    // The control sits on the last line, inside the body's box.
    const control = screen.button("Show more").getBoundingClientRect();
    expect(control.bottom).toBeLessThanOrEqual(body().getBoundingClientRect().bottom + 1);

    await click(body());
    await vi.waitFor(() => expect(body().dataset.userMessageCollapsed).toBe("false"));
    expect(body().getBoundingClientRect().height).toBeGreaterThan(80);
    expect(screen.text()).toContain("The migration drops the index.");

    await click(screen.button("Show less"));
    await vi.waitFor(() => expect(body().dataset.userMessageCollapsed).toBe("true"));
    await click(screen.button("Show more"));
    await vi.waitFor(() => expect(body().dataset.userMessageCollapsed).toBe("false"));
  });

  it("opens a folded agent prompt on its first line even when something scrolls its last line into view", async () => {
    setup();
    await using screen = await renderTimeline([
      message(LONG_AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
    ]);
    const body = () => screen.container.querySelector<HTMLElement>("[data-user-message-body]")!;
    await vi.waitFor(() => expect(body().dataset.userMessageCollapsed).toBe("true"));
    const paragraphs = body().querySelectorAll("p");
    paragraphs[paragraphs.length - 1]!.scrollIntoView({ block: "end" });
    body().scrollTop = 200;
    await vi.waitFor(() => expect(body().scrollTop).toBe(0));
    expect(paragraphs[0]!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      body().getBoundingClientRect().top - 1,
    );
  });

  it("offers the full-message control only while the prompt overflows, and re-measures on resize", async () => {
    setup();
    const restore = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(restore.width, restore.height),
    };
    await page.viewport(1000, 900);
    const container = document.createElement("div");
    container.style.cssText = "width: 100vw; display: flex; flex-direction: column;";
    const text = "word ".repeat(50).trim();
    await using screen = await render(
      <MessagesTimeline
        {...baseProps()}
        timelineEntries={[message(text, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })]}
      />,
      { container },
    );
    const body = () => screen.container.querySelector<HTMLElement>("[data-user-message-body]")!;
    const fullMessageButtons = () =>
      [...screen.container.querySelectorAll("button")].filter(
        (button) => button.textContent === "Show more",
      );
    await vi.waitFor(() => expect(body()).not.toBeNull());
    await vi.waitFor(() => expect(body().dataset.userMessageCollapsed).toBe("false"));
    expect(fullMessageButtons()).toHaveLength(0);
    await page.viewport(420, 900);
    await vi.waitFor(() => expect(fullMessageButtons()).toHaveLength(1));
    await page.viewport(1000, 900);
    await vi.waitFor(() => expect(fullMessageButtons()).toHaveLength(0));
  });

  it("opens the sending agent's thread from the row's actions", async () => {
    setup();
    const onOpenThread = vi.fn();
    await using screen = await renderTimeline(
      [message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      { onOpenThread },
    );
    await click(screen.button("Open thread"));
    expect(onOpenThread).toHaveBeenCalledWith(SENDER_THREAD_ID);
  });

  it.each([1440, 800])(
    "sizes a short agent message to its text, right-aligned, at a %ipx viewport",
    async (width) => {
      setup();
      const restore = { width: window.innerWidth, height: window.innerHeight };
      await page.viewport(width, 900);
      await using _viewport = {
        [Symbol.asyncDispose]: () => page.viewport(restore.width, restore.height),
      };
      const container = document.createElement("div");
      container.style.cssText = "width: 100vw; display: flex; flex-direction: column;";
      await using screen = await render(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("Done", { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
          ]}
        />,
        { container },
      );
      await vi.waitFor(() => expect(bubbleOf(screen.container)).not.toBeNull());
      const bubble = bubbleOf(screen.container);
      const lane = bubble.parentElement!.getBoundingClientRect();
      const box = bubble.getBoundingClientRect();
      expect(box.width).toBeLessThan(lane.width / 3);
      expect(lane.right - box.right).toBeLessThan(16);
      expect(bubble.querySelectorAll("button")).toHaveLength(0);
    },
  );

  it("leaves messages sent by Houston as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", creationSource: "server" }),
    ]);
    expect(screen.container.querySelector("[data-user-message-source]")).toBeNull();
    expect(screen.text()).toContain("drops the index");
  });

  it("reveals a find match inside a folded agent message", async () => {
    setup();
    const text = `${"Checked the next file.\n\n".repeat(16)}The migration drops the index.`;
    await using screen = await renderTimeline(
      [message(text, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      {
        findExpanded: true,
        findQuery: "drops the index",
        activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
      },
    );
    const body = () => screen.container.querySelector<HTMLElement>("[data-user-message-body]")!;
    // The fold opens once find reaches a match below its folded lines.
    await vi.waitFor(() => {
      const { range } = collectThreadFindRanges(screen.container, "drops the index")[0]!;
      expect(range.getBoundingClientRect().height).toBeGreaterThan(0);
      expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        body().getBoundingClientRect().bottom,
      );
    });
    expect(body().dataset.userMessageCollapsed).toBe("false");
  });
});

describe("MessagesTimeline minimap", () => {
  const turns = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      message(`Question ${index + 1}`, {}, `message-${index + 1}`),
    );
  const minimapOf = (root: HTMLElement) =>
    root.querySelector<HTMLElement>('[data-testid="timeline-minimap"]');

  it("stays visible without hover when the side gutter has room for it", async () => {
    setup();
    await using screen = await renderTimeline(turns(8), {}, { width: 1128 });
    await vi.waitFor(() => expect(minimapOf(screen.container)).not.toBeNull());
    expect(minimapOf(screen.container)!.dataset.persistentGutter).toBe("true");
    expect(getComputedStyle(minimapOf(screen.container)!).opacity).toBe("1");
  });

  it("is absent below 8 turns, where the scroll bar already orients the reader", async () => {
    setup();
    await using screen = await renderTimeline(turns(7), {}, { width: 1128 });
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-timeline-root]")).not.toBeNull(),
    );
    expect(minimapOf(screen.container)).toBeNull();
  });

  it("is absent when the conversation is narrower than 1000px (800px), however long", async () => {
    setup();
    await using screen = await renderTimeline(turns(12), {}, { width: 800 });
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-timeline-root]")).not.toBeNull(),
    );
    expect(minimapOf(screen.container)).toBeNull();
  });

  it("appears at 1440px once the thread has 8 turns", async () => {
    setup();
    await using screen = await renderTimeline(turns(12), {}, { width: 1128 });
    await vi.waitFor(() => expect(minimapOf(screen.container)).not.toBeNull());
  });
});

describe("MessagesTimeline work rows ink", () => {
  it("renders a reasoning row in the muted ink, below a tool row's label", async () => {
    setup();
    const runId = RunId.make("ink-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId }, "ink-user"),
        work("ink-thought", {
          runId,
          label: "Thinking",
          detail: "I need to check whether the changelog exists before reading it.",
          tone: "thinking",
          itemType: "reasoning",
          toolLifecycleStatus: "completed",
        }),
        work("ink-tool", {
          runId,
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("Done", { role: "assistant", runId }, "ink-final"),
      ],
      { runs: [] },
    );
    const heading = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => /^Worked for/.test(button.textContent ?? ""),
    );
    if (heading) await click(heading);
    await click(screen.button(/ran 1 command/i));
    // The expanded group renders after the click settles; wait for both rows before measuring.
    const { reasoning, tool } = await vi.waitFor(() => {
      const spans = [...screen.container.querySelectorAll<HTMLElement>("p span")];
      const found = {
        reasoning: spans.find((node) => node.textContent?.includes("I need to check whether")),
        tool: spans.find((node) => node.textContent === "Ran"),
      };
      expect(found.reasoning, screen.text()).toBeDefined();
      expect(found.tool, screen.text()).toBeDefined();
      return found as { reasoning: HTMLElement; tool: HTMLElement };
    });
    const probe = document.createElement("span");
    probe.style.color = "var(--houston)";
    screen.container.append(probe);
    const muted = getComputedStyle(probe).color;
    expect(getComputedStyle(reasoning).color).toBe(muted);
    expect(getComputedStyle(tool).color).not.toBe(muted);
  });
});

describe("MessagesTimeline fold timestamp", () => {
  it("keeps the fold's timestamp while folded and drops it once expanded", async () => {
    setup();
    const runId = RunId.make("stamp-run");
    await using screen = await renderTimeline(
      [
        work("stamp-tool", {
          runId,
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("Done", { role: "assistant", runId }, "stamp-final"),
      ],
      { runs: [] },
    );
    const heading = () =>
      [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        /^Worked for/.test(button.textContent ?? ""),
      )!;
    const foldStamps = () =>
      heading().parentElement!.querySelectorAll('[data-slot="tooltip-trigger"]').length;
    expect(foldStamps()).toBe(1);
    await click(heading());
    expect(foldStamps()).toBe(0);
  });
});

describe("MessagesTimeline expanded work group", () => {
  const groupEntries = (editedFile: string): Entry[] => [
    work("group-ran", {
      label: "Ran ls",
      command: "ls -la",
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
    }),
    work("group-read", {
      label: "Read atlas-api/CHANGELOG.md",
      requestKind: "file-read",
      changedFiles: ["atlas-api/CHANGELOG.md"],
      tone: "tool",
      toolLifecycleStatus: "completed",
    }),
    work("group-edit", {
      label: "Edited",
      tone: "tool",
      itemType: "file_change",
      toolLifecycleStatus: "completed",
      structuredPayload: {
        type: "file_change",
        fileName: editedFile,
        additions: 5,
        deletions: 0,
      },
      projectedItem: v2Item("file_change", {
        id: "group-edit",
        fileName: editedFile,
        status: "running",
      }),
    }),
  ];
  const expandGroup = async (screen: Awaited<ReturnType<typeof renderTimeline>>) => {
    const toggle = screen.container.querySelector<HTMLElement>("button[aria-expanded=false]")!;
    await click(toggle);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[role="region"][aria-label="Tool calls"]')).not.toBe(
        null,
      ),
    );
  };

  it("drops a row's time when it repeats the group header's time", async () => {
    setup();
    await using screen = await renderTimeline(groupEntries("atlas-api/README.md"));
    const headerTimes = () =>
      screen.container.querySelectorAll('button[aria-expanded] [data-slot="tooltip-trigger"]');
    expect(headerTimes()).toHaveLength(1);
    await expandGroup(screen);
    const region = screen.container.querySelector<HTMLElement>('[aria-label="Tool calls"]')!;
    await vi.waitFor(() =>
      expect(region.querySelectorAll("[role=button]").length).toBeGreaterThan(0),
    );
    expect(region.querySelectorAll('span[data-slot="tooltip-trigger"]')).toHaveLength(0);
  });

  it("opens the diff from the read row instead of drawing a card for the same file", async () => {
    setup();
    const onOpenToolDiff = vi.fn();
    await using screen = await renderTimeline(groupEntries("atlas-api/CHANGELOG.md"), {
      onOpenToolDiff,
    });
    await expandGroup(screen);
    const open = await vi.waitFor(() => {
      const button = screen.container.querySelector<HTMLElement>(
        '[aria-label="Tool calls"] button[aria-label="Open diff"]',
      );
      expect(button).not.toBeNull();
      return button!;
    });
    expect(screen.container.querySelector("[aria-label^='Diff for']")).toBeNull();
    await click(open);
    expect(onOpenToolDiff).toHaveBeenCalledWith({
      threadId: "thread-1",
      itemId: "group-edit",
      revision: "live",
    });
  });

  it("shows a row's chevron only while it is hovered", async () => {
    setup();
    await using screen = await renderTimeline(groupEntries("atlas-api/README.md"));
    await expandGroup(screen);
    const row = await vi.waitFor(() => {
      const found = screen.container.querySelector<HTMLElement>(
        '[aria-label="Tool calls"] [aria-label="ls -la"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    const chevron = [...row.querySelectorAll("svg")].at(-1)!;
    expect(getComputedStyle(chevron).opacity).toBe("0");
    await userEvent.hover(row);
    await expect.poll(() => getComputedStyle(chevron).opacity).toBe("1");
  });

  it("indents an open group's rows under its header", async () => {
    setup();
    await using screen = await renderTimeline(groupEntries("atlas-api/README.md"));
    await expandGroup(screen);
    const region = screen.container.querySelector<HTMLElement>('[aria-label="Tool calls"]')!;
    const row = await vi.waitFor(() => {
      const found = region.querySelector<HTMLElement>('[aria-label="ls -la"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const header = screen.container.querySelector<HTMLElement>("button[aria-expanded=true]")!;
    expect(
      row.getBoundingClientRect().left - header.getBoundingClientRect().left,
    ).toBeGreaterThanOrEqual(16);
  });

  it("keeps the card when the edit is to another file", async () => {
    setup();
    await using screen = await renderTimeline(groupEntries("atlas-api/README.md"));
    expect(screen.container.querySelector("[aria-label^='Diff for']")).toBeNull();
    await expandGroup(screen);
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector("[aria-label='Diff for atlas-api/README.md']"),
      ).not.toBeNull(),
    );
  });
});

describe("MessagesTimeline expanded turn with a read of an edited file", () => {
  it("shows one time and no second card for the file at 1440x900", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const runId = RunId.make("s2b-run");
    const onOpenToolDiff = vi.fn();
    await using screen = await renderTimeline(
      [
        message("Add a changelog entry", { runId }, "s2b-user"),
        work("s2b-read", {
          runId,
          label: "Read atlas-api/CHANGELOG.md",
          requestKind: "file-read",
          changedFiles: ["atlas-api/CHANGELOG.md"],
          tone: "tool",
          toolLifecycleStatus: "completed",
        }),
        work("s2b-edit", {
          runId,
          label: "Edited",
          tone: "tool",
          itemType: "file_change",
          toolLifecycleStatus: "completed",
          structuredPayload: {
            type: "file_change",
            fileName: "atlas-api/CHANGELOG.md",
            additions: 5,
            deletions: 0,
          },
          projectedItem: v2Item("file_change", {
            id: "s2b-edit",
            fileName: "atlas-api/CHANGELOG.md",
            status: "running",
          }),
        }),
        message("Added the entry", { role: "assistant", runId }, "s2b-final"),
      ],
      { runs: [], onOpenToolDiff },
    );
    const heading = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => /^Worked for/.test(button.textContent ?? ""),
    )!;
    await click(heading);
    await vi.waitFor(() => expect(heading.getAttribute("aria-expanded")).toBe("true"));
    await click(await vi.waitFor(() => screen.button("Read 1 file and edited 1 file")));
    await vi.waitFor(() => expect(screen.container.textContent).toContain("CHANGELOG.md"));
    expect(screen.container.querySelector("[aria-label^='Diff for']")).toBeNull();
    const readRow = screen.container.querySelector<HTMLElement>("[data-timeline-row-kind='work']")!;
    expect(readRow.querySelectorAll('span[data-slot="tooltip-trigger"]')).toHaveLength(0);
    await click(readRow.querySelector<HTMLElement>('button[aria-label="Open diff"]')!);
    expect(onOpenToolDiff).toHaveBeenCalledTimes(1);
  });
});

describe("MessagesTimeline expanded tool rows", () => {
  it("runs from the fold rail to the prose end edge, with no border, at 1440x900", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const runId = RunId.make("align-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId }, "align-user"),
        work("align-tool", {
          runId,
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("Done listing the directory", { role: "assistant", runId }, "align-final"),
      ],
      { runs: [] },
    );
    const heading = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => /^Worked for/.test(button.textContent ?? ""),
    );
    if (heading) await click(heading);
    const row = screen.button("ls -la");
    await click(row);
    await vi.waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("true"));
    const prose = [...screen.container.querySelectorAll<HTMLElement>("p")].find(
      (node) => node.textContent === "Done listing the directory",
    )!;
    expect(prose).toBeDefined();
    const rowBox = row.getBoundingClientRect();
    const proseBox = prose.getBoundingClientRect();
    const rail = row.closest<HTMLElement>("[data-turn-fold-rail]")!;
    const railStyle = getComputedStyle(rail);
    const railIndent = [
      railStyle.marginInlineStart,
      railStyle.borderInlineStartWidth,
      railStyle.paddingInlineStart,
    ].reduce((total, value) => total + Number.parseFloat(value), 0);
    // An opened step is indented by the fold's rail alone and ends with the prose column.
    expect(Math.abs(rowBox.left - proseBox.left - railIndent)).toBeLessThanOrEqual(1);
    expect(rowBox.right).toBeCloseTo(proseBox.right, 0);
    expect(getComputedStyle(row).borderTopWidth).toBe("0px");
    expect(getComputedStyle(row).borderLeftWidth).toBe("0px");
    expect(getComputedStyle(row).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("shows a tool row's timestamp right after its label and chevron on hover, in the muted ink", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const runId = RunId.make("meta-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId }, "meta-user"),
        work("meta-tool", {
          runId,
          // A later minute than the fold header's, so the row keeps its own time.
          createdAt: "2026-03-17T19:20:28.000Z",
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("Done listing the directory", { role: "assistant", runId }, "meta-final"),
      ],
      { runs: [] },
    );
    const heading = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => /^Worked for/.test(button.textContent ?? ""),
    );
    if (heading) await click(heading);
    const row = screen.button("ls -la");
    await userEvent.hover(row);
    const timestamp = row.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')!;
    await vi.waitFor(() => expect(getComputedStyle(timestamp).opacity).toBe("1"));
    const label = row.querySelector<HTMLElement>("p")!;
    const gap = timestamp.getBoundingClientRect().left - label.getBoundingClientRect().right;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(26);
    expect(
      row.getBoundingClientRect().right - timestamp.getBoundingClientRect().right,
    ).toBeGreaterThan(24);
  });
});

describe("MessagesTimeline minimap rail", () => {
  it("centres every tick on a visible track so the rail reads as one control", async () => {
    setup();
    await using screen = await renderTimeline(
      Array.from({ length: 8 }, (_, index) =>
        message(`Question ${index + 1}`, {}, `message-${index + 1}`),
      ),
      {},
      { width: 1128 },
    );
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-minimap-track]")).not.toBeNull(),
    );
    const track = screen.container.querySelector<HTMLElement>("[data-minimap-track]")!;
    expect(track, "the rail draws its track").not.toBeNull();
    expect(getComputedStyle(track).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    const trackBox = track.getBoundingClientRect();
    const trackCenter = trackBox.left + trackBox.width / 2;
    const strips = screen.container.querySelectorAll<HTMLElement>("[data-minimap-strip]");
    expect(strips.length).toBeGreaterThanOrEqual(2);
    for (const strip of strips) {
      const box = strip.getBoundingClientRect();
      expect(Math.abs(box.left + box.width / 2 - trackCenter)).toBeLessThanOrEqual(1);
    }
  });
});

describe("MessagesTimeline attachments", () => {
  it.each(["image", "file"] as const)(
    "copies only matching context records for a wordless %s attachment",
    async (kind) => {
      const attachment = {
        type: kind,
        id: "media",
        name: kind === "image" ? "photo.png" : "clip.mp4",
        mimeType: kind === "image" ? "image/png" : "video/mp4",
        sizeBytes: 100,
        downloadable: false,
      };
      const record = {
        version: 1 as const,
        ...(kind === "image" ? { kind: "image" as const } : { kind: "file" as const }),
        contextId: ComposerContextId.make("media-context"),
        label: attachment.name,
        attachmentId: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
      await using screen = await renderTimeline([message("", { attachments: [attachment] })]);
      expect(screen.buttons("Copy message")).toHaveLength(0);
      await screen.rerender(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("", {
              attachments: [attachment],
              context: { version: 1, records: [{ ...record, attachmentId: "other" }] },
            }),
          ]}
        />,
      );
      expect(screen.buttons("Copy message")).toHaveLength(0);
      await screen.rerender(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("", {
              attachments: [attachment],
              context: {
                version: 1,
                records: [
                  record,
                  {
                    ...record,
                    contextId: ComposerContextId.make("other-context"),
                    attachmentId: "other",
                  },
                ],
              },
            }),
          ]}
        />,
      );
      using write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
      await click(screen.button("Copy message"));
      await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
      const [item] = write.mock.calls[0]![0];
      const text = await (await item!.getType("text/plain")).text();
      const fragment = await (await item!.getType(COMPOSER_CONTEXT_CLIPBOARD_MIME)).text();
      expect(
        collectComposerContextReferences(text).map((reference) => reference.contextId),
      ).toEqual([record.contextId]);
      expect(decodeComposerContextFragment(fragment)?.records).toEqual([record]);
    },
  );

  it.each(["loadedmetadata", "loadeddata", "canplay"])(
    "plays audio with unknown duration after %s and updates the total later",
    async (readyEvent) => {
      const onOpen = vi.fn();
      const preview = (failed = false) => (
        <AudioPreview
          compact
          src="data:audio/webm;base64,"
          name="recording.webm"
          failed={failed}
          onOpen={onOpen}
        />
      );
      await using screen = await renderElement(<div dir="rtl">{preview()}</div>);
      const audio = screen.container.querySelector("audio")!;
      const duration = vi.spyOn(audio, "duration", "get").mockReturnValue(Infinity);
      const play = vi.spyOn(audio, "play").mockResolvedValue();
      expect(screen.button("Loading recording.webm")).toHaveProperty("disabled", true);
      await act(() => audio.dispatchEvent(new Event(readyEvent)));
      expect(screen.button("Play recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:00");
      expect(screen.text()).not.toContain("/");
      await click(screen.button("Play recording.webm"));
      expect(play).toHaveBeenCalledOnce();
      await act(() => {
        vi.spyOn(audio, "currentTime", "get").mockReturnValue(3);
        audio.dispatchEvent(new Event("play"));
        audio.dispatchEvent(new Event("timeupdate"));
      });
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:03");
      const progress = screen.container.querySelector<HTMLElement>("span[aria-hidden]")!;
      expect(progress.style.width).toBe("0%");
      await act(() => {
        duration.mockReturnValue(10);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).toContain("0:03 / 0:10");
      expect(
        getComputedStyle(screen.container.querySelector("audio")!.previousElementSibling!)
          .direction,
      ).toBe("ltr");
      expect(progress.style.width).toBe("30%");
      await act(() => {
        duration.mockReturnValue(NaN);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).not.toContain("/");
      expect(progress.style.width).toBe("0%");
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      await screen.rerender(preview(true));
      expect(screen.text()).toContain("Unavailable");
      await click(screen.button("Audio unavailable. Open recording.webm"));
      expect(onOpen).toHaveBeenCalledOnce();
    },
  );

  it.each(["pause", "error"])("unpins audio after %s", async (event) => {
    const NativeObserver = IntersectionObserver;
    using _observer = stubGlobal(
      "IntersectionObserver",
      class extends NativeObserver {
        constructor(
          private readonly notify: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          super(notify, options);
        }
        override observe(target: Element) {
          this.notify([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const src =
      "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
    audioAsset.url = src;
    onTestFinished(() => {
      audioAsset.url = "";
    });
    const props = baseProps();
    await using screen = await renderTimeline(
      [
        // The first message row is always mounted, so the recordings go in the second.
        message("Start of the thread.", { role: "user" }, "opening"),
        message(
          "Two recordings.",
          {
            attachments: ["one", "two"].map((name) => ({
              type: "file",
              id: `attachment-${name}`,
              name: `${name}.wav`,
              mimeType: "audio/wav",
              sizeBytes: 45,
              previewUrl: src,
            })),
          },
          "audio",
        ),
        ...Array.from({ length: 40 }, (_, index) =>
          message("Conversation history. ".repeat(40), { role: "user" }, `history-${index}`),
        ),
      ],
      props,
    );
    screen.container.style.height = "600px";
    screen.container.scrollIntoView({ block: "start" });
    await vi.waitFor(
      async () => {
        await act(() => {
          void props.listRef.current?.scrollToIndex({ index: 1, animated: false });
        });
        expect(screen.container.querySelectorAll("audio")).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    const [one, two] = [...screen.container.querySelectorAll("audio")];
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(false);
      vi.spyOn(two!, "paused", "get").mockReturnValue(false);
      one!.dispatchEvent(new Event("play"));
      two!.dispatchEvent(new Event("play"));
    });
    await vi.waitFor(async () => {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      const scroll = props.listRef.current!.getScrollableNode()!;
      expect(scroll.scrollTop).toBeGreaterThan(5000);
    });
    expect(one!.isConnected).toBe(true);
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(true);
      one!.dispatchEvent(new Event("pause"));
    });
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      if (event === "pause") vi.spyOn(two!, "paused", "get").mockReturnValue(true);
      two!.dispatchEvent(new Event(event));
    });
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 20, animated: false });
    });
    await vi.waitFor(() => expect(one!.isConnected).toBe(false));
  });
});

describe("MessagesTimeline thread find", () => {
  // Opening find is navigation; on a list already showing the thread the open
  // action navigates, so the list itself releases follow only when it starts
  // showing a thread whose find is already open.
  function renderObserved() {
    const navigations: TimelineNavigation[] = [];
    const base = baseProps();
    const element = (next: Partial<TimelineProps>) => (
      <MessagesTimeline
        {...base}
        timelineEntries={[message("Where is the sidebar fix?")]}
        onViewportAttach={(viewport) =>
          viewport.subscribe((navigation) => navigations.push(navigation))
        }
        {...next}
      />
    );
    return { navigations, element };
  }
  const released = { source: "command", releasesFollow: true };

  it("releases follow once when it starts showing a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({}));
    expect(navigations).toEqual([]);

    const other = "environment-local:thread-find-open";
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
    await screen.rerender(element({ routeThreadKey: other, findOpen: false }));
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("releases follow once when it mounts on a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({ findOpen: true }));
    await screen.rerender(element({ findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("still restores the position of a thread it switches to whose find is open", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-positioned";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(`Reply ${index}\n\n${"line\n\n".repeat(8)}`, { role: "assistant" }, `r-${index}`),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-20"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
    });
  });
  it("reveals find's match, not the remembered row, on a thread it switches to", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-match";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(
        `${index === 5 ? "Needle here" : `Reply ${index}`}\n\n${"line\n\n".repeat(8)}`,
        { role: "assistant" },
        `r-${index}`,
      ),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
        findExpanded
        findQuery="Needle"
        activeFindMatch={{ entryId: "entry-r-5", runId: null, occurrence: 0 }}
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-5"]');
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      const top = row!.getBoundingClientRect().top;
      expect(top).toBeGreaterThanOrEqual(bounds.top);
      expect(top).toBeLessThan(bounds.bottom);
    });
  });
});

describe("compact reasoning math", () => {
  it.each([
    [
      "## Reasoning\n\nUse **norm** $|x|$ and \\[x^2\\]",
      [
        ["text", "Reasoning Use norm "],
        ["inlineMath", "|x|"],
        ["text", " and "],
        ["inlineMath", "x^2"],
      ],
    ],
    [
      "  Lead   **bold**\n\n   *em*  `code`  \n\n- one\n-   two\n\n> quote\n> more\n\ntrail   ",
      [["text", "Lead bold em code one two quote more trail"]],
    ],
    [
      "$a$ starts, ends with $b$",
      [
        ["inlineMath", "a"],
        ["text", " starts, ends with "],
        ["inlineMath", "b"],
      ],
    ],
    [
      "before   $x$\n\n$$\ny\n$$\n\n   after",
      [
        ["text", "before "],
        ["inlineMath", "x"],
        ["text", " "],
        ["inlineMath", "y"],
        ["text", " after"],
      ],
    ],
    [
      "a *b*$c$**d** e",
      [
        ["text", "a b"],
        ["inlineMath", "c"],
        ["text", "d e"],
      ],
    ],
    [
      "$a$![](x.png)$b$",
      [
        ["inlineMath", "a"],
        ["text", ""],
        ["inlineMath", "b"],
      ],
    ],
    [
      "| a | b |\n| - | - |\n| $x$ | y  z |",
      [
        ["text", "a b "],
        ["inlineMath", "x"],
        ["text", " y z"],
      ],
    ],
    [
      'See [a  link](https://example.com "t") ![alt   text](img.png) <b>bold</b> <!-- c -->\n\n[ref]: https://example.com\n\n:::note\nbody\n:::',
      [["text", "See a link alt text bold :::note body :::"]],
    ],
    [
      "line one\r\nline two\r\n\r\nnext  nbsp　wide 😀𝑥 end",
      [["text", "line one line two next nbsp wide 😀𝑥 end"]],
    ],
    ["\\$5 and \\$6, \\*not em\\*", [["text", "$5 and $6, *not em*"]]],
    ["hard  \nbreak\\\nagain", [["text", "hard break again"]]],
    ["<div>only html</div>", [["text", "Reasoning"]]],
  ])("keeps formulas while flattening compact reasoning previews: %j", (source, expected) => {
    const tree = parseMarkdownWithMath(source);
    remarkThoughtPreview("Reasoning")(tree);
    expect(tree.children.map((node) => [node.type, "value" in node ? node.value : null])).toEqual(
      expected,
    );
  });

  it("collapses whitespace once per text run, not once per fragment", () => {
    // Each fragment used to re-collapse the whole accumulated text, so cost grew with its square.
    const fragments = 2_000;
    const tree = parseMarkdownWithMath(
      Array.from({ length: fragments }, () => "word *w*").join(" "),
    );
    using replace = vi.spyOn(String.prototype, "replace");
    remarkThoughtPreview("Reasoning")(tree);
    expect(tree.children).toHaveLength(1);
    expect(replace.mock.calls.length).toBeLessThan(10);
  });
});

it("renders automatic compaction as one live divider that finishes with its reason and token delta", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const prompt = fixture.visibleTurnItems[3]!;
  const assistant = fixture.visibleTurnItems[5]!;
  if (prompt.item.type !== "user_message" || assistant.item.type !== "assistant_message") {
    throw new Error("Expected streaming fixture messages");
  }
  const promptItem = prompt.item;
  const compaction = {
    ...assistant,
    item: {
      ...assistant.item,
      type: "compaction" as const,
      driver: null,
      beforeTokenCount: 899_000,
    },
  };
  const entries = (completed: boolean) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        {
          ...prompt,
          item: { ...promptItem, text: "/compact", idleCompaction: "beforeCacheExpires" },
        },
        {
          ...compaction,
          item: {
            ...compaction.item,
            status: completed ? "completed" : "running",
            afterTokenCount: completed ? 19_000 : undefined,
          },
        },
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const ui = (completed: boolean) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries(completed)}
      isWorking={!completed}
      isCompacting={!completed}
      activeTurnStartedAt={fixture.time(5)}
      latestRun={{
        runId: fixture.runId,
        status: completed ? "completed" : "running",
        startedAt: fixture.time(5),
        completedAt: completed ? fixture.time(9) : null,
      }}
    />
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(ui(false), { container });
  await expect
    .element(screen.getByRole("separator", { name: "Compacting before the cache expires…" }))
    .toBeVisible();
  expect(container.textContent).not.toContain("/compact");
  expect(container.textContent).not.toContain("Thinking");
  expect(container.textContent).not.toContain("Working");
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  await screen.rerender(ui(true));
  await expect
    .element(
      screen.getByRole("separator", {
        name: "Context automatically compacted before cache expiry 899K → 19K tokens",
      }),
    )
    .toBeVisible();
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  expect(container.textContent).not.toContain("Compacting before");
});

describe("TimelineChangesRow", () => {
  it.each([
    { name: "a file with counts", additions: 7, deletions: 2, stat: true },
    { name: "a file without counts", additions: 0, deletions: 0, stat: false },
  ])("shows the line counts for $name only when there are lines", async (c) => {
    await using screen = await render(
      <TimelineChangesRow
        file={{ path: "src/only.ts", additions: c.additions, deletions: c.deletions }}
      />,
    );
    const stat = screen.container.querySelector(
      `[aria-label="${c.additions} additions, ${c.deletions} deletions"]`,
    );
    expect(stat !== null).toBe(c.stat);
  });

  it("opens the diff from the file's name without opening the row", async () => {
    const onOpenDiff = vi.fn();
    await using screen = await render(
      <TimelineChangesRow
        file={{ path: "src/a.ts", additions: 1, deletions: 0 }}
        onOpenDiff={onOpenDiff}
        detail={<div>inline diff</div>}
      />,
    );
    await screen.getByRole("button", { name: "Open diff for src/a.ts" }).click();
    expect(onOpenDiff).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).not.toContain("inline diff");
  });

  it("collapses and expands its inline detail in one commit", async () => {
    await using screen = await render(
      <LegendList
        data={["files", "after"]}
        keyExtractor={(item) => item}
        estimatedItemSize={100}
        recycleItems={false}
        className="h-[600px]"
        renderItem={({ item }) =>
          item === "files" ? (
            <TimelineChangesRow
              file={{ path: "src/a.ts", additions: 1, deletions: 0 }}
              detail={<div data-testid="detail">inline diff</div>}
            />
          ) : (
            <div data-testid="after">After</div>
          )
        }
      />,
    );
    const after = () =>
      screen.container.querySelector('[data-testid="after"]')!.getBoundingClientRect().top;
    const rowBottom = () =>
      screen.container.querySelector("[data-timeline-changes]")!.getBoundingClientRect().bottom;
    await vi.waitFor(() => expect(after()).toBe(rowBottom()));
    const topBefore = after();
    expect(screen.container.textContent).not.toContain("inline diff");
    const press = () =>
      screen
        .getByRole("button", { name: "Edited src/a.ts" })
        .element()
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await act(() => {
      flushSync(() => press());
      expect(screen.container.textContent).toContain("inline diff");
      expect(after()).toBeGreaterThan(topBefore);
    });
    await act(() => {
      flushSync(() => press());
      expect(screen.container.textContent).not.toContain("inline diff");
      expect(after()).toBe(topBefore);
    });
  });
});

describe("turn changed files", () => {
  it("keeps line counts off the Worked-for row and lists the changed files under the answer", async () => {
    setup();
    const changed = RunId.make("run-changed");
    const quiet = RunId.make("run-quiet");
    const entriesFor = (runId: RunId, tag: string): Entry[] => [
      message(`Question ${tag}`, { role: "user", runId }, `user-${tag}`),
      work(`tool-${tag}`, {
        runId,
        label: "Ran ls",
        command: "ls -la",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
      }),
      message(`Answer ${tag}`, { role: "assistant", runId }, `final-${tag}`),
    ];
    await using screen = await renderTimeline(
      [...entriesFor(changed, "changed"), ...entriesFor(quiet, "quiet")],
      {
        turnDiffSummaries: [
          {
            runId: changed,
            checkpointTurnCount: 1,
            checkpointRef: "checkpoint-changed" as never,
            status: "ready",
            files: [
              { path: "a.ts", kind: "modified", additions: 4, deletions: 1 },
              { path: "b.ts", kind: "modified", additions: 3, deletions: 0 },
            ],
            assistantMessageId: MessageId.make("final-changed"),
            completedAt: CREATED_AT,
          } as never,
        ],
      },
    );
    const folds = [
      ...screen.container.querySelectorAll<HTMLElement>('[data-timeline-row-kind="turn-fold"]'),
    ];
    expect(folds).toHaveLength(2);
    for (const fold of folds) expect(fold.querySelector('[role="group"]')).toBeNull();
    expect(screen.container.querySelectorAll('[aria-label="Open diff for a.ts"]')).toHaveLength(1);
    expect(screen.container.querySelectorAll('[aria-label="Open diff for b.ts"]')).toHaveLength(1);
  });
});

describe("changed files under each answer", () => {
  const diffFor = (runId: RunId, assistantId: string) =>
    ({
      runId,
      checkpointTurnCount: 1,
      checkpointRef: `checkpoint-${runId}` as never,
      status: "ready",
      files: [{ path: "CHANGELOG.md", kind: "modified", additions: 5, deletions: 0 }],
      assistantMessageId: MessageId.make(assistantId),
      completedAt: CREATED_AT,
    }) as const;
  const earlier = RunId.make("run-earlier");
  const latest = RunId.make("run-latest");
  const entries: Entry[] = [
    message("First", { role: "user", runId: earlier }, "user-earlier"),
    message("First done", { role: "assistant", runId: earlier }, "final-earlier"),
    message("Second", { role: "user", runId: latest }, "user-latest"),
    message("Second done", { role: "assistant", runId: latest }, "final-latest"),
  ];
  const turnDiffSummaries = [diffFor(earlier, "final-earlier"), diffFor(latest, "final-latest")];
  const changeRows = (root: HTMLElement) =>
    root.querySelectorAll('[aria-label="Open diff for CHANGELOG.md"]').length;

  it("lists every turn's changed files, the latest included", async () => {
    setup();
    await using screen = await renderTimeline(entries, { turnDiffSummaries });
    expect(changeRows(screen.container)).toBe(2);
    expect(screen.container.textContent).toContain("CHANGELOG.md");
  });
});

describe("answer model line", () => {
  it("shows the model only where it changes, and names it on hover for every answer", async () => {
    setup();
    const entries: Entry[] = [];
    const runs: NonNullable<TimelineProps["runs"]>[number][] = [];
    const models = [
      "claude-haiku-5-5",
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ];
    for (const [index, model] of models.entries()) {
      const n = index + 1;
      const runId = RunId.make(`run-${n}`);
      const instanceId = ProviderInstanceId.make("claude");
      runs.push({
        id: runId,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model },
      } as never);
      entries.push(message(`Question ${n}`, { role: "user", runId }, `user-${n}`));
      entries.push(message(`Answer ${n}`, { role: "assistant", runId }, `final-${n}`));
    }
    await using screen = await renderTimeline(entries, { runs });
    const lineFor = (n: number) =>
      [...screen.container.querySelectorAll<HTMLElement>('[data-timeline-row-kind="message"]')]
        .find((row) => row.textContent?.includes(`Answer ${n}`))
        ?.querySelector("[data-assistant-model-attribution]") ?? null;
    expect([1, 2, 3, 4].map((n) => lineFor(n) !== null)).toEqual([false, false, true, true]);
    const hoverLineFor = (n: number) =>
      [...screen.container.querySelectorAll<HTMLElement>('[data-timeline-row-kind="message"]')]
        .find((row) => row.textContent?.includes(`Answer ${n}`))
        ?.querySelector<HTMLElement>("[data-assistant-model-hover]") ?? null;
    expect([1, 2, 3, 4].map((n) => hoverLineFor(n)?.textContent)).toEqual([
      "claude · claude-haiku-5-5",
      "claude · claude-haiku-5-5",
      "claude · claude-sonnet-5-5",
      "claude · claude-haiku-5-5",
    ]);
    // The hover line shares the footer that reveals on hover, so it is hidden at rest.
    expect(getComputedStyle(hoverLineFor(2)!.parentElement!).opacity).toBe("0");
    // The latest answer keeps its footer visible without a hover.
    expect(getComputedStyle(hoverLineFor(4)!.parentElement!).opacity).toBe("1");
    // Keyboard focus on a footer's own control reveals it too.
    const footer2 = hoverLineFor(2)!.parentElement!;
    const copy = footer2.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')!;
    await act(async () => copy.focus());
    await expect.poll(() => getComputedStyle(footer2).opacity).toBe("1");
  });
});

describe("turn rhythm", () => {
  const diffSummary = (runId: RunId, assistantId: string) =>
    ({
      runId,
      checkpointTurnCount: 1,
      checkpointRef: `checkpoint-${runId}` as never,
      status: "ready",
      files: [{ path: "CHANGELOG.md", kind: "modified", additions: 5, deletions: 0 }],
      assistantMessageId: MessageId.make(assistantId),
      completedAt: CREATED_AT,
    }) as const;

  it("puts 48px between an answer and the next turn, 14px below its footer, and smaller fixed steps inside a turn", async () => {
    setup();
    const entries: Entry[] = [];
    const runs: NonNullable<TimelineProps["runs"]>[number][] = [];
    const diffs: ReturnType<typeof diffSummary>[] = [];
    for (const n of [1, 2, 3]) {
      const runId = RunId.make(`run-${n}`);
      const instanceId = ProviderInstanceId.make("claude");
      // The model alternates so every answer names it (an unchanged model is named once).
      runs.push({
        id: runId,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: n === 2 ? "claude-sonnet-5-5" : "claude-haiku-5-5" },
      } as never);
      entries.push(message(`Question ${n}`, { role: "user", runId }, `user-${n}`));
      entries.push(message(`Progress ${n}`, { role: "assistant", runId }, `progress-${n}`));
      if (n === 2) {
        entries.push(
          work("compact-2", {
            runId,
            label: "Context compacted",
            tone: "info",
            sourceActivityKind: "context-compaction",
          }),
        );
      }
      entries.push(message(`Answer ${n}`, { role: "assistant", runId }, `final-${n}`));
      if (n === 2) diffs.push(diffSummary(runId, `final-${n}`));
    }
    await using screen = await renderTimeline(entries, { runs, turnDiffSummaries: diffs });
    const root = screen.container;
    const rowOf = (kind: string, text: string) => {
      const row = [
        ...root.querySelectorAll<HTMLElement>(`[data-timeline-row-kind="${kind}"]`),
      ].find((candidate) => candidate.textContent?.includes(text));
      if (!row) throw new Error(`Missing ${kind} row containing ${JSON.stringify(text)}`);
      return row;
    };
    const attributions = root.querySelectorAll<HTMLElement>("[data-assistant-model-attribution]");
    const cards = root.querySelectorAll<HTMLElement>("[data-timeline-changes]");
    // The first answer has no previous one to differ from, so only the answers after a change show the model.
    expect(attributions).toHaveLength(2);
    expect(cards).toHaveLength(1);
    const top = (element: Element) => element.getBoundingClientRect().top;
    const bottom = (element: Element) => element.getBoundingClientRect().bottom;
    // A user bubble starts at its row's top edge.
    const answer = (n: number) =>
      rowOf("message", `Answer ${n}`).querySelector<HTMLElement>("[data-thread-find-text]")!;
    const turnGaps = [
      top(rowOf("message", "Question 2")) - bottom(answer(1)),
      top(rowOf("message", "Question 3")) - bottom(cards[0]!),
    ];
    // The answer text, then its 30px footer line, then 18px before the bubble.
    expect(turnGaps).toEqual([48, 48]);

    expect(top(attributions[0]!) - bottom(answer(2))).toBe(8);
    expect(top(cards[0]!) - bottom(attributions[0]!)).toBe(12);

    const divider = root.querySelector<HTMLElement>('[role="separator"]')!;
    const folds = root.querySelectorAll<HTMLElement>('[data-timeline-row-kind="turn-fold"] button');
    // The divider sits inside the turn: the same small step above and below it.
    expect([top(divider) - bottom(folds[1]!), top(answer(2)) - bottom(divider)]).toEqual([12, 14]);
    // "Worked for" row to the body of the answer.
    expect([1, 3].map((n) => top(answer(n)) - bottom(folds[n - 1]!))).toEqual([14, 14]);
  });
});

it("keeps concurrent approvals actionable outside collapsed work and restores settled rows", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[4]!;
  if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
  const sourceItem = source.item;
  const commandRequest = RuntimeRequestId.make("command-approval");
  const appRequest = RuntimeRequestId.make("app-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: commandRequest,
      requestKind: "command",
      createdAt: fixture.time(6),
      detail: "printf '" + "long-command ".repeat(80) + "'",
      reason: "Needs permission to run the command",
      fullAccessOverride: "ask_rule",
      responseCapability: "live",
    },
    {
      requestId: appRequest,
      requestKind: "permission",
      createdAt: fixture.time(6),
      detail: "Open the current tab",
      appName: "Safari",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always allow Safari",
          warning: "Applies to future requests",
        },
      ],
      responseCapability: "live",
    },
  ];
  const entries = (completed = false) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { ...source, item: { ...sourceItem, status: completed ? "completed" : sourceItem.status } },
        ...approvals.map((approval, index) => ({
          ...source,
          position: source.position + index + 1,
          sourceItemId: TurnItemId.make(`approval-${index}`),
          item: {
            ...sourceItem,
            id: TurnItemId.make(`approval-${index}`),
            type: "approval_request" as const,
            status: completed ? ("completed" as const) : ("waiting" as const),
            requestId: approval.requestId,
            requestKind: approval.requestKind,
            prompt: approval.detail,
          },
        })),
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const onRespondToApproval = vi.fn(async () => {});
  const ui = (overrides: Partial<TimelineProps> = {}) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries()}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
      isWorking
      runningRunId={fixture.runId}
      {...overrides}
    />
  );
  await using screen = await renderElement(ui());
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await expect
    .element(screen.getByRole("group", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByText(approvals[0]!.detail!, { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs permission to run the command")).toBeVisible();
  await vi.waitFor(() => {
    expect(
      getComputedStyle(screen.getByLabelText("Command", { exact: true }).element()).userSelect,
    ).toBe("text");
    expect(
      getComputedStyle(screen.getByText("Needs permission to run the command").element())
        .userSelect,
    ).toBe("text");
  });
  await expect.element(screen.getByText("Safari", { exact: true })).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await expect.element(page.getByText(/an ask rule in the agent's own settings/)).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await click(screen.buttons("More approval options")[1]!);
  await expect.element(page.getByRole("menuitem", { name: "Always allow Safari" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow Safari" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "acceptAlways");
  await click(screen.buttons("More approval options")[0]!);
  await expect.element(page.getByRole("menuitem", { name: "Cancel", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Allow this session" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "acceptForSession");
  await click(screen.button("Decline"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "decline");
  await click(screen.button("Allow once"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "accept");
  for (const timelineEntries of [entries(), []]) {
    await screen.rerender(
      ui({ timelineEntries, heldApprovalRequestIds: new Set([commandRequest]) }),
    );
    await expect
      .element(screen.getByRole("group", { name: "Command approval" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await screen.rerender(ui({ timelineEntries }));
    await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(1));
  }
  await screen.rerender(ui({ timelineEntries: [], isWorking: false }));
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await click(screen.button("Approve"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "accept");
  await click(screen.button("Deny"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "decline");
  await screen.rerender(
    ui({
      timelineEntries: [],
      isWorking: false,
      pendingApprovals: [{ ...approvals[0]!, detail: "" }],
    }),
  );
  await expect
    .element(screen.getByLabelText("Command", { exact: true }))
    .toHaveTextContent("Command approval");
  await screen.rerender(ui({ canOperateThread: false }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      screen.buttons("More approval options").every((button) => button.hasAttribute("disabled")),
    ).toBe(true),
  );
  await screen.rerender(ui({ respondingRequestIds: [commandRequest] }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeEnabled();
  await screen.rerender(
    ui({ pendingApprovals: [{ ...approvals[0]!, responseCapability: "not_resumable" }] }),
  );
  await expect
    .element(screen.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  await screen.rerender(
    ui({ pendingApprovals: [], timelineEntries: entries(true), isWorking: false }),
  );
  await expect
    .element(screen.getByRole("group", { name: "Command approval" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.text()).not.toContain("Waiting for approval"));
  // Each resolved request reads as its own line, naming what you allowed.
  await vi.waitFor(() => expect(screen.text().match(/You allowed/g)).toHaveLength(2));
  expect(screen.text()).toContain(approvals[0]!.detail!);
  expect(screen.text()).toContain("Open the current tab");
});

function paneBackground(): string {
  const probe = document.createElement("div");
  probe.style.backgroundColor = "var(--pane)";
  document.body.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

describe("MessagesTimeline live status", () => {
  it("shows the needs mark while the turn waits for the user and Working once answered", async () => {
    const fixture = makeStreamingTimelineFixture();
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: fixture.visibleTurnItems,
      optimisticMessages: [],
    });
    const props = baseProps();
    const ui = (threadStatusPill: ThreadStatusPill | null) => (
      <MessagesTimeline
        {...props}
        timelineEntries={timelineEntries}
        isWorking
        activeTurnStartedAt={fixture.time(5)}
        latestRun={{
          runId: fixture.runId,
          status: "running",
          startedAt: fixture.time(5),
          completedAt: null,
        }}
        threadStatusPill={threadStatusPill}
      />
    );
    const workingRow = (container: HTMLElement) => {
      const row = container.querySelector<HTMLElement>('[data-timeline-row-kind="working"]');
      expect(row).not.toBeNull();
      return row!;
    };

    await using screen = await renderElement(ui({ label: "Needs you", state: "needs" }));
    expect(workingRow(screen.container).textContent).toContain("Needs you");
    expect(workingRow(screen.container).textContent).not.toContain("Working");
    expect(workingRow(screen.container).querySelector("[data-streaming-glyph]")).toBeNull();

    await screen.rerender(ui({ label: "Running", state: "running" }));
    expect(workingRow(screen.container).textContent).toContain("Working");
    expect(workingRow(screen.container).querySelector("[data-streaming-glyph]")).not.toBeNull();
  });

  it("shows the needs mark for a pending approval", async () => {
    const fixture = makeStreamingTimelineFixture();
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: fixture.visibleTurnItems,
      optimisticMessages: [],
    });
    await using screen = await renderElement(
      <MessagesTimeline
        {...baseProps()}
        timelineEntries={timelineEntries}
        isWorking
        activeTurnStartedAt={fixture.time(5)}
        latestRun={{
          runId: fixture.runId,
          status: "running",
          startedAt: fixture.time(5),
          completedAt: null,
        }}
        threadStatusPill={{ label: "Pending Approval", state: "needs" }}
      />,
    );
    const row = screen.container.querySelector<HTMLElement>('[data-timeline-row-kind="working"]')!;
    expect(row.textContent).toContain("Pending Approval");
    expect(row.querySelector("[data-streaming-glyph]")).toBeNull();
  });
});

describe("MessagesTimeline empty surface", () => {
  it("paints the hidden empty state on the pane surface in both themes", async () => {
    await using screen = await renderTimeline([], { hideEmptyPlaceholder: true });
    const filler = screen.container.querySelector<HTMLElement>("[data-timeline-loading]");
    expect(filler).not.toBeNull();

    const root = document.documentElement;
    root.classList.remove("dark");
    try {
      expect(getComputedStyle(filler!).backgroundColor).toBe(paneBackground());
      root.classList.add("dark");
      expect(getComputedStyle(filler!).backgroundColor).toBe(paneBackground());
    } finally {
      root.classList.remove("dark");
    }
  });
});

describe("MessagesTimeline shell ticks", () => {
  function shell(id: string, side: unknown = null, overrides: Record<string, unknown> = {}) {
    return {
      id: ThreadId.make(id),
      environmentId: ENVIRONMENT_ID,
      side,
      archivedAt: null,
      deletedAt: null,
      ...overrides,
    } as unknown as EnvironmentThreadShell;
  }

  function replaceShellAtoms(initial: ReadonlyArray<EnvironmentThreadShell>) {
    const live = Atom.make(initial);
    const quiet = Atom.make(initial);
    for (const [name, atom] of [
      ["threadShellsAtom", live],
      ["quietThreadShellsAtom", quiet],
    ] as const) {
      const original = environmentThreadShells[name];
      Object.defineProperty(environmentThreadShells, name, { value: atom, configurable: true });
      onTestFinished(() => {
        Object.defineProperty(environmentThreadShells, name, {
          value: original,
          configurable: true,
        });
      });
    }
    return { live, quiet };
  }

  it("leaves an idle timeline's rows alone while another thread streams", async () => {
    const props = baseProps();
    const sourceThreadId = props.routeThreadKey.slice(props.routeThreadKey.indexOf(":") + 1);
    const review = (runId: string, id = `review-${runId}`) =>
      shell(id, { kind: "secondOpinion", sourceThreadId, sourceRunId: RunId.make(runId) });
    const streaming = (tick: number) => shell("other", null, { itemCount: tick });
    const { live, quiet } = replaceShellAtoms([review("run-1"), streaming(0)]);
    const registry = AtomRegistry.make();
    onTestFinished(() => registry.dispose());
    let commits = 0;
    const entries = Array.from({ length: 12 }, (_, index) =>
      message(`Reply ${index}`, { role: "assistant" }, `reply-${index}`),
    );
    await using screen = await renderElement(
      <RegistryContext.Provider value={registry}>
        <Profiler id="timeline" onRender={() => (commits += 1)}>
          <MessagesTimeline
            {...props}
            timelineEntries={entries}
            secondOpinion={{ entries: [], onRequest: async () => {} }}
          />
        </Profiler>
      </RegistryContext.Provider>,
    );
    await vi.waitFor(() => expect(screen.text()).toContain("Reply 11"));
    // Shell notifications are synchronous, so each tick's renders commit inside its act().
    let settled = -1;
    await vi.waitFor(() => {
      const stable = commits === settled;
      settled = commits;
      expect(stable).toBe(true);
    });
    commits = 0;

    for (let tick = 1; tick <= 10; tick += 1) {
      await act(() => registry.set(live, [review("run-1"), streaming(tick)]));
    }
    // A quiet change elsewhere that leaves this thread's reviews equal.
    await act(() => registry.set(quiet, [review("run-1"), shell("other", null, { title: "x" })]));
    expect(commits).toBe(0);

    await act(() => registry.set(quiet, [review("run-1"), review("run-2")]));
    expect(commits).toBeGreaterThan(0);
  });
});

describe("MessagesTimeline rhythm", () => {
  const rowPadding = (container: HTMLElement, id: string) => {
    const wrapper = container.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`);
    if (!wrapper) throw new Error(`Missing row ${id}`);
    // Work-log rows keep the gap on their block, one level down.
    const block = wrapper.firstElementChild as HTMLElement | null;
    const padded = getComputedStyle(wrapper).paddingBottom === "0px" && block ? block : wrapper;
    return Number.parseFloat(getComputedStyle(padded).paddingBottom);
  };

  it("leaves 48px from an answer to the next user message, its footer line included, and 12px inside a turn at 1440x900", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const run1 = RunId.make("rhythm-run-1");
    const run2 = RunId.make("rhythm-run-2");
    await using screen = await renderTimeline(
      [
        message("First question", { runId: run1 }, "rhythm-user-1"),
        message("First answer", { role: "assistant", runId: run1 }, "rhythm-answer-1"),
        message("Second question", { runId: run2 }, "rhythm-user-2"),
        work("rhythm-tool", {
          runId: run2,
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("Second answer", { role: "assistant", runId: run2 }, "rhythm-answer-2"),
        message("Third question", { runId: RunId.make("rhythm-run-3") }, "rhythm-user-3"),
      ],
      { runs: [] },
    );
    const rows = () =>
      [...screen.container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")].map(
        (row) => row.dataset.timelineRowId!,
      );
    await vi.waitFor(() => expect(rows().length).toBeGreaterThanOrEqual(5));

    const ids = rows();
    const ofUser = (n: number) => ids.findIndex((id) => id.includes(`rhythm-user-${n}`));
    const rowEl = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-timeline-row-id="${id}"]`)!;
    const answerText = (id: string) =>
      rowEl(id).querySelector<HTMLElement>("[data-thread-find-text]")!;
    // An answer leaves its footer line (30px) and 18px below it before the next bubble's row,
    // measured from the answer text down.
    for (const [answerId, n] of [
      ["rhythm-answer-1", 2],
      ["rhythm-answer-2", 3],
    ] as const) {
      const gap =
        rowEl(ids[ofUser(n)]!).getBoundingClientRect().top -
        answerText(ids.find((id) => id.includes(answerId))!).getBoundingClientRect().bottom;
      expect(gap, `gap before user message ${n}`).toBe(48);
    }
    // A work row followed by more of the same turn leaves the in-turn gap.
    const fold = ids.find((id) => id.startsWith("turn-fold:"))!;
    expect(rowPadding(screen.container, fold)).toBe(12);
  });

  it("starts the row after an answer's footer below the footer, not under its buttons", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const run1 = RunId.make("footer-run-1");
    await using screen = await renderTimeline(
      [
        message("Question", { runId: run1 }, "footer-user"),
        message("Answer", { role: "assistant", runId: run1 }, "footer-answer"),
        work("footer-next-tool", {
          runId: RunId.make("footer-run-2"),
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
      ],
      { runs: [] },
    );
    const footer = await vi.waitFor(() => {
      const found = screen.container.querySelector<HTMLElement>("[data-assistant-meta-footer]");
      if (!found) throw new Error("Missing footer");
      return found;
    });
    const rows = [...screen.container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")];
    const next = rows[rows.findIndex((row) => row.contains(footer)) + 1];
    if (!next) throw new Error("Missing the row after the answer");
    // The in-turn rhythm is 12px; the footer's buttons leave a little more.
    expect(next.getBoundingClientRect().top - footer.getBoundingClientRect().bottom).toBe(14);
  });

  it("leaves 18px between an answer's footer and the user message that follows it", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const run1 = RunId.make("footer-turn-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId: run1 }, "footer-turn-user"),
        message("Answer", { role: "assistant", runId: run1 }, "footer-turn-answer"),
        message("Next question", { runId: RunId.make("footer-turn-run-2") }, "footer-turn-next"),
      ],
      { runs: [] },
    );
    const footer = await vi.waitFor(() => {
      const found = screen.container.querySelector<HTMLElement>("[data-assistant-meta-footer]");
      if (!found) throw new Error("Missing footer");
      return found;
    });
    const next = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id$="footer-turn-next"]',
    )!;
    expect(next.getBoundingClientRect().top - footer.getBoundingClientRect().bottom).toBe(18);
  });

  it("keeps a user message's line of time and buttons 8px clear of the row after it", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const run1 = RunId.make("user-line-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId: run1 }, "user-line-user"),
        message("Answer", { role: "assistant", runId: run1 }, "user-line-answer"),
      ],
      { runs: [] },
    );
    const row = await vi.waitFor(() => {
      const found = screen.container.querySelector<HTMLElement>(
        '[data-timeline-row-id$="user-line-user"]',
      );
      if (!found) throw new Error("Missing user row");
      return found;
    });
    const buttons = row.querySelector<HTMLElement>("button")!.parentElement!;
    const next = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id$="user-line-answer"]',
    )!;
    expect(next.getBoundingClientRect().top - buttons.getBoundingClientRect().bottom).toBe(8);
  });

  it.each([
    { name: "copy only", rollback: false },
    { name: "edit from here and copy", rollback: true },
  ])(
    "sits a user message's time at the line's end at rest and beside its buttons on hover: $name",
    async ({ rollback }) => {
      await using _viewport = await desktopViewport();
      setup();
      const runId = RunId.make("time-run");
      await using screen = await renderTimeline(
        [
          message("Question", { runId, inputIntent: "turn_start" }, "time-user"),
          message("Answer", { role: "assistant", runId }, "time-answer"),
        ],
        rollback
          ? {
              runs: [],
              supportsConversationRollback: true,
              threadStartCheckpointReady: true,
              turnDiffSummaries: [
                {
                  runId,
                  checkpointTurnCount: 1,
                  checkpointRef: "checkpoint-1" as never,
                  status: "ready",
                  files: [],
                  assistantMessageId: MessageId.make("time-answer"),
                  completedAt: CREATED_AT,
                },
              ],
            }
          : { runs: [] },
      );
      const time = await vi.waitFor(() => {
        const found = screen.container.querySelector<HTMLElement>("[data-user-message-timestamp]");
        if (!found) throw new Error("Missing timestamp");
        return found;
      });
      const line = time.parentElement!;
      const buttons = [...line.querySelectorAll<HTMLElement>("button")];
      expect(buttons).toHaveLength(rollback ? 2 : 1);
      const group = buttons[0]!.parentElement!;
      // At rest neither shows; on hover both do, the time last at the end of the line.
      expect(Number(getComputedStyle(group).opacity)).toBe(0);
      expect(Number(getComputedStyle(time).opacity)).toBe(0);
      await userEvent.hover(
        screen.container.querySelector<HTMLElement>('[data-timeline-row-id$="time-user"]')!,
      );
      await expect.poll(() => Number(getComputedStyle(group).opacity)).toBe(1);
      await expect.poll(() => Number(getComputedStyle(time).opacity)).toBe(1);
      expect(time.getBoundingClientRect().left).toBeGreaterThanOrEqual(
        group.getBoundingClientRect().right,
      );
    },
  );

  it("sets the steps of an open fold just inside its rail in 12px muted type", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const runId = RunId.make("nest-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId }, "nest-user"),
        work("nest-tool", {
          runId,
          label: "Ran ls",
          command: "ls -la",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("Done listing the directory", { role: "assistant", runId }, "nest-final"),
      ],
      { runs: [] },
    );
    const heading = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => /^Worked for/.test(button.textContent ?? ""),
    )!;
    await click(heading);
    const row = screen.button("ls -la");
    const nest = row.closest<HTMLElement>("[data-work-log-nested]")!;
    expect(nest).not.toBeNull();
    expect(getComputedStyle(nest).borderInlineStartWidth).toBe("0px");
    expect(row.getBoundingClientRect().left).toBeLessThanOrEqual(
      heading.getBoundingClientRect().left + 22,
    );
    const label = [...row.querySelectorAll<HTMLElement>("*")].find(
      (element) => element.children.length === 0 && element.textContent?.includes("ls -la"),
    )!;
    expect(getComputedStyle(label).fontSize).toBe("12px");
  });

  it("caps a user bubble at 36rem in a wide lane and fills a phone-width lane", async () => {
    await using _viewport = await desktopViewport();
    setup();
    const long = "word ".repeat(300);
    const bubbleWidth = async (width: number) => {
      await using screen = await renderTimeline([message(long, {}, `cap-${width}`)], {}, { width });
      const row = screen.container.querySelector<HTMLElement>("[data-timeline-row-id]")!;
      const lane = row.getBoundingClientRect().width;
      const bubble = row.querySelector<HTMLElement>("[class*='bg-(--bubble)']")!;
      return { lane, bubble: bubble.getBoundingClientRect().width };
    };

    const wide = await bubbleWidth(1100);
    expect(wide.bubble).toBeLessThanOrEqual(576 + 1);
    const phone = await bubbleWidth(400);
    expect(phone.lane).toBeLessThan(480);
    expect(phone.bubble).toBeGreaterThanOrEqual(phone.lane - 1);
  });
});

describe("MessagesTimeline compact density", () => {
  it.each([
    { width: 340, pane: false, compact: true },
    { width: 570, pane: true, compact: true },
    { width: 570, pane: false, compact: false },
    { width: 900, pane: false, compact: false },
  ])(
    "hides the latest answer's footer until hover at $width px (layout pane: $pane)",
    async ({ width, pane, compact }) => {
      setup();
      const runId = RunId.make(`compact-run-${width}-${pane}`);
      await using screen = await renderTimeline(
        [
          message("Question", { runId }, "compact-user"),
          message(
            "Running the integration suite against the staging snapshot.",
            {
              role: "assistant",
              runId,
            },
            "compact-answer",
          ),
        ],
        {
          latestRun: { runId, status: "completed", startedAt: CREATED_AT, completedAt: CREATED_AT },
        },
        { width, pane },
      );
      const root = screen.container;
      const footer = await vi.waitFor(() => {
        const found = root.querySelector<HTMLElement>("[data-assistant-meta-footer]");
        expect(found).not.toBeNull();
        return found!;
      });
      expect(Number(getComputedStyle(footer).opacity)).toBe(compact ? 0 : 1);
      // Focus reveals it, so the actions stay reachable by keyboard.
      footer.querySelector<HTMLElement>("button")?.focus();
      await vi.waitFor(() => expect(Number(getComputedStyle(footer).opacity)).toBe(1));
      expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth + 1);
    },
  );
});

describe("MessagesTimeline failure card", () => {
  const failureEntry = (message: string): Entry =>
    work("failed-run", {
      label: "Provider error",
      tone: "error",
      itemType: "error",
      projectedItem: v2Item("error", {
        id: "failed-run",
        status: "failed",
        failure: { class: "provider", message, code: null, retryable: false },
      }),
    });
  const BUILD_CACHE_ERROR = "Build cache at 127.0.0.1:9 refused the connection (ECONNREFUSED)";

  it("shows the failure inline only while the composer is not showing it", async () => {
    setup();
    const timeline = (cardError: string | null) => (
      <ComposerFailureProvider value={{ error: cardError, limitRunId: null }}>
        <MessagesTimeline {...baseProps()} timelineEntries={[failureEntry(BUILD_CACHE_ERROR)]} />
      </ComposerFailureProvider>
    );
    await using withCard = await renderElement(timeline(BUILD_CACHE_ERROR));
    expect(withCard.container.querySelector('[data-v2-item-type="error"]')).toBeNull();
    expect(withCard.text()).not.toContain("ECONNREFUSED");

    // Once the card is dismissed the timeline carries the error, so it stays reachable.
    await using dismissed = await renderElement(timeline(null));
    await vi.waitFor(() =>
      expect(dismissed.container.querySelector('[data-v2-item-type="error"]')).not.toBeNull(),
    );
    expect(dismissed.text()).toContain("ECONNREFUSED");
  });

  it("leaves a usage limit to the composer's line while that run is the one it names", async () => {
    setup();
    const runId = RunId.make("limited-run");
    const limited = work("limited-run", {
      label: "Usage limit",
      tone: "error",
      itemType: "error",
      projectedItem: v2Item("error", {
        id: "limited-run",
        runId,
        status: "failed",
        failure: {
          class: "usage_limit",
          message: "You have hit your limit",
          code: null,
          retryable: false,
        },
      }),
    });
    const timeline = (limitRunId: RunId | null) => (
      <ComposerFailureProvider value={{ error: null, limitRunId }}>
        <MessagesTimeline {...baseProps()} timelineEntries={[limited]} />
      </ComposerFailureProvider>
    );
    await using shown = await renderElement(timeline(runId));
    expect(shown.text()).not.toContain("Usage limit reached");
    await using older = await renderElement(timeline(RunId.make("newer-run")));
    await vi.waitFor(() => expect(older.text()).toContain("Usage limit reached"));
  });
});

describe("MessagesTimeline running colour", () => {
  it("draws the live line's glyph in the running status ink and its label in the text ink", async () => {
    setup();
    const runId = RunId.make("running-ink-run");
    await using screen = await renderTimeline(
      [message("Question", { runId }, "running-ink-user")],
      {
        isWorking: true,
        activeTurnStartedAt: CREATED_AT,
        latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
      },
    );
    const probe = document.createElement("span");
    probe.style.color = "var(--status-running-ink)";
    screen.container.append(probe);
    const running = getComputedStyle(probe).color;
    const label = await vi.waitFor(() => {
      const found = [...screen.container.querySelectorAll<HTMLElement>("span")].find(
        (node) => node.textContent === "Working" && node.children.length === 0,
      );
      expect(found).toBeDefined();
      return found!;
    });
    expect(getComputedStyle(label).color).not.toBe(running);
    const glyph = screen.container.querySelector<SVGElement>("[data-streaming-glyph]")!;
    expect(getComputedStyle(glyph).color).toBe(running);
  });
});

describe("MessagesTimeline in-flight command row", () => {
  it.each([
    {
      title: "Run integration tests",
      command: "Run integration tests",
      expected: "Running command",
    },
    { title: "Ran command", command: "Ran command", expected: "Running command" },
    { title: "Run tests", command: "pnpm test --run", expected: "Running pnpm" },
  ])(
    "states one label for a running command $command titled $title",
    async ({ title, command, expected }) => {
      setup();
      const runId = RunId.make("inflight-run");
      await using screen = await renderTimeline(
        [
          message("Question", { runId }, "inflight-user"),
          work("inflight-tool", {
            runId,
            label: title,
            command,
            rawCommand: command,
            toolTitle: title,
            tone: "tool",
            itemType: "command_execution",
            toolLifecycleStatus: "inProgress",
          }),
        ],
        {
          isWorking: true,
          runningRunId: runId,
          latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
        },
      );
      await vi.waitFor(() => expect(screen.text()).toContain(expected));
      expect(screen.text()).not.toMatch(/Running (Ran|Run)\b/);
    },
  );
});

describe("MessagesTimeline tool call visibility", () => {
  // The three tools are what each mode keeps or hides; the approval and the failed call are
  // things the user must act on or see, so they stay in every mode.
  const EXPECTED: Record<
    ToolCallVisibility,
    { readonly okCall: boolean; readonly failedCall: boolean }
  > = {
    showAll: { okCall: true, failedCall: true },
    hideSuccessful: { okCall: false, failedCall: true },
    hideAll: { okCall: false, failedCall: true },
    zen: { okCall: false, failedCall: true },
  };

  it.each(Object.keys(EXPECTED) as ToolCallVisibility[])(
    "%s keeps approvals and failures visible",
    async (mode) => {
      setup();
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: mode });
      onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
      const fixture = makeStreamingTimelineFixture();
      const source = fixture.visibleTurnItems[4]!;
      if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
      const requestId = RuntimeRequestId.make("visibility-approval");
      const approval: PendingApproval = {
        requestId,
        requestKind: "command",
        createdAt: fixture.time(6),
        detail: "approval-needed-command",
        responseCapability: "live",
      };
      const approvalEntries = deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          {
            ...source,
            sourceItemId: TurnItemId.make("visibility-approval-item"),
            item: {
              ...source.item,
              id: TurnItemId.make("visibility-approval-item"),
              type: "approval_request" as const,
              status: "waiting" as const,
              requestId,
              requestKind: approval.requestKind,
              prompt: approval.detail,
            },
          },
        ],
        optimisticMessages: [],
      });
      const runId = fixture.runId;
      const toolEntry = (id: string, command: string, status: "completed" | "failed") =>
        work(id, {
          runId,
          label: "Ran command",
          command,
          tone: status === "failed" ? "error" : "tool",
          itemType: "command_execution",
          toolLifecycleStatus: status,
        });
      await using screen = await renderElement(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("Question", { runId: null }, "visibility-user"),
            toolEntry("visibility-ok", "list-files-ok", "completed"),
            toolEntry("visibility-failed", "broken-command-failed", "failed"),
            ...approvalEntries,
          ]}
          pendingApprovals={[approval]}
          canOperateThread
          onRespondToApproval={async () => {}}
          isWorking
          runningRunId={runId}
        />,
      );
      await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
      await expect.element(screen.getByText("approval-needed-command")).toBeVisible();
      await expect.element(screen.getByText("Question")).toBeVisible();
      const { okCall, failedCall } = EXPECTED[mode];
      await vi.waitFor(() => {
        const text = screen.text();
        expect(
          {
            failedCall: text.includes("broken-command-failed"),
            okCall: text.includes("list-files-ok"),
          },
          text,
        ).toEqual({ okCall, failedCall });
      });
    },
  );

  it.each([
    ["showAll", true],
    ["hideSuccessful", true],
    ["hideAll", false],
    ["zen", false],
  ] as const)("%s: a call still running is shown = %s", async (mode, shown) => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, toolCallVisibility: mode });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const runId = RunId.make("visibility-running-run");
    await using screen = await renderTimeline(
      [
        message("Question", { runId: null }, "visibility-running-user"),
        work("visibility-running", {
          runId,
          label: "Ran command",
          command: "still-running-call",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "inProgress",
        }),
      ],
      { isWorking: true, runningRunId: runId },
    );
    await expect.element(screen.getByText("Question")).toBeVisible();
    await vi.waitFor(() => {
      expect(screen.text().includes("still-running-call"), screen.text()).toBe(shown);
    });
  });
});

describe("MessagesTimeline reply to a response", () => {
  const assistantEntries = (text: string, overrides = {}) => [
    message("Question", {}, "question"),
    message(text, { role: "assistant", ...overrides }, "answer"),
  ];

  it("quotes a short response whole when Reply is pressed", async () => {
    const onReplyToResponse = vi.fn(() => true);
    await using screen = await renderTimeline(assistantEntries("Done. I added clamp."), {
      onReplyToResponse,
    });
    await click(screen.button("Reply to this response"));
    const [citation] = onReplyToResponse.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(citation).toMatchObject({
      version: 1,
      environmentId: "environment-local",
      messageId: "answer",
      text: "Done. I added clamp.",
      start: 0,
      prefix: "",
      suffix: "",
    });
    expect(String(citation.threadId)).toMatch(/^thread-/);
  });

  it("quotes only the opening of a long response", async () => {
    const onReplyToResponse = vi.fn(() => true);
    const long = `${"word ".repeat(200)}tail`;
    await using screen = await renderTimeline(assistantEntries(long), { onReplyToResponse });
    await click(screen.button("Reply to this response"));
    const [citation] = onReplyToResponse.mock.calls[0] as unknown as [{ text: string }];
    expect(citation.text.length).toBeLessThanOrEqual(300);
    expect(long.startsWith(citation.text)).toBe(true);
  });

  it("offers no Reply without a handler, while streaming, or for an empty response", async () => {
    await using plain = await renderTimeline(assistantEntries("Done."));
    expect(plain.buttons("Reply to this response")).toHaveLength(0);
    await plain.rerender(
      <MessagesTimeline
        {...baseProps()}
        onReplyToResponse={() => true}
        timelineEntries={assistantEntries("Partial", { streaming: true })}
      />,
    );
    expect(plain.buttons("Reply to this response")).toHaveLength(0);
    await plain.rerender(
      <MessagesTimeline
        {...baseProps()}
        onReplyToResponse={() => true}
        timelineEntries={assistantEntries("   ")}
      />,
    );
    expect(plain.buttons("Reply to this response")).toHaveLength(0);
  });

  it("shows a sent quote as a card instead of raw link text", async () => {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("answer"),
      text: "Done. I added clamp.",
      start: 0,
      end: 20,
      prefix: "",
      suffix: "",
    });
    await using screen = await renderTimeline([message(`${quote}\n\nwhy there?`, {}, "reply")]);
    const card = screen.container.querySelector("[data-assistant-citation-card]");
    expect(card?.textContent).toBe("Done. I added clamp.");
    expect(screen.text()).toContain("why there?");
    expect(screen.text()).not.toContain("houston-citation");
  });
});

describe("MessagesTimeline language", () => {
  it("shows the empty state in English by default", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    await using _screen = await renderTimeline([]);
    await expect.element(page.getByText("No messages yet", { exact: true })).toBeVisible();
  });

  it("shows the empty state in Brazilian Portuguese", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, language: "pt-BR" });
    try {
      await using _screen = await renderTimeline([]);
      await expect.element(page.getByText("Nenhuma mensagem ainda", { exact: true })).toBeVisible();
      await expect
        .element(page.getByText("Envie uma mensagem para iniciar a conversa."))
        .toBeVisible();
    } finally {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    }
  });
});

describe("MessagesTimeline conversation reading", () => {
  const runId = RunId.make("run-1");
  const at = (second: number) => DateTime.makeUnsafe(Date.parse(CREATED_AT) + second * 1000);
  const item = (type: string, second: number, fields: Record<string, unknown>) =>
    v2Item(type, {
      id: `${type}-${second}`,
      ordinal: second,
      startedAt: at(second),
      completedAt: at(second + 1),
      updatedAt: at(second + 1),
      ...fields,
    });
  const asks = (second: number, text: string, inputIntent = "turn_start") =>
    item("user_message", second, {
      messageId: MessageId.make(`user-${second}`),
      text,
      attachments: [],
      inputIntent,
      createdBy: "user",
      creationSource: "web",
    });
  const says = (second: number, text: string) =>
    item("assistant_message", second, {
      messageId: MessageId.make(`assistant-${second}`),
      text,
      streaming: false,
    });
  const runs = (second: number, input: string, fields: Record<string, unknown> = {}) =>
    item("command_execution", second, { input, output: "", exitCode: 0, ...fields });
  const entriesOf = (items: ReadonlyArray<never>) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: items,
      optimisticMessages: [],
    });
  const run = (status: "completed" | "running" | "failed") => ({
    latestRun: {
      runId,
      status,
      startedAt: CREATED_AT,
      completedAt: status === "running" ? null : CREATED_AT,
    },
    isWorking: status === "running",
    runningRunId: status === "running" ? runId : null,
    activeTurnStartedAt: status === "running" ? CREATED_AT : null,
  });

  it("keeps a compaction and a notice inside the open fold's rail, between the steps", async () => {
    setup();
    await using screen = await renderTimeline(
      entriesOf([
        asks(0, "Do it"),
        runs(1, "ls", { title: "List the folder" }),
        item("compaction", 2, { driver: "claudeAgent" }),
        item("system_notice", 3, { message: "Notion did not connect", level: "warning" }),
        runs(4, "pwd", { title: "Show the folder" }),
        says(5, "Done."),
      ]),
      run("completed"),
    );
    await click(screen.button(/^Worked for/));
    const rows = [...screen.container.querySelectorAll("[data-turn-fold-rail]")].map(
      (rail) => rail.textContent ?? "",
    );
    expect(rows.some((text) => text.includes("Context compacted"))).toBe(true);
    expect(rows.some((text) => text.includes("Notion did not connect"))).toBe(true);
    expect(screen.text()).not.toContain("Used");
  });

  it("says a run of steps in one sentence, and names each command once opened", async () => {
    setup();
    await using screen = await renderTimeline(
      entriesOf([
        asks(0, "Do it"),
        item("file_change", 1, { fileName: "a.ts", additions: 1, deletions: 0 }),
        item("file_change", 2, { fileName: "b.ts", additions: 2, deletions: 1 }),
        runs(3, "rg -n h-10", { title: "Find fixed heights" }),
        says(4, "Done."),
      ]),
      run("completed"),
    );
    await click(screen.button(/^Worked for/));
    const group = await vi.waitFor(() => screen.button("Edited 2 files and ran 1 command"));
    expect(screen.text()).not.toContain("Find fixed heights");
    await click(group);
    await vi.waitFor(() => expect(screen.text()).toContain("Find fixed heightsrg -n h-10"));
  });

  it("ends the open fold's rail with its last row and keeps the gap before the answer", async () => {
    setup();
    await using screen = await renderTimeline(
      entriesOf([
        asks(0, "Do it"),
        runs(1, "ls", { title: "List files" }),
        says(2, "Checking."),
        runs(3, "rg -n h-10", { title: "Find fixed heights" }),
        says(4, "Done."),
      ]),
      run("completed"),
    );
    await click(screen.button(/^Worked for/));
    const rail = [...screen.container.querySelectorAll<HTMLElement>("[data-turn-fold-rail]")].at(
      -1,
    )!;
    const last = rail.querySelector<HTMLElement>(".group\\/timeline-row")!;
    const answer = [
      ...screen.container.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
    ].find((row) => row.textContent?.includes("Done."))!;
    expect(rail.textContent).toContain("Find fixed heights");
    expect(rail.getBoundingClientRect().bottom).toBe(last.getBoundingClientRect().bottom);
    expect(answer.getBoundingClientRect().top - rail.getBoundingClientRect().bottom).toBe(12);
  });

  it("marks where a steer landed and keeps the steered message under the request", async () => {
    setup();
    await using screen = await renderTimeline(
      entriesOf([
        asks(0, "Do it"),
        runs(1, "ls"),
        asks(2, "Also the light theme", "steer"),
        runs(3, "pwd"),
        says(4, "Done."),
      ]),
      run("completed"),
    );
    expect(screen.text()).toContain("Steered");
    // The mark shares the line the hover actions need, so a steer is no taller than a request.
    const middle = (element: Element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return (top + bottom) / 2;
    };
    const mark = screen.container.querySelector("[data-user-message-intent]")!;
    const time = mark.parentElement!.querySelector("[data-user-message-timestamp]")!;
    expect(middle(mark)).toBeCloseTo(middle(time), 0);
    await click(screen.button(/^Worked for/));
    expect(screen.text()).toContain("You steered");
  });

  it("shows the running command's last two output lines on the one live line", async () => {
    setup();
    await using screen = await renderTimeline(
      entriesOf([
        asks(0, "Do it"),
        runs(1, "pnpm test", {
          title: "Run the tests",
          status: "running",
          completedAt: null,
          output: "first line\nsecond line\nthird line",
        }),
      ]),
      run("running"),
    );
    const live = screen.container.querySelectorAll('[data-timeline-row-kind="working"]');
    expect(live).toHaveLength(1);
    expect(live[0]!.textContent).toContain("Run the tests");
    expect(live[0]!.textContent).toContain("second line");
    expect(live[0]!.textContent).toContain("third line");
    expect(live[0]!.textContent).not.toContain("first line");
  });

  it("ends a failed run with one card that copies the reason and tries again", async () => {
    setup();
    const onRetry = vi.fn();
    await using screen = await renderTimeline(
      entriesOf([
        asks(0, "Do it"),
        item("error", 1, {
          status: "failed",
          failure: {
            class: "provider_error",
            message: "The connection closed (code 1006).",
            code: null,
            retryable: true,
          },
        }),
      ]),
      { ...run("failed"), failedRunRetry: { runId, onRetry } },
    );
    expect(screen.text()).toContain("The connection closed (code 1006).");
    expect(screen.buttons("Copy the error")).toHaveLength(1);
    await click(screen.button("Try again"));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows attached files as their own cards with a size, outside the bubble", async () => {
    setup();
    await using screen = await renderTimeline(
      entriesOf([
        item("user_message", 0, {
          messageId: MessageId.make("user-files"),
          text: "Read these notes",
          attachments: [
            {
              type: "file",
              id: "notes",
              name: "notes.pdf",
              mimeType: "application/pdf",
              sizeBytes: 842_000,
            },
          ],
          inputIntent: "turn_start",
          createdBy: "user",
          creationSource: "web",
        }),
      ]),
    );
    await act(async () => {});
    const bubble = screen.container.querySelector("[data-user-message-bubble]")!;
    expect(bubble.textContent).not.toContain("notes.pdf");
    expect(screen.text()).toContain("822 KB");
  });
});
