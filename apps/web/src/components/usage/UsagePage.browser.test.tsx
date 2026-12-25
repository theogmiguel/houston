import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  UsageDay,
  type ServerProvider,
  type UsageBucket,
  type UsageProviderKind,
  type UsageThreadRow,
  EnvironmentId,
} from "@houston-app/contracts";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/fonts";
import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  ENVIRONMENT_ID,
} from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
type FakeDriver = import("../../../test/fakeEnvironment").FakeDriver;

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const plan = vi.hoisted(() => ({
  providers: null as null | readonly unknown[],
  /** Adds a second machine that could not be read. */
  offlineMachine: false,
}));

vi.mock(import("~/state/usage"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useUsage: (...args: Parameters<typeof actual.useUsage>) => {
      const usage = actual.useUsage(...args);
      if (!plan.offlineMachine) return usage;
      const laptop = {
        ...usage.selectedEnvironments[0]!,
        environmentId: EnvironmentId.make("laptop"),
        label: "laptop",
        error: "The connection closed.",
        summary: null,
      };
      return { ...usage, selectedEnvironments: [...usage.selectedEnvironments, laptop] };
    },
  };
});

// The fake environment reports one provider without limits, so each test lays its own over it.
vi.mock(import("~/state/presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const source = actual.environmentPresentations.presentationsWithProvidersAtom;
  const withPlan = Atom.make((get) => {
    const map = get(source);
    if (plan.providers === null) return map;
    return new Map(
      [...map].map(([id, presentation]) => [
        id,
        presentation.serverConfig
          ? {
              ...presentation,
              serverConfig: {
                ...presentation.serverConfig,
                providers: plan.providers as readonly ServerProvider[],
              },
            }
          : presentation,
      ]),
    );
  });
  const withRetention = Atom.make((get) => {
    const map = get(actual.environmentPresentations.presentationsAtom);
    return new Map(
      [...map].map(([id, presentation]) => {
        const config = presentation.serverConfig;
        if (!config) return [id, presentation];
        const capabilities = { ...config.environment.capabilities, usageHistoryRetention: true };
        const environment = { ...config.environment, capabilities };
        return [id, { ...presentation, serverConfig: { ...config, environment } }];
      }),
    );
  });
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: withRetention,
      presentationsWithProvidersAtom: withPlan,
    },
  };
});

const NOW = new Date(2026, 11, 22, 14, 32).getTime();
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).toISOString();

const WINDOWS = {
  claudeAgent: [
    ["session", "session", "Session", at(22, 17), 300, 78],
    ["weekly", "weekly", "Weekly", at(25, 9), 10_080, 34],
    ["weekly-opus", "weekly", "Weekly Opus", at(25, 9), 10_080, 61],
  ],
  codex: [
    ["session", "session", "Session", at(22, 18, 10), 300, 12],
    ["weekly", "weekly", "Weekly", at(27, 20), 10_080, 45],
  ],
} as const;

function planProviders(
  used?: Partial<Record<keyof typeof WINDOWS, readonly number[]>>,
): ServerProvider[] {
  const checkedAt = new Date(NOW).toISOString();
  return (["claudeAgent", "codex"] as const).map((driver) => ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: WINDOWS[driver].map(
        ([id, kind, label, resetsAt, windowDurationMins, usedPercent], index) => ({
          id,
          kind,
          label,
          resetsAt,
          windowDurationMins,
          usedPercent: used?.[driver]?.[index] ?? usedPercent,
        }),
      ),
    },
  }));
}

const tokens = (scale: number) => ({
  uncachedInputTokens: Math.round(24_000 * scale),
  cachedInputTokens: Math.round(940_000 * scale),
  cacheCreationTokens: Math.round(30_000 * scale),
  outputTokens: Math.round(6_000 * scale),
  reasoningTokens: 0,
});

/** A repeatable 0..1 value, so captures do not change between runs. */
const noise = (a: number, b: number) => {
  const value = Math.sin(a * 127.1 + b * 311.7) * 43_758.5453;
  return value - Math.floor(value);
};

const MODELS: ReadonlyArray<readonly [UsageProviderKind, string, number]> = [
  ["claude", "claude-opus-5-5", 9],
  ["codex", "gpt-5.4", 4],
  ["opencode", "glm-4.7", 0.6],
];

