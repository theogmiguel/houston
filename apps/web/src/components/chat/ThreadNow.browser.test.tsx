import type { OrchestrationV2PendingBackgroundTask, ThreadId } from "@houston-app/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { backgroundWorkNowItem } from "./ThreadActivityBanners";
import { ThreadNow } from "./ThreadNow";
import { IN_TURN_GAP_ABOVE_CLASS } from "./timelineSpacing";

const THREAD_ID = "thread-parent" as ThreadId;
const capturesEnabled = import.meta.env.VITE_HOUSTON_CAPTURES === "1";
const SHOT_DIR = (import.meta.env.VITE_THREAD_NOW_SHOT_NAME as string | undefined) ?? "thread-now";

function subagent(
  index: number,
  description: string,
  childThreadId?: ThreadId,
): OrchestrationV2PendingBackgroundTask {
  return {
    kind: "subagent",
    taskId: `task-${index}`,
    description,
    awaited: true,
    ...(childThreadId === undefined ? {} : { childThreadId }),
  };
}

const THREE_SUBAGENTS = [
  subagent(1, "UI feedback A: composer + model picker"),
  subagent(2, "UI feedback B: header, Tidy, panel title, rail counts"),
  subagent(3, "UI feedback C: timeline rows"),
];

/** The app's translator interpolates `{name}`; the test's does the same without a catalogue. */
function translate(source: string, params?: Readonly<Record<string, string | number>>): string {
  if (params === undefined) return source;
  return source.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
}

function work(tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) {
  return backgroundWorkNowItem({
    threadId: THREAD_ID,
    tasks,
    turnItems: [],
    stopDisabled: false,
    stopping: false,
    onStop: async () => undefined,
    onOpenThread: () => undefined,
    translate,
  });
}

function mount(tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) {
  return render(
    <div data-testid="lane" className="w-[880px] bg-background">
      <div data-testid="footer" className="h-6 text-xs">
        Claude · Opus 5.5 0:49
      </div>
      <ThreadNow attention={null} work={work(tasks)} syncPhase={null} goal={null} />
    </div>,
    { router: false },
  );
}

function line(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>("[data-thread-now-line]");
  if (!element) throw new Error("ThreadNow line is not rendered");
  return element;
}

it("leaves the in-turn gap above the row", async () => {
  await using screen = await mount(THREE_SUBAGENTS);
  const row = line(screen.container);
  expect(IN_TURN_GAP_ABOVE_CLASS).toBe("pt-3");
  expect(parseFloat(getComputedStyle(row).paddingTop)).toBe(12);
});

it("titles several subagents without joining their names", async () => {
  await using screen = await mount(THREE_SUBAGENTS);
  const text = line(screen.container).textContent ?? "";
  expect(text).toContain("Waiting on 3 subagents");
  expect(text).not.toContain("UI feedback A");
  expect(text).not.toContain("UI feedback B");
});

it("lists each child on its own line behind the details button", async () => {
  await using _screen = await mount(THREE_SUBAGENTS);
  await userEvent.click(page.getByRole("button", { name: /Show details/ }));
  const items = Array.from(document.querySelectorAll<HTMLElement>("[data-thread-now-detail]"));
  expect(items.map((item) => item.textContent)).toEqual([
    "UI feedback A: composer + model picker",
    "UI feedback B: header, Tidy, panel title, rail counts",
    "UI feedback C: timeline rows",
  ]);
  const tops = items.map((item) => item.getBoundingClientRect().top);
  expect(new Set(tops).size).toBe(3);
});

it("keeps a single task as one line with its own details", async () => {
  await using screen = await mount([subagent(1, "UI feedback A: composer")]);
  const text = line(screen.container).textContent ?? "";
  expect(text).toContain("Waiting on");
  expect(text).toContain("UI feedback A: composer");
  expect(text).toContain("Stop");
  expect(document.querySelector("[data-thread-now-detail]")).toBeNull();
});

