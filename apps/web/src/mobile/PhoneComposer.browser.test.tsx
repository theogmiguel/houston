import { createMemoryHistory } from "@tanstack/react-router";
import type { ServerProvider, ThreadPullRequestLink } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { usePromptStashStore } from "~/promptStashStore";
import { getRouter } from "~/router";
import {
  advertiseFileUploads,
  dispatchedCommands,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  threadWithPendingApproval,
  threadWithPendingQuestion,
  withPendingChanges,
} from "../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../test/loadedLayout";
import { render } from "../../test/render";
import { expectFullWidthRows, expectSheetRecipe, textLeft } from "./phoneGeometry";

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

const reasoningCapabilities = {
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Effort",
      type: "select" as const,
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High (preview)" },
      ],
      currentValue: "medium",
    },
  ],
};

// Composed fixture: two models whose reasoning levels the phone sheet can switch between.
const providerModels: ServerProvider["models"] = [
  { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: reasoningCapabilities },
  { slug: "gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: reasoningCapabilities },
];

function runningThread(name: string) {
  const history = threadWithHistory(name, 1);
  return {
    ...history,
    supportsActiveSteering: true,
    runs: [
      ...history.runs,
      runningRun(history.id, `${name}-run-live`, history.runs.length + 1, `${name}-user-live`),
    ],
  };
}

const crowdedPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "acme/app",
  number: 1204,
  url: "https://github.com/acme/app/pull/1204",
  source: "created",
  linkedAt: "2026-01-01T00:00:00.000Z",
  stack: null,
  snapshot: {
    state: "open",
    title: "feat: a calmer composer",
    headBranch: "feature/crowded",
    baseBranch: "main",
    isDraft: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    syncedAt: "2026-01-01T00:00:00.000Z",
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    reviewDecision: null,
    checksState: "passing",
    mergeability: "mergeable",
  },
};

installFakeEnvironment(
  [
    threadWithHistory("phone-composer", 2),
    threadWithHistory("phone-add", 1),
    threadWithHistory("phone-send", 1),
    { ...threadWithHistory("phone-plan", 1), proposedPlan: "# Calm the composer\n\n1. Rest it." },
    withPendingChanges({ ...threadWithHistory("phone-changes", 1), branch: "feature/phone" }, [
      { path: "src/App.tsx", additions: 3, deletions: 1 },
    ]),
    threadWithPendingApproval("phone-approve"),
    threadWithPendingApproval("phone-decline"),
    threadWithPendingQuestion("phone-question"),
    threadWithPendingQuestion("phone-question-dark"),
    runningThread("phone-queue"),
    runningThread("phone-steer"),
    {
      ...runningThread("phone-crowded"),
      branch: "feature/crowded",
      worktreePath: "/work/crowded",
      contextUsage: { usedTokens: 84_000, maxTokens: 200_000 },
      pullRequests: [crowdedPullRequest],
    },
  ],
  { providerModels },
);
advertiseFileUploads();

async function openThread(
  width: number,
  threadId: string,
  settings: Partial<typeof DEFAULT_CLIENT_SETTINGS> = {},
) {
  // The layout store outlives one test's app; a leftover tab would mount extra hidden composers.
  loadEmptyLayout();
  usePromptStashStore.setState({ entries: [] });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...settings,
  });
  await page.viewport(width, 844);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: 844px; width: ${width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  const row = await vi.waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(
        `[data-sidebar-row="environment-render:${threadId}"]`,
      );
      expect(found).not.toBeNull();
      return found!;
    },
    { timeout: 5_000 },
  );
  await userEvent.click(row);
  await vi.waitFor(
    () => expect(router.state.location.pathname).toMatch(/^\/environment-render\//),
    {
      timeout: 5_000,
    },
  );
  if (width >= 640) {
    await vi.waitFor(() => expect(document.querySelector("[data-layout-strip]")).not.toBeNull(), {
      timeout: 5_000,
    });
  } else {
    await vi.waitFor(
      () => expect(document.querySelector("[data-phone-thread-bar]")).not.toBeNull(),
      {
        timeout: 5_000,
      },
    );
  }
  return { screen, router };
}

async function expandComposer() {
  const expand = document.querySelector<HTMLElement>('[aria-label="Expand composer"]');
  if (expand !== null) await userEvent.click(expand);
  await vi.waitFor(
    () => expect(document.querySelector('[data-chat-composer-footer="true"]')).not.toBeNull(),
    { timeout: 5_000 },
  );
}

const modelTrigger = () =>
  document.querySelector<HTMLButtonElement>("[data-phone-model-sheet-trigger]");
