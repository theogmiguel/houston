// Retention captures for the owner's look: the whole app (AppRoot with its router) against the
// in-process environment in fakeEnvironment.ts. Each test drives one flow and writes a PNG through
// the renders project's writeCapture command; run it with HOUSTON_CAPTURE_DIR set.
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { RunId, ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { trimCommandOutput } from "@houston-app/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  advertiseCapabilities,
  commandItem,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  setFakeSettings,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { loadEmptyLayout } from "./loadedLayout";
import { act, render } from "./render";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    writeCapture: (name: string) => Promise<void>;
  }
}

// The socket is the only fake layer: client-runtime's driver hands every connection the
// in-process session. A string path, since a typed import pulls client-runtime's sources
// into this project, and imports inside, since the factory runs before this file's own.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
const FULL_OUTPUT = Array.from(
  { length: 400 },
  (_, index) => `line ${index}: ${"x".repeat(40)}`,
).join("\n");
// The same trim the server applies, from the same shared function, so the after capture is
// exactly the before output trimmed in place (not a hand-written lookalike).
const TRIMMED = trimCommandOutput(FULL_OUTPUT);
if (TRIMMED === null) throw new Error("The capture fixture must be over the trim threshold");

const withCommand = (name: string, fields: Parameters<typeof commandItem>[4]): FakeThread => {
  const history = threadWithHistory(name, 1);
  const id = ThreadId.make(name);
  return {
    ...history,
    items: [
      ...history.items,
      commandItem(id, RunId.make(`${name}-run-0`), `${name}-command`, 10, fields),
    ],
  };
};

const THREAD = "retention-thread";
// Settled months before the capture, so a one-day retention cutoff makes it eligible.
const SETTLED = { settledOverride: "settled" as const, settledAt: AT };
const BEFORE = { ...withCommand(THREAD, { output: FULL_OUTPUT, exitCode: 0 }), ...SETTLED };
// What the pass stores for that item: the same head, note and tail, with the marker.
const AFTER = {
  ...withCommand(THREAD, {
    output: TRIMMED.output,
    exitCode: 0,
    outputTrimmed: { originalBytes: TRIMMED.originalBytes, trimmedAt: AT },
  }),
  ...SETTLED,
};

installFakeEnvironment([BEFORE]);
loadEmptyLayout();
// Desktop-sized, so the settings column and the timeline lay out as in the app.
await page.viewport(1400, 900);
// A returning user: the first-run gate would otherwise wait on onboarding evidence.
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

type MountedApp = {
  screen: Awaited<ReturnType<typeof render>>;
  router: ReturnType<typeof getRouter>;
};
// One app at a time: a leftover container would sit above the next mount in the screenshot.
let mountedApp: MountedApp | undefined;

async function mountApp(path: string): Promise<MountedApp> {
  await mountedApp?.screen[Symbol.asyncDispose]();
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  mountedApp = { screen, router };
  return mountedApp;
}

const TRIM_ROW = "Trim command output of settled threads";

/** Scrolls until the row is inside the viewport and stays there across a layout frame. */
async function scrollIntoViewSettled(element: Element, block: ScrollLogicalPosition = "center") {
  for (let attempt = 0; attempt < 30; attempt++) {
    element.scrollIntoView({ block });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const rect = element.getBoundingClientRect();
    if (rect.top >= 0 && rect.bottom <= window.innerHeight) return;
  }
  throw new Error(`Could not scroll ${element.textContent ?? ""} into view`);
}

