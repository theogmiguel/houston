// E11 S2 capture scenarios: Park on a live question, the parked question still listed, its
// answer as a message, and the states where Park stays away. Mounts the whole AppRoot against
// fakeEnvironment.ts. Screenshots are written only with VITE_HOUSTON_CAPTURES=1 and an absolute
// VITE_E11_CAPTURE_DIR; VITE_E11_CAPTURE_LABEL names them before or after the change.
import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2CreationSource,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE,
  CLAUDE_MODEL,
  CODEX_MODEL,
  ENVIRONMENT_ID,
  advertiseCapabilities,
  installFakeEnvironment,
  threadWithPendingQuestion,
  userItem,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { loadEmptyLayout } from "./loadedLayout";
import { render } from "./render";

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

// The fake server leaves most requests unanswered, which would raise the slow-request toast
// 15s of wall clock after each one, at a different point in every run.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const NAMES = [
  "park-live-before",
  "park-live-after",
  "park-parked",
  "park-answered",
  "park-codex",
  "park-delegated",
  "park-delivery-failure",
] as const;

const COLOR_QUESTION = {
  id: "color",
  header: "Color",
  question: "Which color?",
  options: [{ label: "Blue", description: "Use blue." }],
  multiSelect: false,
};

type QuestionOverrides = {
  readonly request?: Partial<OrchestrationV2RuntimeRequest>;
  readonly item?: Partial<
    Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>
  >;
  readonly delegated?: boolean;
  /** How the child was created; `mcp` is a Houston `delegate_task` child. */
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly extraItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  /** The provider that asked; Park is only offered on Claude. */
  readonly provider?: "codex" | "claude";
};

/** A thread with one pending question, shaped like the states the server can report. */
function questionThread(name: string, overrides: QuestionOverrides = {}): FakeThread {
  const base = threadWithPendingQuestion(name);
  const request = base.runtimeRequests![0]!;
  const claude = overrides.provider === "claude";
  const codex = overrides.provider === "codex";
  return {
    ...base,
    ...(overrides.delegated === true ? { subagentOf: ThreadId.make(NAMES[0]) } : {}),
    ...(overrides.creationSource === undefined ? {} : { creationSource: overrides.creationSource }),
    ...(claude ? { providerInstanceId: CLAUDE, modelSelection: CLAUDE_MODEL } : {}),
    ...(codex ? { providerInstanceId: CODEX_MODEL.instanceId, modelSelection: CODEX_MODEL } : {}),
    runs: claude
      ? base.runs.map((run) => ({
          ...run,
          providerInstanceId: CLAUDE,
          modelSelection: CLAUDE_MODEL,
        }))
      : codex
        ? base.runs.map((run) => ({
            ...run,
            providerInstanceId: CODEX_MODEL.instanceId,
            modelSelection: CODEX_MODEL,
          }))
        : base.runs,
    runtimeRequests: [{ ...request, ...overrides.request }],
    items: [
      ...base.items.map((item) =>
        item.type === "user_input_request"
          ? { ...item, questions: [COLOR_QUESTION], ...overrides.item }
          : item,
      ),
      ...(overrides.extraItems ?? []),
    ],
  };
}

const errorItem = (threadId: ThreadId, occurredAt: DateTime.Utc): OrchestrationV2TurnItem => {
  return {
    id: TurnItemId.make(`${threadId}-delivery-error`),
    type: "error",
    threadId,
    runId: null,
    nodeId: NodeId.make(`${threadId}-node`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 99,
    status: "failed",
    title: "Park delivery not confirmed",
    startedAt: occurredAt,
    completedAt: occurredAt,
    updatedAt: occurredAt,
    failure: {
      class: "transport_error",
      message:
        "Houston could not confirm that the park reached the agent. Try again, or answer the question.",
      code: null,
      retryable: null,
    },
  };
};

const liveParkable = (session: string) => ({
  responseCapability: {
    type: "live" as const,
    providerSessionId: session as never,
    supportsPark: true,
  },
});

const THREADS: ReadonlyArray<FakeThread> = [
  // A real Claude question, but the environment serves no question parking.
  questionThread(NAMES[0], {
    provider: "claude",
    request: liveParkable("park-live-session"),
  }),
  questionThread(NAMES[1], {
    provider: "claude",
    request: liveParkable("park-live-session"),
  }),
  questionThread(NAMES[2], {
    provider: "claude",
    request: { responseCapability: { type: "message" } },
    item: { responseMode: "message" },
  }),
  (() => {
    const base = threadWithPendingQuestion(NAMES[3]);
    const threadId = ThreadId.make(NAMES[3]);
    return questionThread(NAMES[3], {
      provider: "claude",
      request: {
        status: "resolved",
        responseCapability: { type: "message" },
        resolvedAt: DateTime.makeUnsafe("2026-03-17T19:20:00.000Z"),
      },
      item: { status: "completed", responseMode: "message" },
      extraItems: [
        userItem(threadId, base.runs.at(-1)!.id, "park-answered-message", 50, "Which color?\nBlue"),
      ],
    });
  })(),
  // Codex asks in message mode only; its live question cannot end without an answer.
  questionThread(NAMES[4], { provider: "codex" }),
  // A Houston delegate_task child, not a provider-native subagent: it keeps its composer.
  questionThread(NAMES[5], {
    delegated: true,
    creationSource: "mcp",
    provider: "claude",
    request: liveParkable("park-delegated-session"),
  }),
  (() => {
    const thread = questionThread(NAMES[6], {
      provider: "claude",
      request: liveParkable("park-failure-session"),
    });
    return {
      ...thread,
      items: [
        ...thread.items,
        errorItem(ThreadId.make(NAMES[6]), thread.runtimeRequests![0]!.createdAt),
      ],
    };
  })(),
];

installFakeEnvironment(THREADS, {
  claudeProvider: true,
  providerModels: [
    { slug: CODEX_MODEL.model, name: "Default", isCustom: false, capabilities: null },
  ],
});
loadEmptyLayout();
await page.viewport(1400, 900);
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

const capturesEnabled = import.meta.env.VITE_HOUSTON_CAPTURES === "1";
const captureDir = import.meta.env.VITE_E11_CAPTURE_DIR as string | undefined;
const captureLabel = (import.meta.env.VITE_E11_CAPTURE_LABEL as string | undefined) ?? "after";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 1_000));