const addTrigger = () =>
  document.querySelector<HTMLButtonElement>("[data-phone-add-sheet-trigger]");
const editor = () => {
  const found = document.querySelector<HTMLElement>('[data-testid="composer-editor"]');
  expect(found).not.toBeNull();
  return found!;
};

it.each([390, 320])("lays the phone model sheet out as one 16px column at %ipx", async (width) => {
  const { screen } = await openThread(width, "phone-composer");
  await using _screen = screen;
  await expandComposer();
  await userEvent.click(modelTrigger()!);
  const sheet = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-phone-model-sheet]");
    expect(found).not.toBeNull();
    return found!;
  });
  await expect.element(page.getByRole("option", { name: /GPT-5\.5/ })).toBeVisible();
  expectSheetRecipe(sheet, width);
  expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth + 1);

  const options = [...sheet.querySelectorAll<HTMLElement>('[role="option"]')];
  expectFullWidthRows(sheet, options, width);
  for (const option of options) {
    const label = option.querySelector<HTMLElement>("span")!;
    expect(label.getBoundingClientRect().left - sheet.getBoundingClientRect().left).toBeCloseTo(
      16,
      0,
    );
  }
  const radios = [
    ...sheet.querySelectorAll<HTMLElement>('[data-composer-permissions] [role="radio"]'),
  ];
  expectFullWidthRows(sheet, radios, width);
  expect(radios.at(-1)!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    sheet.getBoundingClientRect().bottom - 8 + 0.5,
  );

  // The effort panel and the permissions list follow each other without a blank band.
  const effort = sheet.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  const permissions = sheet.querySelector<HTMLElement>("[data-composer-permissions]")!;
  expect(
    permissions.getBoundingClientRect().top - effort.getBoundingClientRect().bottom,
  ).toBeLessThanOrEqual(1);
  for (const chip of effort.querySelectorAll<HTMLElement>('[role="radio"]')) {
    expect(chip.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
    expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(width - 16 + 0.5);
  }
  // The provider rail is a row above the list, not a second column.
  const rail = sheet.querySelector<HTMLElement>("[data-model-picker-sidebar]")!;
  expect(rail.getBoundingClientRect().width).toBeCloseTo(width, 0);
  expect(rail.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    options[0]!.getBoundingClientRect().top + 0.5,
  );
});

it.each([390, 320])(
  "lays the phone add sheet out with 44px rows and no preselected row at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-add");
    await using _screen = screen;
    await expandComposer();
    await userEvent.click(addTrigger()!);
    const sheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-phone-add-sheet]");
      expect(found).not.toBeNull();
      return found!;
    });
    await expect.element(page.getByRole("button", { name: "Commands" })).toBeVisible();
    expectSheetRecipe(sheet, width);
    const rows = [...sheet.querySelectorAll<HTMLElement>("button")].filter(
      (button) => button.getAttribute("aria-label") !== "Close",
    );
    expect(rows).toHaveLength(3);
    expectFullWidthRows(sheet, rows, width);
    for (const row of rows) {
      const icon = row.querySelector<SVGElement>("svg")!;
      expect(icon.getBoundingClientRect().left - sheet.getBoundingClientRect().left).toBeCloseTo(
        16,
        0,
      );
      expect(document.activeElement, "no row takes initial focus").not.toBe(row);
      expect(row.hasAttribute("data-highlighted")).toBe(false);
    }
  },
);

it("picks model, effort and permissions from the phone sheet", async () => {
  const { screen } = await openThread(390, "phone-composer");
  await using _screen = screen;
  await expandComposer();

  expect(modelTrigger()?.getAttribute("aria-label")).toBe("GPT-5.4, Medium");
  await userEvent.click(modelTrigger()!);
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Model and permissions" })).toBeVisible();

  // The model list is the desktop picker: a pick applies at once and keeps the sheet open.
  await userEvent.click(page.getByRole("option", { name: /GPT-5\.5/ }));
  await vi.waitFor(() =>
    expect(modelTrigger()?.getAttribute("aria-label")).toBe("GPT-5.5, Medium"),
  );
  expect(
    page
      .getByRole("option", { name: /GPT-5\.5/ })
      .element()
      .getAttribute("aria-selected"),
  ).toBe("true");

  // Effort levels come from the same reasoning control the desktop effort panel renders.
  const high = page.getByRole("radio", { name: "High" });
  await userEvent.click(high);
  await vi.waitFor(() => expect(high.element().getAttribute("aria-checked")).toBe("true"));
  await vi.waitFor(() => expect(modelTrigger()?.getAttribute("aria-label")).toBe("GPT-5.5, High"));

  // Permissions are the desktop picker's radios, not a phone-only copy.
  const supervised = page.getByRole("radio", { name: "Supervised" });
  await userEvent.click(supervised);
  await vi.waitFor(() => expect(supervised.element().getAttribute("aria-checked")).toBe("true"));

  await userEvent.click(page.getByRole("button", { name: "Close" }));
  await vi.waitFor(() => expect(document.querySelector("[data-phone-model-sheet]")).toBeNull());
  expect(modelTrigger()?.getAttribute("aria-label")).toBe("GPT-5.5, High");
});

