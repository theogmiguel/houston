// E11 S2 capture scenarios: Park on a live question, the parked question still listed, its
// answer as a message, and the states where Park stays away. Mounts the whole AppRoot against
// fakeEnvironment.ts. Screenshots are written only with VITE_HOUSTON_CAPTURES=1 and an absolute
// VITE_E11_CAPTURE_DIR; VITE_E11_CAPTURE_LABEL names them before or after the change.
import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  ThreadId,
  TurnItemId,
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
  readonly extraItems?: ReadonlyArray<OrchestrationV2TurnItem>;
};

/** A thread with one pending question, shaped like the states the server can report. */
function questionThread(name: string, overrides: QuestionOverrides = {}): FakeThread {
  const base = threadWithPendingQuestion(name);
  const request = base.runtimeRequests![0]!;
  return {
    ...base,
    ...(overrides.delegated === true ? { subagentOf: ThreadId.make("park-parent") } : {}),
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

const errorItem = (threadId: ThreadId): OrchestrationV2TurnItem => {
  const at = DateTime.makeUnsafe("2026-03-18T09:00:00.000Z");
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
    title: "Answer delivery not confirmed",
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    failure: {
      class: "transport_error",
      message: "The provider did not confirm the answer.",
      code: null,
      retryable: null,
    },
  };
};

const THREADS: ReadonlyArray<FakeThread> = [
  questionThread(NAMES[0]),
  questionThread(NAMES[1], {
    request: {
      responseCapability: {
        type: "live",
        providerSessionId: "park-live-session" as never,
        supportsPark: true,
      },
    },
  }),
  questionThread(NAMES[2], {
    request: { responseCapability: { type: "message" } },
    item: { responseMode: "message" },
  }),
  (() => {
    const base = threadWithPendingQuestion(NAMES[3]);
    const threadId = ThreadId.make(NAMES[3]);
    return questionThread(NAMES[3], {
      request: {
        status: "resolved",
        responseCapability: { type: "message" },
        resolvedAt: DateTime.makeUnsafe("2026-03-18T09:00:00.000Z"),
      },
      item: { status: "completed", responseMode: "message" },
      extraItems: [
        userItem(threadId, base.runs.at(-1)!.id, "park-answered-message", 50, "Which color?\nBlue"),
      ],
    });
  })(),
  questionThread(NAMES[4]),
  questionThread(NAMES[5], {
    delegated: true,
    request: {
      responseCapability: {
        type: "live",
        providerSessionId: "park-delegated-session" as never,
        supportsPark: true,
      },
    },
  }),
  questionThread(NAMES[6], {
    request: {
      responseCapability: {
        type: "live",
        providerSessionId: "park-failure-session" as never,
        supportsPark: true,
      },
    },
    extraItems: [errorItem(ThreadId.make(NAMES[6]))],
  }),
];

installFakeEnvironment(THREADS);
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
  await expectPark(false);
  await shot("01-live-question");
});

it("02 a live question after the change: Park is offered", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[1]));
  await settle();
  // Only the branch offers Park; the before run proves it is absent on main.
  await expectPark(captureLabel === "after");
  await shot("02-live-question");
});

it("03 the same question parked and still listed", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[2]));
  await settle();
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
  await expectPark(false);
  await shot("05-codex");
});

it("06 a delegated task's question has no Park", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[5]));
  await settle();
  await expectPark(false);
  await shot("06-delegated");
});

it("07 a park that could not reach the provider", async () => {
  using _capability = advertiseCapabilities({ questionParking: true });
  await using _app = await mountApp(ThreadId.make(NAMES[6]));
  await settle();
  // The question stays parkable for a retry while the delivery failure is reported.
  await expectPark(captureLabel === "after");
  await expect.element(page.getByText("Which color?").first()).toBeVisible();
  await shot("07-delivery-failure");
});
