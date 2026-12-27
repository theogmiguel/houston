// The Connections tab in the real app shell, its machines composed here. With HOUSTON_CAPTURE_DIR
// set it also photographs each state:
//   HOUSTON_CAPTURE_DIR=/tmp/shots pnpm --filter @houston-app/web exec vp test run \
//     --project browser src/components/settings/tabs/connections/ConnectionsTab.browser.test.tsx
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/fonts";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  threadWithHistory,
  ENVIRONMENT_ID,
  type FakeDriver,
} from "../../../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../../../test/loadedLayout";
import { render } from "../../../../../test/render";
import type { MachineSnapshot } from "./connectionsModel";
import type { Machine } from "./useMachines";

const machines = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock(import("./useMachines"), async (original) => ({
  ...(await original()),
  useMachines: () => machines.list as Machine[],
}));
vi.mock(
  "../../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

function provider(driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const http = (url: string) => ({
  enabled: true,
  transport: { type: "http" as const, url, headers: [] },
});
const secretHttp = {
  enabled: true,
  transport: {
    type: "http" as const,
    url: "https://mcp.linear.app/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
  },
};

const opencode = { driver: ProviderDriverKind.make("opencode"), enabled: true };

const snapshot = (
  settings: Partial<ServerSettings>,
  providers: ReadonlyArray<ServerProvider>,
  rest: Partial<MachineSnapshot> = {},
): MachineSnapshot => ({
  settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
  providers,
  mcpStatus: [],
  mcpStatusError: null,
  sourceControl: [
    { kind: "github", label: "GitHub", status: "available", auth: { status: "authenticated" } },
  ] as never,
  sourceControlError: null,
  trackers: [],
  inference: [],
  ...rest,
});

function machine(
  id: string,
  label: string,
  state: Machine["state"],
  data: MachineSnapshot | null,
  primary = false,
): Machine {
  return {
    environmentId: id === "primary" ? ENVIRONMENT_ID : EnvironmentId.make(id),
    label,
    primary,
    state,
    snapshot: data,
    environment: {
      environmentId: EnvironmentId.make(id),
      label,
      displayUrl: "build.tail1234.ts.net",
      serverConfig: null,
      entry: { target: { _tag: primary ? "PrimaryConnectionTarget" : "BearerConnectionTarget" } },
      connection: { phase: state === "offline" ? "offline" : "connected", error: null },
    } as never,
  };
}

const laptop = machine(
  "primary",
  "theo-Latitude-3550",
  "ready",
  snapshot(
    {
      mcpServers: {
        playwright: {
          enabled: true,
          transport: { type: "stdio", command: "npx", args: ["playwright"], env: [] },
        },
        linear: secretHttp,
      },
      providerInstances: {
        [ProviderInstanceId.make("opencode")]: opencode,
        [ProviderInstanceId.make("claudeAgent_work")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude for a very long client workspace name",
        },
      },
    },
    [
      provider("claudeAgent"),
      provider("claudeAgent", { instanceId: ProviderInstanceId.make("claudeAgent_work") }),
      provider("codex"),
      provider("opencode", {
        versionAdvisory: {
          status: "behind_latest",
          currentVersion: "1.0.0",
          latestVersion: "1.1.0",
          updateCommand: "opencode upgrade",
          canUpdate: true,
          checkedAt: "2026-07-24T12:00:00.000Z",
          message: "Update available.",
        },
      }),
    ],
    {
      mcpStatus: [
        {
          name: "playwright",
          summary: "npx",
          enabled: true,
          state: "connected",
        },
        { name: "linear", summary: "linear", enabled: true, state: "needs-sign-in" },
      ],
    },
  ),
  true,
);
const server = machine(
  "build",
  "build-server",
  "ready",
  snapshot(
    {
      mcpServers: { docs: http("https://docs.example.com/mcp") },
      providerInstances: { [ProviderInstanceId.make("opencode")]: opencode },
    },
    [
      provider("claudeAgent", { auth: { status: "unauthenticated" }, status: "error" }),
      provider("codex"),
      provider("opencode", { installed: false, status: "error" }),
    ],
    {
      mcpStatus: [{ name: "docs", summary: "docs", enabled: true, state: "connected" }],
      inference: [
        {
          id: "ollama",
          displayName: "Ollama",
          baseUrl: "http://127.0.0.1:11434",
          enabled: true,
          status: "ready",
          checkedAt: null,
          models: [],
        },
      ] as never,
    },
  ),
);

async function open(
  section: "agents" | "tools" | "local-models" = "agents",
  size: { readonly width: number; readonly height: number } = { width: 1400, height: 900 },
) {
  await page.viewport(size.width, size.height);
  const environment = installFakeEnvironment([threadWithHistory("thread-one", 1)]);
  loadEmptyLayout();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/settings/connections?section=${section}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = `height: ${size.height}px; width: ${size.width}px;`;
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect
    .element(page.getByRole("button", { name: "Add connection" }), { timeout: 8_000 })
    .toBeInTheDocument();
  await document.fonts.ready;
  return {
    router,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

describe("the Connections tab", () => {
  it("shows every machine's answer in its own column", async () => {
    machines.list = [laptop, server];
    await using _app = await open();
    await expect.element(button("Ready: Codex on theo-Latitude-3550")).toBeVisible();
    await expect.element(button("Sign in: Claude on build-server")).toBeVisible();
    await expect.element(button("Update: OpenCode on theo-Latitude-3550")).toBeVisible();
    await expect.element(button("Install: OpenCode on build-server")).toBeVisible();
    await button("Tools").click();
    await expect.element(button("Copy here: playwright on build-server")).toBeVisible();
    await button("Local models").click();
    await expect.element(button("Add: Ollama on theo-Latitude-3550")).toBeVisible();
    expect(document.querySelector('[aria-label^="Environment scope"]')).toBeNull();
  });

  it("opens an agent on the machine whose cell was pressed", async () => {
    machines.list = [laptop, server];
    await using app = await open();
    await button("Sign in: Claude on build-server").click();
    await expect.poll(() => app.router.state.location.pathname).toBe("/settings/providers");
    expect(app.router.state.location.search).toMatchObject({
      machine: "build",
      instanceId: "claudeAgent",
    });
  });

  it("asks for a secret instead of copying one", async () => {
    machines.list = [laptop, server];
    await using _app = await open("tools");
    await button("Copy here: linear on build-server").click();
    await expect.element(page.getByRole("dialog").last()).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Headers name" }))
      .toHaveValue("Authorization");
    const value = document.querySelector<HTMLInputElement>('[aria-label="Headers value"]')!;
    expect(value.value).toBe("");
    expect(value.placeholder).not.toContain("leave blank to keep it");
  });

  it("shows another machine's command before adding it", async () => {
    machines.list = [laptop, server];
    await using _app = await open("tools");
    await button("Copy here: playwright on build-server").click();
    await expect.element(page.getByRole("dialog").last()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Add server" })).toBeVisible();
  });

  it("shows a failed update on its cell", async () => {
    machines.list = [{ ...laptop, environmentId: EnvironmentId.make("gone") }];
    await using _app = await open();
    await button("Update: OpenCode on theo-Latitude-3550").click();
    await expect.element(page.getByRole("alert").first()).toBeVisible();
  });

  it("reads Unknown for an offline machine and offers to reconnect", async () => {
    machines.list = [laptop, machine("build", "build-server", "offline", null)];
    await using _app = await open();
    await expect.element(button("Reconnect")).toBeVisible();
    await expect.element(page.getByText("Unknown").first()).toBeVisible();
    expect(document.querySelector('[aria-label$="on build-server"]')).toBeNull();
  });

  it("keeps the names in view while many machines scroll", async () => {
    machines.list = [
      laptop,
      server,
      ...["ci-one", "ci-two", "ci-three", "ci-four"].map((name) =>
        machine(name, name, "ready", server.snapshot),
      ),
    ];
    await using _app = await open();
    const row = document.querySelector('[data-connection-row="Codex"]')!;
    const scroller = row.closest(".overflow-x-auto")!;
    const name = row.firstElementChild!;
    const before = name.getBoundingClientRect().left;
    scroller.scrollLeft = scroller.scrollWidth;
    expect(scroller.scrollLeft).toBeGreaterThan(0);
    expect(name.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      scroller.getBoundingClientRect().left,
    );
    expect(name.getBoundingClientRect().left).toBeLessThanOrEqual(before);
  });
});

// Photographs wait for paint (theme class, menus), which no DOM event announces.
// oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
const settle = () => new Promise((resolve) => setTimeout(resolve, 900));

async function photograph(name: string) {
  await settle();
  const picture = await page.screenshot({ base64: true });
  const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
  await commands.writeCapture(name, base64);
}

describe("Connections captures", () => {
  it.each([
    ["connections", "dark", [laptop, server], { width: 1440, height: 900 }],
    ["connections-tall", "dark", [laptop, server], { width: 1440, height: 1400 }],
    ["connections-light", "light", [laptop, server], { width: 1440, height: 1400 }],
    ["connections-one-machine", "dark", [laptop], { width: 1440, height: 900 }],
    [
      "connections-offline",
      "dark",
      [laptop, machine("build", "build-server", "offline", null)],
      { width: 1440, height: 900 },
    ],
    [
      "connections-loading",
      "dark",
      [
        machine("primary", "theo-Latitude-3550", "loading", null, true),
        machine("build", "build-server", "loading", null),
      ],
      { width: 1440, height: 900 },
    ],
    [
      "connections-empty",
      "dark",
      [
        machine(
          "primary",
          "theo-Latitude-3550",
          "ready",
          snapshot({}, [], { sourceControl: [] }),
          true,
        ),
      ],
      { width: 1440, height: 900 },
    ],
    ["connections-narrow", "dark", [laptop, server], { width: 820, height: 1100 }],
    ["connections-phone", "dark", [laptop, server], { width: 390, height: 844 }],
  ] as const)("photographs %s", async (name, mode, list, size) => {
    if ((await commands.captureDirectory()) === null) return;
    machines.list = [...list];
    setAppearanceMode(mode);
    await using _app = await open("agents", size);
    await photograph(name);
  });

  it("photographs the add menu, the tools and a copy with secrets", async () => {
    if ((await commands.captureDirectory()) === null) return;
    machines.list = [laptop, server];
    setAppearanceMode("dark");
    await using _app = await open("tools", { width: 1440, height: 1100 });
    await button("Add connection").click();
    await photograph("connections-add-menu");
    await userEvent.keyboard("{Escape}");
    await photograph("connections-tools");
    await button("Copy here: linear on build-server").click();
    await photograph("connections-copy-secret");
  });
});

describe("the agent screen captures", () => {
  it.each([
    ["agent", "dark", "authenticated", { width: 1440, height: 1700 }],
    ["agent-light", "light", "authenticated", { width: 1440, height: 1700 }],
    ["agent-signed-out", "dark", "unauthenticated", { width: 1440, height: 1100 }],
    ["agent-phone", "dark", "unauthenticated", { width: 390, height: 844 }],
  ] as const)("photographs %s", async (name, mode, status, size) => {
    if ((await commands.captureDirectory()) === null) return;
    await page.viewport(size.width, size.height);
    setAppearanceMode(mode);
    const environment = installFakeEnvironment([threadWithHistory("thread-one", 1)], {
      providers: [
        provider("claudeAgent", {
          auth: { status },
          status: status === "authenticated" ? "ready" : "error",
        }),
      ],
    });
    loadEmptyLayout();
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const path = `/settings/providers?machine=${ENVIRONMENT_ID}&instanceId=claudeAgent`;
    const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
    await router.load();
    const container = document.createElement("div");
    container.style.cssText = `height: ${size.height}px; width: ${size.width}px;`;
    const screen = await render(<AppRoot router={router} />, { container, router: false });
    await expect.element(page.getByText("In Houston"), { timeout: 8_000 }).toBeInTheDocument();
    await document.fonts.ready;
    await photograph(name);
    await screen[Symbol.asyncDispose]();
    environment[Symbol.dispose]();
  });
});