it("toggles plan mode from the phone model sheet", async () => {
  const { screen } = await openThread(390, "phone-composer", { planModeEnabled: true });
  await using _screen = screen;
  await expandComposer();

  await userEvent.click(modelTrigger()!);
  const planToggle = () =>
    document.querySelector<HTMLButtonElement>("[data-phone-plan-mode] button");
  await vi.waitFor(() => expect(planToggle()).not.toBeNull());
  expect(planToggle()?.getAttribute("aria-pressed")).toBe("false");
  await userEvent.click(planToggle()!);
  await vi.waitFor(() => expect(planToggle()?.getAttribute("aria-pressed")).toBe("true"));
  expect(planToggle()?.getAttribute("aria-label")).toContain("return to normal build mode");
  // The sheet stays open, like the desktop docked picker after a mode pick.
  await expect.element(page.getByRole("dialog")).toBeVisible();
});

it("attaches a file, mentions a file and lists commands from the add sheet", async () => {
  const { screen } = await openThread(390, "phone-add");
  await using _screen = screen;
  await expandComposer();

  await userEvent.click(addTrigger()!);
  await expect.element(page.getByRole("heading", { name: "Add to message" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Attach image or file" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Mention a file" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Commands" })).toBeVisible();

  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  await userEvent.upload(input!, new File(["# notes"], "notes.md", { type: "text/markdown" }));
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll("[data-attachment-tile]")].some((tile) =>
        tile.textContent?.includes("notes.md"),
      ),
    ).toBe(true),
  );
  await userEvent.click(addTrigger()!);
  await userEvent.click(page.getByRole("button", { name: "Mention a file" }));
  await vi.waitFor(() =>
    expect(document.querySelector("[data-composer-command-drawer]")).not.toBeNull(),
  );
  expect(editor().textContent).toContain("@");

  await userEvent.click(addTrigger()!);
  await userEvent.click(page.getByRole("button", { name: "Commands" }));
  await vi.waitFor(() =>
    expect(document.querySelector("[data-composer-command-drawer]")?.textContent).toContain(
      "/model",
    ),
  );
});

it("sends a message from the phone composer", async () => {
  const { screen } = await openThread(390, "phone-send");
  await using _screen = screen;
  await expandComposer();

  await userEvent.click(editor());
  await userEvent.keyboard("Summarize the notes");
  const submit = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.getAttribute("aria-label") === "Submit message",
    );
    expect(found).not.toBeNull();
    return found!;
  });
  await userEvent.click(submit);
  await vi.waitFor(() => expect(editor().textContent).not.toContain("Summarize the notes"));
  await expect.element(page.getByText("Summarize the notes")).toBeVisible();
});

it("implements a waiting plan from the resting composer", async () => {
  const { screen } = await openThread(390, "phone-plan", { planModeEnabled: true });
  await using _screen = screen;
  const implement = page.getByRole("button", { name: "Implement", exact: true });
  await expect.element(implement).toBeEnabled();
  expect(document.querySelector('[aria-label="Expand composer"]')).not.toBeNull();

  await implement.click();
  // The fake server never answers a write, so the send stops at its first one: leaving plan mode.
  await vi.waitFor(() =>
    expect(dispatchedCommands).toContainEqual(
      expect.objectContaining({
        type: "thread.interaction-mode.set",
        threadId: "phone-plan",
        interactionMode: "default",
      }),
    ),
  );
});

it("approves a pending approval from the phone composer", async () => {
  const { screen } = await openThread(390, "phone-approve");
  await using _screen = screen;

  const approve = page.getByRole("button", { name: "Approve" });
  await expect.element(approve).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Decline" })).toBeVisible();
  await userEvent.click(approve.element());
  await vi.waitFor(() =>
    expect(
      dispatchedCommands.some(
        (command) =>
          command.type === "runtime-request.respond" &&
          String(command.requestId) === "phone-approve-approval" &&
          command.decision === "accept",
      ),
    ).toBe(true),
  );
});