function buckets(): UsageBucket[] {
  return MODELS.flatMap(([provider, model, weight], index) =>
    Array.from({ length: 30 }, (_, daysAgo) => {
      const date = new Date(2026, 11, 22 - daysAgo, 12);
      const scale = weight * (0.2 + 1.4 * noise(index, daysAgo));
      return {
        day: UsageDay.make(
          `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
        ),
        provider,
        model,
        totals: tokens(scale),
        costUsd: scale * 1.6,
        cacheSavingsUsd: scale * 7,
        costSource: "modelPriced" as const,
        records: 4,
        unpricedRecords: 0,
        sessions: 1,
      };
    }),
  );
}

const TITLES = [
  "Split the orchestrator projection",
  "Backtest quarterly rebalance rules",
  "Fix the flaky export test",
  "Usage screen redesign",
  "Import broker statements from PDF",
  "Add date filters to the report builder",
  "Review the merge queue retry loop",
  "Bump dependencies",
  "Triage overnight error reports",
];

const threads = (titles: readonly string[] = TITLES) =>
  titles.map((title, index) => ({ ...threadWithHistory(`thread-${index}`, 1), title }));

function threadRows(count = TITLES.length): UsageThreadRow[] {
  const row = (threadId: string | null, index: number, weight: number): UsageThreadRow => ({
    threadId: threadId === null ? null : ThreadId.make(threadId),
    projectId: threadId === null ? null : PROJECT_ID,
    provider: index % 3 === 2 ? "codex" : "claude",
    model: index % 3 === 2 ? "gpt-5.4" : "claude-opus-5-5",
    sourceKey: index % 3 === 2 ? 1 : 0,
    totals: tokens(weight),
    costUsd: weight * 1.6,
    cacheSavingsUsd: weight,
  });
  return [
    ...Array.from({ length: count }, (_, index) => row(`thread-${index}`, index, 9 - index * 0.8)),
    row(null, 0, 4.5),
  ];
}

interface Setup {
  readonly path?: string;
  readonly width?: number;
  readonly height?: number;
}

async function mount({ path = "/usage", width = 1440, height = 900 }: Setup = {}) {
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    timestampFormat: "12-hour",
  });
  await page.viewport(width, height);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  startMainAppLocationTracking(router);
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${height}px; width: ${width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { screen, router };
}

const TIMEOUT = 60_000;
const settle = (ms = 700) =>
  // oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
  new Promise((resolve) => setTimeout(resolve, ms));

const find = <E extends Element = HTMLElement>(selector: string) =>
  vi.waitFor(
    () => {
      const element = document.querySelector<E>(selector);
      expect(element).not.toBeNull();
      return element!;
    },
    { timeout: 20_000 },
  );

const bodyText = () => document.querySelector("[data-usage-body]")?.textContent ?? "";

/** The fake server, plus a reset of what a test leaves behind once it is disposed. */
function environment(
  usage?: Parameters<typeof installFakeEnvironment>[1],
  titles?: readonly string[],
) {
  const stack = new DisposableStack();
  stack.defer(() => {
    plan.providers = null;
    plan.offlineMachine = false;
    localStorage.removeItem("houston:usage-page-preferences:v1");
    vi.useRealTimers();
    // Answers are cached per window, and the next test asks for the same ones.
    appAtomRegistry.reset();
  });
  stack.use(installFakeEnvironment(threads(titles), { projectTitle: "Houston", ...usage }));
  return stack;
}

it(
  "answers whether you can keep working, what uses it and how it has been going",
  async () => {
    vi.setSystemTime(NOW);
    plan.providers = planProviders();
    using _environment = environment({
      usage: { buckets: buckets(), threadRows: threadRows() },
    });
    const { screen, router } = await mount();
    await using _screen = screen;
    await vi.waitFor(() => expect(bodyText()).toContain("Split the orchestrator projection"), {
      timeout: 20_000,
    });
    expect(bodyText()).toContain("Claude runs out around 3:15");
    expect(bodyText()).toContain("Not linked to a thread");
    expect(bodyText()).toContain("at API prices in 30 days.");
    expect(document.querySelector("[data-usage-limits] [data-projected]")).not.toBeNull();
    // No thread sidebar behind a full screen page.
    const popup = document.querySelector<HTMLElement>("[data-app-modal]")!;
    expect(popup.getBoundingClientRect().left).toBe(0);
    expect(popup.getBoundingClientRect().width).toBe(1440);

    await page.getByRole("button", { name: /^Split the orchestrator projection/ }).click();
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/thread-0`),
    );
  },
  TIMEOUT,
);

it.each(["/settings/usage", "/settings/usage#usage-history-retention"])(
  "redirects %s to the Usage page",
  async (path) => {
    using _environment = environment({ usage: { buckets: [] } });
    const { screen, router } = await mount({ path });
    await using _screen = screen;
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/usage"));
    expect(router.state.location.hash).toBe(path.split("#")[1] ?? "");
  },
  TIMEOUT,
);

it(
  "Escape and Back to threads return to the page Usage was opened from",
  async () => {
    using _environment = environment({ usage: { buckets: buckets() } });
    const { screen, router } = await mount({ path: "/pull-requests" });
    await using _screen = screen;
    await router.navigate({ to: "/usage" });
    await find("[data-usage-body]");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/pull-requests"));
    await router.navigate({ to: "/usage" });
    await page.getByRole("button", { name: "Back to threads" }).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/pull-requests"));
  },
  TIMEOUT,
);

it(
  "offers models only when the server cannot tell threads apart",
  async () => {
    using _environment = environment({ usage: { buckets: buckets() } });
    const { screen } = await mount();
    await using _screen = screen;
    await vi.waitFor(() => expect(bodyText()).toContain("glm-4.7"), { timeout: 20_000 });
    const group = document.querySelector('[aria-label="Group by"]')!;
    expect(group.textContent).toBe("Models");
  },
  TIMEOUT,
);

it(
  "says why usage could not be read",
  async () => {
    using _environment = environment({ usage: { buckets: [], error: "permission denied" } });
    const { screen } = await mount();
    await using _screen = screen;
    await vi.waitFor(() => expect(bodyText()).toContain("Usage could not be read."), {
      timeout: 20_000,
    });
  },
  TIMEOUT,
);

interface Shot {
  readonly theme?: "light";
  readonly used?: Parameters<typeof planProviders>[0];
  readonly width?: number;
  readonly height?: number;
  /** Grow the window to the whole page. */
  readonly whole?: true;
  readonly read?: "loading" | "failed" | "empty";
  readonly click?: readonly string[];
  readonly menu?: string;
  readonly titles?: readonly string[];
  readonly offlineMachine?: boolean;
  readonly noLimits?: true;
}

const LONG = TITLES.map(
  (title) => `${title}, and then everything else that the first message asked for in detail`,
);

const SHOTS: ReadonlyArray<readonly [string, Shot]> = [
  ["usage-dark", {}],
  ["usage-full-dark", { whole: true }],
  ["usage-projects-dark", { whole: true, click: ["Projects"] }],
  ["usage-models-dark", { whole: true, click: ["Models"] }],
  ["usage-year-dark", { whole: true, click: ["1 year"] }],
  ["usage-light", { whole: true, theme: "light" }],
  ["usage-healthy-dark", { used: { claudeAgent: [20, 10, 12], codex: [8, 20] } }],
  ["usage-partial-dark", { offlineMachine: true }],
  ["usage-limited-dark", { used: { claudeAgent: [100, 34, 61] } }],
  ["usage-no-limits-dark", { noLimits: true }],
  ["usage-empty-dark", { read: "empty" }],
  ["usage-loading-dark", { read: "loading", noLimits: true }],
  ["usage-failed-dark", { read: "failed", noLimits: true }],
  ["usage-long-titles-dark", { whole: true, titles: LONG }],
  ["usage-details-dark", { menu: "Usage details" }],
  ["usage-accounts-dark", { menu: "Limits by account" }],
  ["usage-retention-dark", { menu: "History retention" }],
  ["usage-narrow", { whole: true, width: 820 }],
  ["usage-phone", { whole: true, width: 390, height: 844 }],
];

async function photograph(name: string) {
  const picture = await page.screenshot({ base64: true, save: false });
  await commands.writeCapture(
    name,
    typeof picture === "string" ? picture : (picture as { base64: string }).base64,
  );
}

it.each(SHOTS)(
  "captures %s",
  async (name, shot) => {
    if ((await commands.captureDirectory()) === null) return;
    const { width = 1440, height = 900, read, titles = TITLES } = shot;
    vi.setSystemTime(NOW);
    plan.offlineMachine = shot.offlineMachine ?? false;
    plan.providers = shot.noLimits || read === "empty" ? [] : planProviders(shot.used);
    using _environment = environment(
      read === "loading"
        ? {}
        : {
            usage:
              read === "failed"
                ? { buckets: [], error: "Houston cannot open the session files: permission denied" }
                : read === "empty"
                  ? { buckets: [], threadRows: [] }
                  : { buckets: buckets(), threadRows: threadRows() },
          },
      titles,
    );
    const { screen } = await mount({ width, height });
    await using _screen = screen;
    setAppearanceMode(shot.theme ?? "dark");
    await find("[data-usage-body]");
    await settle(1800);
    for (const label of shot.click ?? []) {
      await page.getByRole("button", { name: label, exact: true }).click();
    }
    if (shot.menu) {
      await page.getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name: shot.menu }).click();
    }
    await document.fonts.ready;
    await settle(1200);
    if (shot.whole) {
      const scroller = await find("[data-usage-scroll]");
      const grown = height + Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      await page.viewport(width, grown);
      screen.container.style.height = `${grown}px`;
      await settle();
    }
    await photograph(name);
  },
  TIMEOUT,
);
