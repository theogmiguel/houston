// Retention captures for the owner's look: the whole app (AppRoot with its router) against the
// in-process environment in fakeEnvironment.ts. Each test drives one flow and writes a PNG through
// the renders project's writeCapture command; run it with HOUSTON_CAPTURE_DIR set.
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { RunId, ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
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
const HEAD = "h".repeat(2_048);
const TAIL = "t".repeat(2_048);
const NOTE = "[output trimmed: was 20000 bytes, removed 15904 bytes]";
const FULL_OUTPUT = Array.from(
  { length: 400 },
  (_, index) => `line ${index}: ${"x".repeat(40)}`,
).join("\n");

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

const BEFORE = withCommand("retention-before", { output: FULL_OUTPUT, exitCode: 0 });
const AFTER = withCommand("retention-after", {
  output: `${HEAD}${NOTE}${TAIL}`,
  exitCode: 0,
  outputTrimmed: { originalBytes: 20_000, trimmedAt: AT },
});

installFakeEnvironment([BEFORE, AFTER]);
loadEmptyLayout();
// Desktop-sized, so the settings column and the timeline lay out as in the app.
await page.viewport(1400, 900);
// A returning user: the first-run gate would otherwise wait on onboarding evidence.
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

async function mountApp(path: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { screen, router };
}

const TRIM_ROW = "Trim command and tool output of settled threads";

async function captureStorage(name: string) {
  using _capabilities = advertiseCapabilities({
    storageCleanup: true,
    storageCleanupRun: true,
    threadOutputRetention: true,
  });
  await mountApp("/settings/storage");
  const row = page.getByText(TRIM_ROW).first();
  await expect.element(row).toBeVisible();
  const element = await row.element();
  element.scrollIntoView({ block: "center" });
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
  const fold = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    /^Worked for/.test(button.textContent ?? ""),
  );
  if (fold) await act(async () => fold.click());
  // The work row is a div with a click handler; clicking its label bubbles to the row.
  const row = await vi.waitFor(() => {
    const found = [...screen.container.querySelectorAll<HTMLElement>("span, div")].find(
      (element) => element.children.length === 0 && element.textContent === "pnpm test",
    );
    expect(found, screen.container.textContent ?? "").toBeDefined();
    return found!;
  });
  await act(async () => row.click());
  await expect.element(page.getByText(expected).first()).toBeVisible();
}

it("Thread: a command row expanded before retention", async () => {
  await openCommandOutput("retention-before", /line 0:/);
  await commands.writeCapture("thread-before");
});

it("Thread: the same command row after retention", async () => {
  await openCommandOutput("retention-after", /\[output trimmed: was 20000 bytes/);
  await commands.writeCapture("thread-after");
});