it("declines a pending approval from the phone composer", async () => {
  const { screen } = await openThread(390, "phone-decline");
  await using _screen = screen;

  const decline = page.getByRole("button", { name: "Decline" });
  await expect.element(decline).toBeVisible();
  await userEvent.click(decline.element());
  await vi.waitFor(() =>
    expect(
      dispatchedCommands.some(
        (command) =>
          command.type === "runtime-request.respond" &&
          String(command.requestId) === "phone-decline-approval" &&
          command.decision === "decline",
      ),
    ).toBe(true),
  );
});

it("answers an agent question from the phone composer", async () => {
  const { screen } = await openThread(390, "phone-question");
  await using _screen = screen;

  const option = page.getByRole("button", { name: /Strict schemas \(Recommended\)/ });
  await expect.element(option).toBeVisible();
  await userEvent.click(option);
  await vi.waitFor(() => {
    const option = [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
      candidate.textContent?.includes("Strict schemas (Recommended)"),
    );
    expect(option?.getAttribute("aria-pressed")).toBe("true");
  });
  await userEvent.click(page.getByRole("button", { name: /^Submit/ }).element());
  await vi.waitFor(() => {
    const submit = [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
      /^Submit/.test(candidate.textContent ?? ""),
    );
    expect(submit?.textContent).toBe("Submitting…");
  });
});

it("queues a message while the agent runs", async () => {
  const { screen } = await openThread(390, "phone-queue");
  await using _screen = screen;
  await expandComposer();

  await userEvent.click(editor());
  await userEvent.keyboard("Queue this follow-up");
  await userEvent.click(page.getByRole("button", { name: "Send options" }).element());
  await expect.element(page.getByRole("menuitem", { name: "Steer message" })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "Queue message" }));
  await vi.waitFor(() => expect(editor().textContent).not.toContain("Queue this follow-up"));
});

it("steers a message into the running turn", async () => {
  const { screen } = await openThread(390, "phone-steer");
  await using _screen = screen;
  await expandComposer();

  await userEvent.click(editor());
  await userEvent.keyboard("Steer this follow-up");
  await userEvent.click(page.getByRole("button", { name: "Send options" }).element());
  const steer = page.getByRole("menuitem", { name: "Steer message" });
  await expect.element(steer).toBeVisible();
  expect(steer.element().getAttribute("aria-disabled")).toBeNull();
  await userEvent.click(steer);
  await vi.waitFor(() => expect(editor().textContent).not.toContain("Steer this follow-up"));
});

it("keeps the phone composer and its controls inside a 320px viewport", async () => {
  const { screen } = await openThread(320, "phone-composer");
  await using _screen = screen;
  await expandComposer();

  for (const selector of [
    '[data-chat-composer-form="true"]',
    '[data-chat-composer-surface="true"]',
    '[data-chat-composer-footer="true"]',
  ]) {
    const element = document.querySelector<HTMLElement>(selector)!;
    expect(element.scrollWidth, selector).toBeLessThanOrEqual(element.clientWidth + 1);
  }

  expect(modelTrigger()).not.toBeNull();
  expect(addTrigger()).not.toBeNull();
  const composer = document.querySelector<HTMLElement>('[data-chat-composer-form="true"]')!;
  const controls = [...composer.querySelectorAll<HTMLElement>("button, input")].filter(
    (control) =>
      control.getClientRects().length > 0 && getComputedStyle(control).visibility !== "hidden",
  );
  for (const control of controls) {
    const rect = control.getBoundingClientRect();
    expect(
      rect.left,
      control.getAttribute("aria-label") ?? control.textContent,
    ).toBeGreaterThanOrEqual(-0.5);
    expect(
      rect.right,
      control.getAttribute("aria-label") ?? control.textContent,
    ).toBeLessThanOrEqual(320.5);
  }
});

it("keeps the desktop composer at 1024px", async () => {
  const { screen } = await openThread(1024, "phone-composer");
  await using _screen = screen;

  expect(document.querySelector("[data-phone-thread-bar]")).toBeNull();
  expect(modelTrigger()).toBeNull();
  expect(addTrigger()).toBeNull();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-chat-provider-model-picker]")).not.toBeNull(),
  );
  await expect.element(page.getByRole("button", { name: "Add to the message" })).toBeVisible();
});

const GUTTER = 16;
// The phone's pane draws no edge, so the gutter starts at the viewport.
const EDGE = 0;

function rect(element: Element) {
  return element.getBoundingClientRect();
}

