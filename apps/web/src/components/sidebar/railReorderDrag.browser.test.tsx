import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { membershipKeyOf } from "../../layout/threadMembership";
import { clearThreadSelection } from "../../threads/sidebarModel";
import { beginThreadDragAt, endThreadDrag } from "../../threads/threadDrag";
import { cancelLayoutDrag } from "../../layout/layoutDrag";
import { configureMotion } from "../../motion/registry";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { FULL_ROW_SETTINGS } from "../../../test/classicRowLayout";
import { act, render } from "../../../test/render";
import { ThreadContextDragGhost } from "../chat/ThreadContextDragGhost";
import { ThreadDragOverlay } from "../ui/thread-drag-overlay";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarWorkspaceGroup, type RailOrder } from "./ThreadSidebar";
import type { SidebarWorkspaceSection } from "./sidebarWorkspaceSections";

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => []) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "env-1") as never,
  useEnvironmentMachines: (() => new Map()) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsAutoSettleOptOut: () => true,
  useServerConfigs: () => new Map(),
}));

function thread(id: string): EnvironmentThreadShell {
  return {
    id,
    environmentId: "env-1",
    projectId: "project-1",
    title: `Thread ${id}`,
    branch: null,
    pullRequests: [],
    branchPullRequest: null,
    providerInstanceId: "claude",
    snoozedUntil: null,
    settledOverride: null,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    autoSettleDisabledAt: null,
    lastVisitedAt: null,
    unsettledAt: null,
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: id,
      sideChat: false,
    },
  } as unknown as EnvironmentThreadShell;
}

type Drop = (source: unknown, workspaceId: string) => void;

function section(workspaceId: string, name: string): SidebarWorkspaceSection {
  return {
    workspaceId,
    name,
    pinned: false,
    hidden: false,
    empty: false,
    threads: [],
    needsYouThreads: [],
  };
}

function Group({
  workspaceId,
  threads = [],
  railOrder,
  onDrop,
}: {
  workspaceId: string;
  threads?: ReadonlyArray<EnvironmentThreadShell>;
  railOrder: RailOrder;
  onDrop: Drop;
}) {
  return (
    <SidebarWorkspaceGroup
      section={{ ...section(workspaceId, workspaceId), threads, empty: threads.length === 0 }}
      query=""
      open={false}
      collapsed={false}
      onToggleCollapsed={() => {}}
      previousWorkspaceId={null}
      nextWorkspaceId={null}
      hiddenWorkspaces={[]}
      moveTargetsSignature=""
      focusedThreadKey={null}
      providerEntriesByEnvironment={new Map()}
      projectTitleOf={() => "Houston"}
      nowIso="2026-01-01T00:00:00.000Z"
      selection={clearThreadSelection()}
      runningSubagents={new Map()}
      dragging={null}
      reorder={{ drag: null, begin: () => {} }}
      onOpenThread={() => {}}
      onSelectThread={() => {}}
      onCloseThread={() => {}}
      onHoldThread={() => {}}
      onPickHoldTime={async () => null}
      onDropOnWorkspace={onDrop}
      onCreateWorkspace={() => {}}
      onCreateThread={() => {}}
      onRenameThread={() => {}}
      onSetAutoClose={() => {}}
      workspaceMoveFor={() => undefined}
      handleNewThread={async () => null}
      railOrder={railOrder}
    />
  );
}

const WORKSPACES = {
  "ws-a": ["x", "y", "z"].map(thread),
  "ws-b": ["p", "q"].map(thread),
  "ws-empty": [],
};

