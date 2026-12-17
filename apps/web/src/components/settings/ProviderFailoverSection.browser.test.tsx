import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  updates: [] as unknown[],
  targets: [] as ReadonlyArray<unknown>,
}));

vi.mock("./SettingsScopeContext", () => ({
  useSettingsScope: () => ({ target: { projectId: null }, scope: { kind: "environment" } }),
  useOptionalSettingsScope: () => null,
}));
vi.mock("./useScopedSettings", () => ({
  useScopedSettings: () => state.settings,
  useUpdateScopedSettings: () => (patch: unknown) => {
    state.updates.push(patch);
  },
  useScopedSettingsMixed: () => false,
  useClearScopedSettings: () => () => {},
  useClearProjectOverrides: () => () => {},
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentProviders: (() => new Map()) as never,
  usePrimaryEnvironmentId: (() => null) as never,
  usePrimaryEnvironment: (() => null) as never,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
  useEnvironmentsWithScope: (() => new Set(["environment-test"])) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: (() => new Map()) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimarySettingsAvailable: (() => true) as never,
}));
vi.mock("../chat/failoverTargets", () => ({
  useFailoverTargets: () => state.targets,
}));

import "~/index.css";
import type { EnvironmentId, ProviderInstanceId } from "@houston-app/contracts";
import { render } from "../../../test/render";
import { FailoverLabsRow, ProviderFailoverSection } from "./ProviderFailoverSection";

const CLAUDE_A = "claude-a";
const CLAUDE_B = "claude-b";

const target = (instanceId: string) => ({
  target: { instanceId, model: "opus" },
  entry: {
    instanceId,
    driverKind: "claudeAgent",
    displayName: instanceId === CLAUDE_B ? "Claude B" : "Claude A",
    enabled: true,
    models: [],
  },
  label: instanceId === CLAUDE_B ? "Claude B · Opus" : "Claude A · Opus",
  showBadge: false,
});

const section = (readOnly = false) => (
  <ProviderFailoverSection
    environmentId={"environment-test" as EnvironmentId}
    instanceId={CLAUDE_A as ProviderInstanceId}
    displayName="Claude A"
    readOnly={readOnly}
  />
);

const reset = (settings: Record<string, unknown>, targets = [target(CLAUDE_B)]) => {
  state.settings = settings;
  state.updates = [];
  state.targets = targets;
};

const savedSettings = (extra: Record<string, unknown> = {}) => ({
  failover: {
    enabled: true,
    providers: {
      [CLAUDE_A]: {
        fallback: { instanceId: CLAUDE_B, model: "opus" },
        handoverAtPercent: 90,
        returnAfterReset: true,
        ...extra,
      },
    },
  },
});

describe("ProviderFailoverSection", () => {
  it("shows nothing when the server has no failover block", async () => {
    reset({});
    await using view = await render(section());
    expect(view.container.textContent).toBe("");
  });

  it("shows nothing while Failover is off, even with a saved fallback", async () => {
    reset({
      failover: {
        enabled: false,
        providers: { [CLAUDE_A]: { fallback: { instanceId: CLAUDE_B, model: "opus" } } },
      },
    });
    await using view = await render(section());
    expect(view.container.textContent).toBe("");
  });

  it("shows a folded Advanced section with No fallback, and disables the dependent rows", async () => {
    await page.viewport(1100, 800);
    reset({ failover: { enabled: true, providers: {} } });
    await using view = await render(section());
    expect(view.container.textContent).toContain("Advanced");
    expect(view.container.textContent).toContain("No fallback");
    await view.getByRole("button", { name: /Advanced/ }).click();
    expect(view.container.textContent).toContain("Fallback when a limit is reached");
    await expect.element(page.getByRole("combobox", { name: "Hand over early at" })).toBeDisabled();
    await expect
      .element(page.getByRole("switch", { name: "Return after the reset" }))
      .toBeDisabled();
  });

  it("summarises a saved fallback and enables the dependent rows", async () => {
    await page.viewport(1100, 800);
    reset(savedSettings({ handoverAtPercent: 85, returnAfterReset: false }));
    await using view = await render(section());
    expect(view.container.textContent).toContain("Fallback Claude B · Opus");
    await view.getByRole("button", { name: /Advanced/ }).click();
    expect(view.container.textContent).toContain("85%");
    await expect.element(page.getByRole("combobox", { name: "Hand over early at" })).toBeEnabled();
    await expect
      .element(page.getByRole("switch", { name: "Return after the reset" }))
      .toBeEnabled();
  });

  it("offers the resolved targets and None", async () => {
    await page.viewport(1100, 800);
    reset({ failover: { enabled: true, providers: {} } }, [target(CLAUDE_B)]);
    await using view = await render(section());
    await view.getByRole("button", { name: /Advanced/ }).click();
    await page.getByRole("combobox", { name: "Fallback when a limit is reached" }).click();
    const options = (await page.getByRole("option").elements()).map(
      (element) => element.textContent,
    );
    expect(options).toEqual(["Claude B · Opus", "None"]);
    await page.getByRole("option", { name: "None" }).click();
  });

  it("saves a chosen fallback through the settings patch", async () => {
    await page.viewport(1100, 800);
    reset({ failover: { enabled: true, providers: {} } });
    await using view = await render(section());
    await view.getByRole("button", { name: /Advanced/ }).click();
    await page.getByRole("combobox", { name: "Fallback when a limit is reached" }).click();
    await page.getByRole("option", { name: "Claude B · Opus" }).click();
    expect(state.updates).toEqual([
      {
        failover: {
          providers: { [CLAUDE_A]: { fallback: { instanceId: CLAUDE_B, model: "opus" } } },
        },
      },
    ]);
  });

  it("saves the handover percent and the return switch", async () => {
    await page.viewport(1100, 800);
    reset(savedSettings());
    await using view = await render(section());
    await view.getByRole("button", { name: /Advanced/ }).click();
    await page.getByRole("combobox", { name: "Hand over early at" }).click();
    await page.getByRole("option", { name: "80%" }).click();
    await page.getByRole("switch", { name: "Return after the reset" }).click();
    expect(state.updates).toEqual([
      { failover: { providers: { [CLAUDE_A]: { handoverAtPercent: 80 } } } },
      { failover: { providers: { [CLAUDE_A]: { returnAfterReset: false } } } },
    ]);
  });
});

describe("FailoverLabsRow", () => {
  it("is absent when the settings carry no failover block", async () => {
    reset({});
    await using view = await render(<FailoverLabsRow />);
    expect(view.container.textContent).toBe("");
  });

  it("is shown while the block exists, even with Failover off", async () => {
    await page.viewport(1100, 400);
    reset({ failover: { enabled: false, providers: {} } });
    await using view = await render(<FailoverLabsRow />);
    expect(view.container.textContent).toContain("Failover");
    await expect.element(page.getByRole("switch", { name: "Failover" })).not.toBeChecked();
  });

  it("writes the enabled switch", async () => {
    await page.viewport(1100, 400);
    reset({ failover: { enabled: false, providers: {} } });
    await using _view = await render(<FailoverLabsRow />);
    await page.getByRole("switch", { name: "Failover" }).click();
    expect(state.updates).toEqual([{ failover: { enabled: true } }]);
  });
});