/** The command output panel keeps its own scroll; the timeline scroll stays where it was. */
async function scrollOutput(text: RegExp, where: "start" | "center") {
  const element = await page.getByText(text).first().element();
  const scroller: HTMLElement | null = element.matches(".overflow-auto")
    ? (element as HTMLElement)
    : element.closest<HTMLElement>(".overflow-auto");
  if (!scroller) throw new Error(`No output scroller around ${text}`);
  let target = 0;
  if (where === "center") {
    // The output is one text flow, so locate the note with a Range rather than an element.
    const needle = text.exec(scroller.textContent ?? "")?.[0];
    const range = needle ? findTextRange(scroller, needle) : undefined;
    if (!range) throw new Error(`Could not find ${text} in the output`);
    const noteRect = range.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    target =
      scroller.scrollTop +
      noteRect.top -
      scrollerRect.top -
      scroller.clientHeight / 2 +
      noteRect.height / 2;
  }
  // The panel follows new output after every commit until a scroll event says otherwise;
  // hold the position across a few frames so that listener runs before another commit.
  for (let frame = 0; frame < 6; frame++) {
    scroller.scrollTop = target;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}

function findTextRange(root: Element, needle: string): Range | undefined {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.textContent?.indexOf(needle) ?? -1;
    if (index >= 0) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + needle.length);
      return range;
    }
  }
  return undefined;
}

async function captureStorage(name: string) {
  using _capabilities = advertiseCapabilities({
    storageCleanup: true,
    storageCleanupRun: true,
    threadOutputRetention: true,
  });
  await mountApp("/settings/maintenance");
  const row = page.getByText(TRIM_ROW).first();
  await expect.element(row).toBeVisible();
  await scrollIntoViewSettled(await row.element());
  await commands.writeCapture(name);
}

it("Storage settings: output retention off by default", async () => {
  await captureStorage("storage-off");
});

it("Storage settings: output retention on at 30 days", async () => {
  using _settings = setFakeSettings({ storageCleanup: { trimOutputAfterDays: 30 } });
  await captureStorage("storage-on-30-days");
});

// Expands the work fold (when the timeline folds it) and the command row, so the inspector shows
// the stored output.
async function openCommandOutput(threadName: string, expected: RegExp) {
  const { screen } = await mountApp(`/${ENVIRONMENT_ID}/${threadName}`);
  await expect.element(page.getByText(`Answer 0 for ${threadName}.`).first()).toBeVisible();
  // The turn and the work group can each fold; open every collapsed one carrying work text.
  for (let attempt = 0; attempt < 4; attempt++) {
    const folded = [
      ...screen.container.querySelectorAll<HTMLElement>("button[aria-expanded='false']"),
    ].filter((button) => /Worked for|command|ran /.test(button.textContent ?? ""));
    if (folded.length === 0) break;
    for (const button of folded) await act(async () => button.click());
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
  }
  // The work row is a div with a click handler; clicking its label bubbles to the row. The
  // row's label can be split across elements, so click the most specific element holding it.
  const row = await vi.waitFor(
    () => {
      const matches = [...screen.container.querySelectorAll<HTMLElement>("span, div, p")].filter(
        (element) => element.textContent?.includes("pnpm test"),
      );
      const found = matches.sort(
        (left, right) => left.textContent!.length - right.textContent!.length,
      )[0];
      expect(found, screen.container.textContent ?? "").toBeDefined();
      return found!;
    },
    { timeout: 20_000 },
  );
  await act(async () => row.click());
  const output = page.getByText(expected).first();
  await expect.element(output).toBeVisible();
  // The row stays put when the stored output is rewritten, so both captures share this scroll.
  await scrollIntoViewSettled(row, "start");
}

it("Thread: the same command row before and after retention", async () => {
  using _settings = setFakeSettings({ storageCleanup: { trimOutputAfterDays: 1 } });
  installFakeEnvironment([BEFORE]);
  await openCommandOutput(THREAD, /line 0:/);
  await scrollOutput(/line 0:/, "start");
  await commands.writeCapture("thread-before");

  // The pass rewrites the stored item in place and emits no event; a reload (a remount here)
  // shows the stored result, which is exactly the before output trimmed.
  await mountedApp?.screen[Symbol.asyncDispose]();
  mountedApp = undefined;
  installFakeEnvironment([AFTER]);
  await openCommandOutput(THREAD, /\[output trimmed: was/);
  await scrollOutput(/\[output trimmed: was/, "center");
  await commands.writeCapture("thread-after");
});
