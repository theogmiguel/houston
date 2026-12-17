import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  enabled: true as boolean | undefined,
  override: { kind: "inherit" } as Record<string, unknown> | undefined,
  commands: [] as unknown[],
}));

const TARGETS = [
  {
    target: { instanceId: "claude-a", model: "opus" },
    entry: { instanceId: "claude-a", driverKind: "claudeAgent", displayName: "Claude A" },
    label: "Claude A · Opus",
    showBadge: false,
  },
  {
    target: { instanceId: "claude-b", model: "opus" },
    entry: { instanceId: "claude-b", driverKind: "claudeAgent", displayName: "Claude B" },
    label: "Claude B · Opus",
    showBadge: false,
  },
];

vi.mock("./failoverTargets", () => ({
  useFailoverSettings: () =>
    state.enabled === undefined
      ? undefined
      : {
          enabled: state.enabled,
          providers: {
            "claude-a": { fallback: { instanceId: "claude-b", model: "opus" } },
          },
        },
  useFailoverTargets: () => TARGETS,
  findFailoverTarget: (options: ReadonlyArray<(typeof TARGETS)[number]>, target: unknown) =>
    target === null || target === undefined
      ? undefined
      : options.find(
          (option) =>
            option.target.instanceId === (target as { instanceId: string }).instanceId &&
            option.target.model === (target as { model: string }).model,
        ),
}));
vi.mock("~/state/entities", () => ({
  useThreadProjection: () => ({
    projection: {
      thread: {
        id: "thread-1",
        projectId: "project-1",
        providerInstanceId: "claude-a",
        ...(state.override === undefined ? {} : { failover: { override: state.override } }),
      },
    },
  }),
}));
vi.mock("~/state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => (value: unknown) => {
    state.commands.push(value);
    return Promise.resolve();
  },
}));
vi.mock("~/state/threads", () => ({ threadEnvironment: { setFailover: "setFailover" } }));

import "~/index.css";
import type { EnvironmentId, ThreadId } from "@houston-app/contracts";
import { render } from "../../../test/render";
import { ThreadDetailsFallback } from "./ThreadDetailsFallback";

const row = () => (
  <ThreadDetailsFallback
    environmentId={"environment-test" as EnvironmentId}
    threadId={"thread-1" as ThreadId}
  />
);

const reset = (enabled: boolean | undefined, override?: Record<string, unknown>) => {
  state.enabled = enabled;
  state.override = override;
  state.commands = [];
};

describe("ThreadDetailsFallback", () => {
  it("renders nothing when the server has no failover block or it is off", async () => {
    for (const enabled of [undefined, false]) {
      reset(enabled);
      await using view = await render(row());
      expect(view.container.textContent).toBe("");
    }
  });

  it("shows the inherited fallback and where it comes from", async () => {
    await page.viewport(900, 600);
    reset(true, { kind: "inherit" });
    await using view = await render(row());
    expect(view.container.textContent).toContain("Fallback");
    expect(view.container.textContent).toContain("Claude B · Opus");
    expect(view.container.textContent).toContain("Inherited from Claude A's settings");
  });

  it("marks the inherited target as the default in the menu", async () => {
    await page.viewport(900, 600);
    reset(true, { kind: "inherit" });
    await using view = await render(row());
    await view.getByRole("button", { name: /Fallback when Claude A reaches a limit/ }).click();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Use the provider default");
    expect(text).toContain("No fallback for this thread");
    expect(text).toContain("Default");
  });

  it("saves a chosen target for the thread", async () => {
    await page.viewport(900, 600);
    reset(true, { kind: "inherit" });
    await using view = await render(row());
    await view.getByRole("button", { name: /Fallback when Claude A reaches a limit/ }).click();
    await page.getByRole("menuitemradio", { name: /^Claude B · Opus/ }).click();
    expect(state.commands).toEqual([
      {
        environmentId: "environment-test",
        input: {
          threadId: "thread-1",
          override: "target",
          target: { instanceId: "claude-b", model: "opus" },
        },
      },
    ]);
  });

  it("saves no fallback for the thread", async () => {
    await page.viewport(900, 600);
    reset(true, { kind: "inherit" });
    await using view = await render(row());
    await view.getByRole("button", { name: /Fallback when Claude A reaches a limit/ }).click();
    await page.getByRole("menuitemradio", { name: "No fallback for this thread" }).click();
    expect(state.commands).toEqual([
      { environmentId: "environment-test", input: { threadId: "thread-1", override: "none" } },
    ]);
  });

  it("reads a thread target as set for this thread", async () => {
    await page.viewport(900, 600);
    reset(true, { kind: "target", target: { instanceId: "claude-b", model: "opus" } });
    await using view = await render(row());
    expect(view.container.textContent).toContain("Set for this thread");
  });
});