it.each([390, 320])(
  "keeps the model name whole and spaces the toolbar evenly at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-composer");
    await using _screen = screen;
    await expandComposer();

    const label = modelTrigger()!.querySelector<HTMLElement>("[data-composer-control-label]")!;
    expect(label.textContent).toMatch(/^GPT-5\.\d$/);
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);

    const footer = document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]')!;
    const controls = [...footer.querySelectorAll<HTMLElement>("button")]
      .filter((control) => control.getClientRects().length > 0)
      .map((control) => rect(control))
      .sort((a, b) => a.left - b.left);
    expect(controls.length).toBeGreaterThanOrEqual(4);
    const gaps = controls.slice(1).map((box, index) => box.left - controls[index]!.right);
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(8);
  },
);

it.each([390, 320])("renders no empty tray above the composer at %ipx", async (width) => {
  const { screen } = await openThread(width, "phone-changes");
  await using _screen = screen;
  await vi.waitFor(() =>
    expect(document.querySelector('[data-chat-composer-form="true"]')).not.toBeNull(),
  );
  expect(document.querySelector("[data-composer-context-tray]")).toBeNull();
  await expandComposer();
  expect(document.querySelector("[data-composer-context-tray]")).toBeNull();
});

it.each([390, 320])(
  "puts the timeline, composer and cards on one 16px gutter at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-composer");
    await using _screen = screen;
    const left = EDGE + GUTTER;
    const right = width - EDGE - GUTTER;

    const form = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-chat-composer-form="true"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(rect(form).left).toBeCloseTo(left, 0);
    expect(rect(form).right).toBeCloseTo(right, 0);

    const prose = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>("[data-timeline-root] p")].find(
        (node) => node.textContent === "Answer 0 for phone-composer.",
      );
      expect(found).toBeDefined();
      return found!;
    });
    expect(rect(prose).left).toBeCloseTo(left, 0);

    const bubbleText = [...document.querySelectorAll<HTMLElement>("[data-timeline-root] *")].find(
      (node) => node.children.length === 0 && node.textContent === "phone-composer: question 0",
    )!;
    let bubble: HTMLElement | null = bubbleText;
    while (bubble !== null && getComputedStyle(bubble).backgroundColor === "rgba(0, 0, 0, 0)") {
      bubble = bubble.parentElement;
    }
    expect(bubble).not.toBeNull();
    expect(rect(bubble!).right).toBeCloseTo(right, 0);

    const stamp = document.querySelector<HTMLElement>(
      "[data-timeline-root] span.text-xs.tabular-nums",
    );
    if (stamp !== null && stamp.getClientRects().length > 0) {
      expect(rect(stamp).right).toBeLessThanOrEqual(right + 0.5);
    }
    const meta = document.querySelector<HTMLElement>("[data-assistant-meta-footer]");
    if (meta !== null) expect(rect(meta).left).toBeGreaterThanOrEqual(left - GUTTER / 2);
  },
);

it.each([390, 320])("shows the approval command and 44px decisions at %ipx", async (width) => {
  const { screen } = await openThread(width, "phone-approve");
  await using _screen = screen;
  const card = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-composer-approval-card]");
    expect(found).not.toBeNull();
    return found!;
  });
  const detail = card.querySelector<HTMLElement>('[aria-label="Approval detail"]')!;
  expect(detail.textContent?.trim()).not.toBe("");
  expect(detail.scrollWidth).toBeLessThanOrEqual(detail.clientWidth);
  const buttons = [...card.querySelectorAll<HTMLElement>("button")].map((b) => rect(b));
  expect(buttons.length).toBeGreaterThanOrEqual(2);
  for (const box of buttons) expect(box.height).toBeGreaterThanOrEqual(44);
  const cardBox = rect(card);
  expect(buttons[0]!.left - cardBox.left).toBeCloseTo(cardBox.right - buttons.at(-1)!.right, 0);
  for (const [index, box] of buttons.slice(1).entries()) {
    expect(box.left - buttons[index]!.right).toBeGreaterThanOrEqual(6);
  }
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
});

it.each([390, 320])(
  "gives the question card a 44px submit and no key hints at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-question");
    await using _screen = screen;
    await vi.waitFor(() =>
      expect(document.querySelector("[data-pending-user-input-toggle]")).not.toBeNull(),
    );
    const submit = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-chat-composer-mobile-pending-actions] button[type="submit"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(rect(submit).height).toBeGreaterThanOrEqual(44);
    expect(
      [...document.querySelectorAll("kbd")].filter((node) => node.getClientRects().length > 0),
    ).toHaveLength(0);
  },
);