function Rail({ onDrop, sort }: { onDrop: Drop; sort: RailOrder["sort"] }) {
  const all = Object.values(WORKSPACES).flat();
  const railOrder: RailOrder = {
    sort,
    threadOf: (id) => all.find((candidate) => candidate.id === id),
  };
  return (
    <TooltipProvider delay={0}>
      <div style={{ width: 260 }}>
        {Object.entries(WORKSPACES).map(([id, threads]) => (
          <Group
            key={id}
            workspaceId={id}
            threads={threads}
            railOrder={railOrder}
            onDrop={onDrop}
          />
        ))}
      </div>
      <ThreadContextDragGhost />
      <ThreadDragOverlay />
    </TooltipProvider>
  );
}

const sectionOf = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-workspace-key="${id}"]`)!;
const rowOf = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-rail-row-key="${membershipKeyOf("env-1", id)}"]`)!;
const gapOf = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-rail-gap]");
/** The keys of a workspace's drawn rows and gap, in order. */
const layoutOf = (container: HTMLElement, id: string) =>
  Array.from(
    sectionOf(container, id).querySelectorAll<HTMLElement>("[data-rail-row-key], [data-rail-gap]"),
  ).map((element) =>
    element.hasAttribute("data-rail-gap")
      ? "gap"
      : (element.querySelector("[data-thread-key]")?.textContent?.match(/Thread (\w+)/)?.[1] ??
        "?"),
  );

function firePointer(type: string, point: { x: number; y: number }, pointerId = 1) {
  window.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId,
      button: 0,
      clientX: point.x,
      clientY: point.y,
    }),
  );
}
const press = (key: string) =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

const card = (workspaceId: string, threadId: string) => ({
  workspaceId,
  threadId,
  environmentId: "env-1",
  projectId: "project-1",
  title: `Thread ${threadId}`,
});

const lowerHalf = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.bottom - 4 };
};
const upperHalf = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + 4 };
};

/** Starts the drag away from every slot, then moves to `where` once the lifted row has closed. */
async function dragTo(
  container: HTMLElement,
  source: ReturnType<typeof card>,
  where: (container: HTMLElement) => { x: number; y: number },
) {
  await act(() => beginThreadDragAt(source, { x: 900, y: 900 }, 1));
  await act(() => firePointer("pointermove", where(container)));
}

const cleanUp = () => ({
  [Symbol.dispose]: () => {
    endThreadDrag();
    cancelLayoutDrag();
    configureMotion({ off: false });
  },
});

beforeEach(() => __setClientSettingsForTests(FULL_ROW_SETTINGS));

