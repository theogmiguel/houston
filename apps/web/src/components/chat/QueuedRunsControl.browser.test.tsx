import { EnvironmentId, MessageId, ThreadId } from "@houston-app/contracts";
import { serializeAssistantCitation } from "@houston-app/shared/assistantCitations";
import * as DateTime from "effect/DateTime";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  workflow: null as unknown,
  commands: [] as { action: unknown; request: unknown }[],
}));

vi.mock(import("@houston-app/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadProjection: (() => state.projection) as never,
  useQuietThreadShell: ((target: unknown) =>
    target === null ? null : { title: "Release lead" }) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((action: unknown) => async (request: unknown) => {
    state.commands.push({ action, request });
    return undefined;
  }) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentProviders: (() =>
    new Map([
      [
        "environment:test",
        [
          {
            instanceId: "claude_2",
            driver: "claudeAgent",
            displayName: "Claude 2",
            enabled: true,
            models: [{ slug: "opus", name: "Opus" }],
          },
        ],
      ],
    ])) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { render as renderUi } from "../../../test/render";
import { QueuedRunsControl } from "./QueuedRunsControl";

function setup() {
  state.projection = null;
  state.workflow = null;
  state.commands = [];
}

const baseProps = {
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it("previews assistant quotes as readable text and preserves the citation when editing", async () => {
  setup();
  const quotedText = "Cache the parsed config per worktree.";
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId: EnvironmentId.make("environment:test"),
    threadId: ThreadId.make("thread:test"),
    messageId: MessageId.make("message:assistant"),
    text: quotedText,
    start: 0,
    end: quotedText.length,
    prefix: "",
    suffix: "",
  });
  const quoteAndText = `${quote}\n\nWhy per worktree?`;
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:quote-only", userMessageId: "message:quote-only" },
        text: quote,
        attachments: [],
      },
      {
        run: { id: "run:quote-and-text", userMessageId: "message:quote-and-text" },
        text: quoteAndText,
        attachments: [],
      },
    ],
  };
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({ onEditQueuedRun });

  await expect.element(page.getByText(quotedText, { exact: true })).toBeVisible();
  await expect
    .element(page.getByText(`${quotedText} Why per worktree?`, { exact: true }))
    .toBeVisible();

  await page.getByRole("button", { name: "Edit queued message", exact: true }).nth(1).click();
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: quoteAndText }),
  );
});

it("shows who sent a queued message and folds automation and agent prompts", async () => {
  setup();
  const message = (id: string, fields: Record<string, unknown>) => ({
    id,
    role: "user",
    createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
    ...fields,
  });
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      [
        "run:automation",
        "GitHub labeled a pull request.\nFollow the runbook.",
        {
          createdBy: "agent",
          scheduledTaskId: "task:webhook",
        },
      ],
      [
        "run:agent",
        "Review finished.",
        {
          createdBy: "agent",
          creationSource: "provider",
          senderThreadId: "thread:lead",
        },
      ],
      [
        "run:server",
        "Continue where you left off.",
        {
          createdBy: "agent",
          creationSource: "server",
        },
      ],
    ].map(([runId, text, fields]) => ({
      run: { id: runId, userMessageId: `${runId}:message` },
      text,
      attachments: [],
      message: message(`${runId}:message`, { text, ...(fields as object) }),
    })),
  };
  const onOpenThread = vi.fn();
  await using _screen = await renderQueue({ onOpenThread });

  const automation = page.getByRole("button", { name: /PR dispatcher/ });
  await expect.element(automation).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText(/Follow the runbook/)).not.toBeInTheDocument();
  await automation.click();
  await expect.element(page.getByText(/Follow the runbook/)).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open automation" })).toBeInTheDocument();

  await expect.element(page.getByRole("button", { name: /Release lead/ })).toBeVisible();
  await page.getByRole("button", { name: "Open thread" }).click({ force: true });
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("thread:lead");

  await expect.element(page.getByText("Sent by Houston")).toBeVisible();
  await expect.element(page.getByText("Continue where you left off.")).toBeVisible();
});

it("stays inside the timeline scroller instead of growing the chat column", async () => {
  setup();
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Later",
        attachments: [],
      },
    ],
  };
  // Mirrors ChatView: a scrollable column, a positioned wrapper, then a non-positioned scroller.
  await using screen = await renderUi(
    <div data-testid="column" style={{ height: 200, overflowY: "auto" }}>
      <div style={{ position: "relative", height: "100%" }}>
        <div style={{ height: "100%", overflowY: "auto" }}>
          <div style={{ height: 1000 }} />
          <QueuedRunsControl {...baseProps} />
        </div>
      </div>
    </div>,
  );
  await expect.element(page.getByText("Later", { exact: true })).toBeInTheDocument();
  const column = screen.getByTestId("column").element();
  expect(column.scrollHeight).toBe(column.clientHeight);
});