const colorOf = (cssValue: string, property: "color" | "backgroundColor") => {
  const probe = document.createElement("span");
  probe.style[property] = cssValue;
  document.body.append(probe);
  const resolved = getComputedStyle(probe)[property];
  probe.remove();
  return resolved;
};

it.each([390, 320])(
  "aligns the question card's header, answers and submit on its padding at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-question");
    await using _screen = screen;
    const toggle = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-pending-user-input-toggle]");
      expect(found).not.toBeNull();
      return found!;
    });
    const form = document.querySelector<HTMLElement>('[data-chat-composer-form="true"]')!;
    const headerText = toggle.closest("section")!.querySelector<HTMLElement>("p")!;
    const radio = document.querySelector<HTMLElement>("button[aria-pressed] > div > span")!;
    expect(rect(headerText).left).toBeCloseTo(rect(radio).left, 0);
    expect(rect(radio).left - rect(form).left).toBeGreaterThanOrEqual(GUTTER);

    const submit = document.querySelector<HTMLElement>(
      '[data-chat-composer-mobile-pending-actions] button[type="submit"]',
    )!;
    // The submit sits one padding from the card's right and bottom borders.
    const rightGap = rect(form).right - rect(submit).right;
    const bottomGap = rect(form).bottom - rect(submit).bottom;
    expect(bottomGap).toBeGreaterThanOrEqual(GUTTER - 1);
    expect(bottomGap).toBeCloseTo(rightGap, 0);
    // It shares the approval buttons' rounded-rectangle radius, not a pill.
    expect(parseFloat(getComputedStyle(submit).borderTopLeftRadius)).toBeLessThan(
      rect(submit).height / 2 - 1,
    );
  },
);

it("styles the disabled submit with a surface that reads in the dark theme", async () => {
  document.documentElement.classList.add("dark");
  try {
    const { screen } = await openThread(390, "phone-question-dark");
    await using _screen = screen;
    const submit = await vi.waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(
        '[data-chat-composer-mobile-pending-actions] button[type="submit"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(submit.disabled).toBe(true);
    const style = getComputedStyle(submit);
    expect(style.backgroundColor).not.toBe(colorOf("var(--send)", "backgroundColor"));
    expect(style.opacity).toBe("1");
  } finally {
    document.documentElement.classList.remove("dark");
  }
});

it.each([390, 320])("lets the approval title wrap instead of truncating at %ipx", async (width) => {
  const { screen } = await openThread(width, "phone-approve");
  await using _screen = screen;
  const card = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-composer-approval-card]");
    expect(found).not.toBeNull();
    return found!;
  });
  const title = [...card.querySelectorAll<HTMLElement>("span")].find((node) =>
    node.textContent?.startsWith("The agent wants"),
  )!;
  expect(title.textContent).toBe("The agent wants to run a command");
  expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1);
  expect(getComputedStyle(title).textOverflow).not.toBe("ellipsis");
  expect(rect(title).height).toBeLessThan(44);
});

it.each([390, 320])(
  "gives the composer's footer one inner padding and one placeholder inset at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-composer");
    await using _screen = screen;
    const collapsedPrompt = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-chat-composer-transition-prompt="true"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    const collapsedLeft = rect(collapsedPrompt).left;
    await expandComposer();

    const form = document.querySelector<HTMLElement>('[data-chat-composer-form="true"]')!;
    const send = [
      ...document.querySelectorAll<HTMLElement>('[data-chat-composer-actions="right"] button'),
    ]
      .filter((button) => button.getClientRects().length > 0)
      .at(-1)!;
    const add = addTrigger()!;
    const inset = rect(add).left - rect(form).left;
    expect(rect(form).right - rect(send).right).toBeCloseTo(inset, 0);
    expect(rect(form).bottom - rect(send).bottom).toBeCloseTo(inset, 0);
    expect(inset).toBeGreaterThanOrEqual(8 - 0.5);

    // The placeholder starts at the same x collapsed and expanded.
    const pm = editor();
    const paragraph = pm.querySelector<HTMLElement>("p") ?? pm;
    const expandedLeft =
      rect(paragraph).left +
      parseFloat(getComputedStyle(paragraph).paddingLeft) +
      parseFloat(getComputedStyle(paragraph).borderLeftWidth);
    expect(expandedLeft).toBeCloseTo(collapsedLeft, 0);
  },
);