describe("lifting a card over a workspace's rows", () => {
  it("opens a gap at the slot under the pointer and closes the card's own slot", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    await using screen = await render(<Rail onDrop={vi.fn()} sort="grid" />);
    await dragTo(screen.container, card("ws-a", "x"), (c) => lowerHalf(rowOf(c, "z")));

    expect(layoutOf(screen.container, "ws-a")).toEqual(["x", "y", "z", "gap"]);
    expect(rowOf(screen.container, "x").offsetHeight).toBe(0);
    expect(document.querySelector("[data-thread-drag-lift]")).not.toBeNull();
  });

  it("drops with the slot, and a same-workspace drop is a target only under the grid sort", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} sort="grid" />);
    await dragTo(screen.container, card("ws-a", "x"), (c) => lowerHalf(rowOf(c, "y")));
    await act(() => firePointer("pointerup", lowerHalf(rowOf(screen.container, "y"))));
    expect(onDrop).toHaveBeenCalledWith(card("ws-a", "x"), "ws-a", { index: 1 });
  });

  it("leaves a time-sorted workspace's own rows no target", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} sort="updated_at" />);
    await dragTo(screen.container, card("ws-a", "x"), (c) => lowerHalf(rowOf(c, "z")));
    expect(gapOf(screen.container)).toBeNull();
    expect(sectionOf(screen.container, "ws-a").hasAttribute("data-drop-over")).toBe(false);
    await act(() => firePointer("pointerup", lowerHalf(rowOf(screen.container, "z"))));
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("opens the gap in another workspace at the half of the row the pointer is in", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    await using screen = await render(<Rail onDrop={vi.fn()} sort="grid" />);
    await dragTo(screen.container, card("ws-a", "x"), (c) => upperHalf(rowOf(c, "q")));
    expect(layoutOf(screen.container, "ws-b")).toEqual(["p", "gap", "q"]);
    expect(layoutOf(screen.container, "ws-a")).toEqual(["x", "y", "z"]);
  });

  it("closes the source workspace's slot once the rows have slid, so no empty band stays behind", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: false });
    await using screen = await render(<Rail onDrop={vi.fn()} sort="grid" />);
    const section = sectionOf(screen.container, "ws-a");
    const next = sectionOf(screen.container, "ws-b");
    const rowHeight = rowOf(screen.container, "y").offsetHeight;
    const before = next.getBoundingClientRect().top;
    await dragTo(screen.container, card("ws-a", "x"), (c) => upperHalf(rowOf(c, "q")));
    // The next section moves up by the row that left, whatever the rows' slide did meanwhile.
    await vi.waitFor(() => {
      const rows = section.querySelector<HTMLElement>("[data-slot=animated-height]")!;
      expect(rows.getBoundingClientRect().height).toBe(
        rows.firstElementChild!.getBoundingClientRect().height,
      );
      expect(Math.round(before - next.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
        rowHeight,
      );
    });
  });

  it("takes the gap and the lifted card away on Escape", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} sort="grid" />);
    await dragTo(screen.container, card("ws-a", "x"), (c) => lowerHalf(rowOf(c, "q")));
    expect(gapOf(screen.container)).not.toBeNull();
    await act(() => press("Escape"));
    expect(gapOf(screen.container)).toBeNull();
    expect(rowOf(screen.container, "x").offsetHeight).toBeGreaterThan(0);
    expect(document.querySelector("[data-thread-drag-lift]")).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("draws the slot as unfilled empty space, with the lifted card as the only highlight", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    await using screen = await render(<Rail onDrop={vi.fn()} sort="grid" />);
    await dragTo(screen.container, card("ws-a", "x"), (c) => lowerHalf(rowOf(c, "z")));

    const gap = gapOf(screen.container)!;
    expect(gap.offsetHeight).toBeGreaterThan(0);
    expect(getComputedStyle(gap).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(gap).borderTopWidth).toBe("0px");
  });

  it("outlines an empty workspace's row, dashed while a drag is on and tinted as the target", async () => {
    using _cleanup = cleanUp();
    configureMotion({ off: true });
    await using screen = await render(<Rail onDrop={vi.fn()} sort="grid" />);
    const emptyRow = () =>
      sectionOf(screen.container, "ws-empty").querySelector<HTMLElement>(
        "[data-workspace-empty-label]",
      )!.parentElement!;
    await act(() => beginThreadDragAt(card("ws-a", "x"), { x: 900, y: 900 }, 1));
    expect(getComputedStyle(emptyRow()).borderStyle).toBe("dashed");
    expect(getComputedStyle(emptyRow()).borderTopWidth).toBe("1px");
    expect(getComputedStyle(emptyRow()).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    await act(() => firePointer("pointermove", lowerHalf(emptyRow().querySelector("span")!)));
    expect(sectionOf(screen.container, "ws-empty").hasAttribute("data-drop-over")).toBe(true);
    expect(getComputedStyle(emptyRow()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("shows the tab chip, not the card, when the pointer is over no slot", async () => {
    using _cleanup = cleanUp();
    await using _screen = await render(<Rail onDrop={vi.fn()} sort="grid" />);
    await act(() => beginThreadDragAt(card("ws-a", "x"), { x: 900, y: 900 }, 1));
    expect(
      document
        .querySelector("[data-thread-drag-lift] > [data-lift-mode]")
        ?.getAttribute("data-lift-mode"),
    ).toBe("chip");
    expect(document.querySelector("[data-layout-drag-ghost]")).not.toBeNull();
  });
});