/** Proves the thread behind the capture really is the provider it shows. */
const expectProvider = async (line: "Claude · Default" | "Codex · Default") => {
  await expect.element(page.getByText(line).first(), { timeout: 10_000 }).toBeVisible();
};

/** The before run is origin/main, where Park does not exist yet. */
const expectPark = async (present: boolean) => {
  await vi.waitFor(
    () => {
      expect(document.querySelector("[data-pending-user-input-park]") !== null).toBe(present);
    },
    { timeout: 10_000 },
  );
};

async function shot(name: string) {
  if (!capturesEnabled || captureDir === undefined) return;
  await page.screenshot({ path: `${captureDir}/${name}-${captureLabel}.png` });
}

async function mountApp(threadId: ThreadId) {
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect
    .element(page.getByText(`Thread ${threadId}`).first(), { timeout: 30_000 })
    .toBeVisible();
  return screen;
}

// A first mount loads lazy route chunks, fonts and the connection at varying times.
it("warm up", async () => {
  await using _app = await mountApp(ThreadId.make(NAMES[0]));
  await document.fonts.ready;
});

it("01 a live question before the change", async () => {
  await using _app = await mountApp(ThreadId.make(NAMES[0]));
  await settle();
  await expectProvider("Claude · Default");
  await expectPark(false);
  await shot("01-live-question");
});

it("02 a live question after the change: Park is offered", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[1]));
  await settle();
  await expectProvider("Claude · Default");
  // Only the branch offers Park; the before run proves it is absent on main.
  await expectPark(captureLabel === "after");
  await shot("02-live-question");
});

it("03 the same question parked and still listed", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[2]));
  await settle();
  await expectProvider("Claude · Default");
  await expectPark(false);
  await expect
    .element(page.getByRole("button", { name: "Dismiss question without answering" }))
    .toBeVisible();
  await shot("03-parked");
});

it("04 the parked question answered as a message", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[3]));
  await settle();
  await expectProvider("Claude · Default");
  await expectPark(false);
  await vi.waitFor(() => {
    expect(document.querySelector("[data-pending-user-input-toggle]")).toBeNull();
    expect(document.body.innerText).toContain("Which color?");
    expect(document.body.innerText).toContain("Blue");
  });
  await shot("04-answered");
});

it("05 a live Codex question has no Park", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[4]));
  await settle();
  await expectProvider("Codex · Default");
  await expectPark(false);
  await shot("05-codex");
});

// A Houston delegate_task child keeps its composer, unlike a provider-native subagent
// whose composer is replaced by the child bar. Its question is shown, but a delegated
// task's question is answered, not parked.
it("06 a delegated task's thread shows its question with no Park", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[5]));
  await settle();
  await expectProvider("Claude · Default");
  await expect.element(page.getByText("Which color?").first()).toBeVisible();
  await expectPark(false);
  await shot("06-delegated");
});

it("07 a park that could not reach the provider", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[6]));
  await settle();
  await expectProvider("Claude · Default");
  // The question stays parkable for a retry while the delivery failure is reported.
  await expectPark(captureLabel === "after");
  await expect.element(page.getByText("Which color?").first()).toBeVisible();
  await shot("07-delivery-failure");
});