it.each([390, 320])(
  "sizes the model chip like the other toolbar controls and gives pickers one chevron treatment at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-changes");
    await using _screen = screen;
    await expandComposer();
    const footer = document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]')!;
    const others = [...footer.querySelectorAll<HTMLElement>("[data-composer-context-control]")];
    expect(others.length).toBeGreaterThan(0);
    for (const control of others) {
      expect(getComputedStyle(modelTrigger()!).fontSize).toBe(getComputedStyle(control).fontSize);
    }
    // The context pickers are icon buttons: none draws a chevron another lacks.
    const pickers = [...footer.querySelectorAll<HTMLElement>("button")].filter(
      (button) =>
        button.getClientRects().length > 0 &&
        button !== modelTrigger() &&
        button !== addTrigger() &&
        !button.closest('[data-chat-composer-actions="right"] > :last-child'),
    );
    expect(pickers.length).toBeGreaterThan(0);
    for (const picker of pickers) {
      const chevron = picker.querySelector(".lucide-chevron-down");
      expect(
        chevron === null || chevron.getClientRects().length === 0,
        picker.getAttribute("aria-label") ?? "",
      ).toBe(true);
    }
    const lastGap = (() => {
      const boxes = [...footer.querySelectorAll<HTMLElement>("button")]
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => rect(button))
        .sort((a, b) => a.left - b.left);
      return boxes.at(-1)!.left - boxes.at(-2)!.right;
    })();
    expect(lastGap).toBeGreaterThanOrEqual(8);
  },
);

it("stops the running turn from the resting composer, and sends once there is text", async () => {
  const { screen } = await openThread(390, "phone-queue");
  await using _screen = screen;
  const stop = page.getByRole("button", { name: /^Stop generation/u });
  await expect.element(stop).toBeEnabled();
  expect(document.querySelector("[data-chat-composer-transition-actions]")).toBeNull();

  await expandComposer();
  await userEvent.click(editor());
  await userEvent.keyboard("One more thing");
  await expect.element(page.getByRole("button", { name: "Send options" })).toBeVisible();
  await expect.element(stop).not.toBeInTheDocument();
});

it.each([390, 320])("never stacks the footer's controls on each other at %ipx", async (width) => {
  const { screen } = await openThread(width, "phone-crowded");
  await using _screen = screen;
  await expandComposer();
  await userEvent.click(editor());
  await userEvent.keyboard("Come back to this");
  await userEvent.keyboard("{Control>}s{/Control}");
  await expect.element(page.getByRole("button", { name: /^Stashed prompts/u })).toBeVisible();

  const expectApart = () => {
    const footer = document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]')!;
    const boxes = [...footer.querySelectorAll<HTMLElement>("button")]
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => ({
        name: button.getAttribute("aria-label") ?? button.textContent,
        box: rect(button),
      }))
      .sort((a, b) => a.box.left - b.box.left);
    expect(boxes.length).toBeGreaterThan(3);
    for (const [index, { name, box }] of boxes.slice(1).entries()) {
      const previous = boxes[index]!;
      expect(box.left, `"${name}" after "${previous.name}"`).toBeGreaterThanOrEqual(
        previous.box.right - 0.5,
      );
    }
  };
  await vi.waitFor(expectApart);
  const footerHeight = () =>
    rect(document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]')!).height;
  const restingHeight = footerHeight();

  await userEvent.click(editor());
  await userEvent.keyboard("One more thing");
  await expect.element(page.getByRole("button", { name: "Send options" })).toBeVisible();
  await vi.waitFor(expectApart);
  expect(footerHeight()).toBeCloseTo(restingHeight, 0);
});

it.each([
  [430, true],
  [390, false],
])("drops the effort word before it cuts the model's name at %ipx", async (width, effortFits) => {
  const { screen } = await openThread(width, "phone-crowded");
  await using _screen = screen;
  await expandComposer();
  await userEvent.click(modelTrigger()!);
  await page.getByRole("radio", { name: "Extra High (preview)" }).click();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(editor());
  await userEvent.keyboard("One more thing");
  await expect.element(page.getByRole("button", { name: "Send options" })).toBeVisible();

  const label = (text: string) =>
    [...modelTrigger()!.querySelectorAll<HTMLElement>("span")].findLast(
      (span) => span.textContent === text,
    )!;
  await vi.waitFor(() => {
    const name = label("GPT-5.4");
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
    expect(label("Extra High (preview)").getClientRects().length > 0).toBe(effortFits);
  });
});