it("keeps the details button and Stop on the text's line", async () => {
  await using screen = await mount(THREE_SUBAGENTS);
  const row = line(screen.container);
  const title = row.querySelector<HTMLElement>("[data-thread-now-title]");
  const details = page.getByRole("button", { name: /Show details/ }).element();
  const stop = page.getByRole("button", { name: "Stop" }).element();
  if (!title) throw new Error("title is not rendered");
  const mid = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };
  expect(Math.abs(mid(details) - mid(title))).toBeLessThanOrEqual(1);
  expect(Math.abs(mid(stop) - mid(title))).toBeLessThanOrEqual(1.5);
  const gaps = [
    details.getBoundingClientRect().left - title.getBoundingClientRect().right,
    stop.getBoundingClientRect().left - details.getBoundingClientRect().right,
  ];
  for (const gap of gaps) expect(gap).toBeLessThanOrEqual(12);
});

it("counts only subagents in the title and opens each from its own row", async () => {
  const opened: ThreadId[] = [];
  const tasks = [
    subagent(1, "Review the auth flow", "child-1" as ThreadId),
    subagent(2, "Check the migration", "child-2" as ThreadId),
    { taskId: "watch", kind: "monitor", description: "Live updates" } as const,
  ];
  await using screen = await render(
    <div data-testid="lane" className="w-[880px] bg-background">
      <ThreadNow
        attention={null}
        work={backgroundWorkNowItem({
          threadId: THREAD_ID,
          tasks,
          turnItems: [],
          stopDisabled: false,
          stopping: false,
          onStop: async () => undefined,
          onOpenThread: (threadId) => opened.push(threadId),
          translate,
        })}
        syncPhase={null}
        goal={null}
      />
    </div>,
    { router: false },
  );
  expect(line(screen.container).textContent).toContain("Waiting on 2 subagents");
  expect(line(screen.container).textContent).not.toContain("monitor");

  await userEvent.click(page.getByRole("button", { name: /Show details/ }));
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-thread-now-detail]"));
  expect(rows.map((row) => row.textContent)).toEqual([
    "Review the auth flowOpen",
    "Check the migrationOpen",
    "Live updates",
  ]);
  const opens = page.getByRole("button", { name: /^Open/ }).all();
  expect(opens.map((button) => button.element().getAttribute("aria-label"))).toEqual([
    "Open Review the auth flow",
    "Open Check the migration",
  ]);
  await userEvent.click(opens[1]!);
  expect(opened).toEqual(["child-2"]);
});

it.skipIf(!capturesEnabled)("captures three subagents in both themes", async () => {
  for (const theme of ["dark", "light"] as const) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    await using screen = await mount(THREE_SUBAGENTS);
    await page.screenshot({
      element: screen.getByTestId("lane").element(),
      path: `../../../../../.slice/captures/${SHOT_DIR}-${theme}.png`,
    });
  }
  document.documentElement.classList.remove("dark");
});

it.skipIf(!capturesEnabled)("captures subagents beside a watcher in both themes", async () => {
  const tasks = [
    subagent(1, "Review the auth flow", "child-1" as ThreadId),
    subagent(2, "Check the migration", "child-2" as ThreadId),
    {
      taskId: "watch",
      kind: "monitor",
      description: "Live updates · auto-armed on publish",
    } as const,
  ];
  for (const theme of ["dark", "light"] as const) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    await page.viewport(1000, 280);
    await using screen = await mount(tasks);
    // The details popup is portalled to the body, outside the lane, so the capture cannot crop
    // to the lane. Padding on the render container (where a margin on the lane would collapse
    // through it) keeps the lane's first line and left edge inside the viewport; with the line
    // this high the popup flips below it instead of opening over the line above.
    screen.container.style.padding = "32px 0 0 48px";
    await userEvent.click(page.getByRole("button", { name: /Show details/ }));
    await expect
      .element(page.getByRole("button", { name: "Open Review the auth flow" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Open Check the migration" }))
      .toBeVisible();
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-thread-now-detail]"));
    expect(rows.map((row) => row.textContent)).toEqual([
      "Review the auth flowOpen",
      "Check the migrationOpen",
      "Live updates · auto-armed on publish",
    ]);
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
    }
    await page.screenshot({
      path: `../../../../../.slice/captures/${SHOT_DIR}-mixed-${theme}.png`,
    });
  }
  document.documentElement.classList.remove("dark");
});