it("draws each queued message as one ellipsized line with its actions at the row's end", async () => {
  setup();
  const long =
    "then run the whole suite and report back with a line long enough to truncate ".repeat(4);
  state.projection = { projection: { messages: [] } };
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      { run: { id: "run:one", userMessageId: "message:one" }, text: long, attachments: [] },
    ],
  };
  await using screen = await renderQueue();
  const row = screen.getByRole("listitem").element();
  const text = [...row.querySelectorAll<HTMLElement>("span")].find((node) =>
    node.textContent?.startsWith("then run the whole suite"),
  )!;
  expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
  expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
  expect(row.getBoundingClientRect().height).toBeLessThanOrEqual(36);
  const send = screen.getByRole("button", { name: "Steer" }).element();
  const remove = screen.getByRole("button", { name: "Remove queued message" }).element();
  expect(send.getBoundingClientRect().left).toBeGreaterThan(text.getBoundingClientRect().left);
  expect(remove.getBoundingClientRect().right).toBeLessThanOrEqual(
    row.getBoundingClientRect().right,
  );
});

it("shows why a held queued message cannot start and sends it on the thread's model", async () => {
  setup();
  const heldReason = {
    kind: "disabled_instance",
    message:
      "Provider instance claude_2 is disabled for this project, so queued run run:held cannot start.",
    providerInstanceId: "claude_2",
  };
  state.projection = {
    projection: {
      messages: [],
      thread: { modelSelection: { instanceId: "claude_2", model: "opus" } },
    },
  };
  state.workflow = {
    activeRun: null,
    canSendNow: false,
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: {
          id: "run:held",
          userMessageId: "message:held",
          queueHeld: true,
          queueHeldReason: heldReason,
        },
        text: "Later",
        attachments: [],
        message: {
          id: "message:held",
          role: "user",
          createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
          text: "Later",
          delivery: {
            intent: "queue",
            route: "ownTurn",
            state: "accepted",
            adoption: null,
            evidence: null,
            providerTurnId: null,
            queueHeldReason: heldReason,
          },
        },
      },
    ],
  };
  await using _screen = await renderQueue();

  await expect.element(page.getByText("Held: Claude 2 is disabled")).toBeVisible();
  await expect.element(page.getByText("Accepted")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Remove queued message" })).toBeVisible();

  await page.getByRole("button", { name: "Send on Opus" }).click();

  expect(state.commands.at(-1)?.request).toMatchObject({
    input: {
      threadId: "thread:test",
      runId: "run:held",
      modelSelection: { instanceId: "claude_2", model: "opus" },
    },
  });
});

it("keeps a held row's message and remove button inside a narrow pane", async () => {
  setup();
  const heldReason = {
    kind: "runtime_mode_ceiling",
    message: "The thread runs in full access, above the server's auto runtime mode limit.",
  };
  const long = "then run the whole suite and report back with a long line ".repeat(3);
  state.projection = {
    projection: {
      messages: [],
      thread: { modelSelection: { instanceId: "claude_2", model: "opus" } },
    },
  };
  state.workflow = {
    activeRun: null,
    canSendNow: false,
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: {
          id: "run:held",
          userMessageId: "message:held",
          queueHeld: true,
          queueHeldReason: heldReason,
        },
        text: long,
        attachments: [],
      },
    ],
  };
  await using screen = await renderUi(
    <div style={{ width: 360 }}>
      <QueuedRunsControl {...baseProps} />
    </div>,
  );
  await expect.element(page.getByRole("button", { name: "Send on Opus" })).toBeVisible();
  const row = screen.getByRole("listitem").element();
  const text = [...row.querySelectorAll<HTMLElement>("span")].find((node) =>
    node.textContent?.startsWith("then run the whole suite"),
  )!;
  const remove = screen.getByRole("button", { name: "Remove queued message" }).element();
  expect(remove.getBoundingClientRect().right).toBeLessThanOrEqual(
    row.getBoundingClientRect().right,
  );
  expect(text.getBoundingClientRect().width).toBeGreaterThanOrEqual(48);
  const held = row.querySelector<HTMLElement>("[data-queued-run-held-reason]")!;
  expect(getComputedStyle(held).textOverflow).toBe("ellipsis");
});