it("puts the running status row on the message gutter", async () => {
  const { screen } = await openThread(390, "phone-queue");
  await using _screen = screen;
  const row = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-working-row]");
    expect(found).not.toBeNull();
    return found!;
  });
  const glyph = row.querySelector<HTMLElement>("svg, [role=status], span")!;
  const prose = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>("[data-timeline-root] p")].find(
      (node) => node.textContent === "Answer 0 for phone-queue.",
    );
    expect(found).toBeDefined();
    return found!;
  });
  expect(rect(row).left).toBeCloseTo(rect(prose).left, 0);
  // A turned glyph has a wider bounding box than its layout box, so measure it at rest.
  for (const animation of glyph.getAnimations({ subtree: true })) animation.cancel();
  expect(rect(glyph).left).toBeCloseTo(rect(prose).left, 0);
});

it.each([390, 320])(
  "gives every phone sheet row one icon, gap and label column with a check on the selected row at %ipx",
  async (width) => {
    const { screen } = await openThread(width, "phone-composer");
    await using _screen = screen;
    await expandComposer();

    await userEvent.click(addTrigger()!);
    const addSheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-phone-add-sheet]");
      expect(found).not.toBeNull();
      return found!;
    });
    await expect.element(page.getByRole("button", { name: "Commands" })).toBeVisible();
    const labelOffset = (sheet: HTMLElement, row: HTMLElement, text: string) =>
      textLeft(row, text) - rect(sheet).left;
    const addRow = [...addSheet.querySelectorAll<HTMLElement>("button")].find((button) =>
      button.textContent?.includes("Mention a file"),
    )!;
    expect(rect(addRow.querySelector("svg")!).width).toBeCloseTo(16, 0);
    expect(labelOffset(addSheet, addRow, "Mention a file")).toBeCloseTo(40, 0);
    await userEvent.click(page.getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(document.querySelector("[data-phone-add-sheet]")).toBeNull());

    await userEvent.click(modelTrigger()!);
    const sheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-phone-model-sheet]");
      expect(found).not.toBeNull();
      return found!;
    });
    await expect.element(page.getByRole("radio", { name: "Full access" })).toBeVisible();
    const radios = [
      ...sheet.querySelectorAll<HTMLElement>('[data-composer-permissions] [role="radio"]'),
    ];
    for (const radio of radios) {
      expect(rect(radio.querySelector("svg")!).width, radio.textContent ?? "").toBeCloseTo(16, 0);
      expect(labelOffset(sheet, radio, radio.textContent!.trim())).toBeCloseTo(40, 0);
    }
    // One selection treatment: a check and the same fill on the selected option and radio.
    const checkedRadio = radios.find((radio) => radio.getAttribute("aria-checked") === "true")!;
    const selectedOption = sheet.querySelector<HTMLElement>(
      '[role="option"][aria-selected="true"]',
    )!;
    expect(checkedRadio.querySelector(".lucide-check")).not.toBeNull();
    expect(selectedOption.querySelector(".lucide-check")).not.toBeNull();
    const selectedFill = (() => {
      const probe = document.createElement("div");
      probe.className = "bg-foreground/[0.06]";
      document.body.append(probe);
      const resolved = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return resolved;
    })();
    expect(getComputedStyle(checkedRadio).backgroundColor).toBe(selectedFill);
    // A highlighted option takes the hover fill on top; an idle one shows the selected fill.
    if (!selectedOption.hasAttribute("data-highlighted")) {
      expect(getComputedStyle(selectedOption).backgroundColor).toBe(selectedFill);
    }
    for (const radio of radios.filter((node) => node !== checkedRadio)) {
      expect(radio.querySelector(".lucide-check")).toBeNull();
    }
    // The checks end on the 16px gutter.
    expect(rect(checkedRadio.querySelector(".lucide-check")!).right).toBeCloseTo(
      rect(selectedOption.querySelector(".lucide-check")!).right,
      0,
    );

    // "Effort" and "Permissions" share one section-label style and inset.
    const effort = [...sheet.querySelectorAll<HTMLElement>("[data-model-picker-effort] span")].find(
      (node) => node.textContent === "Effort",
    )!;
    const permissions = [
      ...sheet.querySelectorAll<HTMLElement>("[data-composer-permissions] div"),
    ].find((node) => node.textContent === "Permissions")!;
    for (const property of ["fontSize", "fontWeight", "color"] as const) {
      expect(getComputedStyle(effort)[property], property).toBe(
        getComputedStyle(permissions)[property],
      );
    }
    expect(textLeft(effort, "Effort")).toBeCloseTo(textLeft(permissions, "Permissions"), 0);
    expect(rect(effort).bottom).toBeLessThanOrEqual(
      rect(sheet.querySelector('[data-model-picker-effort] [role="radio"]')!).top + 0.5,
    );
  },
);
