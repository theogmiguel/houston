// Feature captures for the failover policy behind Labs. Mounts the whole app (AppRoot,
// index.css) against the in-process fake environment and writes one PNG per scenario. It runs
// only with VITE_FAILOVER_CAPTURE_DIR set, one scenario per run (`-t <name>`).
import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  type ServerProvider,
  type ThreadId,
} from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "./fakeEnvironment";
import { loadEmptyLayout } from "./loadedLayout";
import { fakeTimers, render } from "./render";

vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const captureDir = import.meta.env.VITE_FAILOVER_CAPTURE_DIR as string | undefined;
const WIDTH = 1280;
const HEIGHT = 800;
const NOW = new Date(2026, 11, 13, 14, 28, 0);
const AT = "2026-12-13T14:28:00.000Z";
const CLAUDE_A = ProviderInstanceId.make("claude-a");
const CLAUDE_B = ProviderInstanceId.make("claude-b");
const FALLBACK = { instanceId: CLAUDE_B, model: "opus" };

const provider = (instanceId: ProviderInstanceId, displayName: string): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  displayName,
  enabled: true,
  installed: true,
  version: "2.1.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: AT,
  models: [
    { slug: "opus", name: "Opus", isCustom: false, capabilities: null },
    { slug: "sonnet", name: "Sonnet", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
});
const PROVIDERS = [provider(CLAUDE_A, "Claude A"), provider(CLAUDE_B, "Claude B")];

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const settings = (input: Record<string, unknown>) =>
  decodeSettings({
    providerInstances: {
      [CLAUDE_A]: { driver: "claudeAgent", displayName: "Claude A" },
      [CLAUDE_B]: { driver: "claudeAgent", displayName: "Claude B" },
    },
    ...input,
  });

const FAILOVER_ON = {
  enabled: true,
  providers: {
    [CLAUDE_A]: {
      fallback: FALLBACK,
      handoverAtPercent: 90,
      returnAfterReset: true,
      setAt: AT,
    },
  },
};

const failoverThread = (): FakeThread => ({
  ...threadWithHistory("payments-refactor", 2),
  failover: {
    override: { kind: "inherit" },
    overrideSetAt: AT,
    active: null,
    pending: null,
    declined: null,
    returnRequested: false,
  },
});

interface Scene {
  readonly name: string;
  readonly path: string;
  /** Text visible once the scene has loaded. */
  readonly ready: string;
  readonly threads: () => ReadonlyArray<FakeThread>;
  readonly settings: () => Record<string, unknown>;
  readonly act?: () => Promise<void>;
}

const settle = async (ms = 600) => new Promise((resolve) => setTimeout(resolve, ms));

const openDetails = async () => {
  await page.getByRole("button", { name: "Toggle thread details panel" }).first().click();
  await settle(800);
};

const openFirstAdvanced = async () => {
  await page
    .getByRole("button", { name: /Advanced/ })
    .first()
    .click();
  await settle(500);
};

const SCENES: ReadonlyArray<Scene> = [
  {
    name: "00-labs-failover-before-dark",
    path: "/settings/labs",
    ready: "Optional features",
    threads: () => [failoverThread()],
    settings: () => ({}),
  },
  {
    name: "00-labs-failover-after-dark",
    path: "/settings/labs",
    ready: "Optional features",
    threads: () => [failoverThread()],
    settings: () => ({ failover: { enabled: true, providers: {} } }),
  },
  {
    name: "01-provider-settings-before-dark",
    path: `/settings/providers?instanceId=${CLAUDE_A}`,
    ready: "Claude A",
    threads: () => [failoverThread()],
    settings: () => ({}),
  },
  {
    name: "01-provider-settings-after-advanced-dark",
    path: `/settings/providers?instanceId=${CLAUDE_A}`,
    ready: "Claude A",
    threads: () => [failoverThread()],
    settings: () => ({ failover: FAILOVER_ON }),
    act: openFirstAdvanced,
  },
  {
    name: "01-provider-settings-after-select-dark",
    path: `/settings/providers?instanceId=${CLAUDE_A}`,
    ready: "Claude A",
    threads: () => [failoverThread()],
    settings: () => ({ failover: { enabled: true, providers: {} } }),
    act: async () => {
      await openFirstAdvanced();
      await page.getByRole("combobox", { name: "Fallback when a limit is reached" }).click();
      await settle(500);
    },
  },
  {
    name: "02-thread-details-before-dark",
    path: "/payments-refactor",
    ready: "payments-refactor: question 0",
    threads: () => [failoverThread()],
    settings: () => ({}),
    act: openDetails,
  },
  {
    name: "02-thread-details-after-dark",
    path: "/payments-refactor",
    ready: "Thread payments-refactor",
    threads: () => [failoverThread()],
    settings: () => ({ failover: FAILOVER_ON }),
    act: async () => {
      await openDetails();
      await vi.waitFor(() => expect(document.body.innerText).toContain("Fallback"), {
        timeout: 30_000,
        interval: 250,
      });
      await settle(800);
    },
  },
];

async function mountApp(path: string) {
  window.localStorage.setItem("houston:theme", "dark");
  document.documentElement.classList.toggle("dark", true);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${HEIGHT}px; width: ${WIDTH}px;`;
  return render(<AppRoot router={router} />, { container, router: false });
}

describe.skipIf(!captureDir)("failover captures", () => {
  for (const scene of SCENES) {
    it(
      scene.name,
      async () => {
        // Stores persisted by an earlier scene (panels, drafts) would leak into this one.
        window.localStorage.clear();
        using _clock = fakeTimers({ toFake: ["Date"], now: NOW });
        using _env = installFakeEnvironment(scene.threads(), {
          projectTitle: "orbit-api",
          providers: PROVIDERS,
          settings: settings(scene.settings()),
        });
        loadEmptyLayout();
        __setClientSettingsForTests({
          ...DEFAULT_CLIENT_SETTINGS,
          onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
        });
        await page.viewport(WIDTH, HEIGHT);
        const path = scene.path.startsWith("/settings")
          ? scene.path
          : `/${ENVIRONMENT_ID}/${scene.path as ThreadId}`;
        await using _app = await mountApp(path);
        try {
          await vi.waitFor(() => expect(document.body.innerText).toContain(scene.ready), {
            timeout: 30_000,
            interval: 250,
          });
        } catch (cause) {
          await settle(1_000);
          await page.screenshot({
            path: `${captureDir}/debug-${scene.name}.png`,
            scale: "device",
          } as never);
          throw cause;
        }
        await settle(1_500);
        await scene.act?.();
        await settle(600);
        await page.screenshot({
          path: `${captureDir}/${scene.name}.png`,
          scale: "device",
        } as never);
      },
      120_000,
    );
  }
});
