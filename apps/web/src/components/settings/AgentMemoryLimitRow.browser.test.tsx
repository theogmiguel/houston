import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  limit: "auto" as "auto" | "off" | number,
  status: undefined as
    | { state: "enforced" | "not-enforced" | "degraded"; reason?: string }
    | undefined,
  updates: [] as unknown[],
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimaryEnvironmentId: (() => null) as never,
  usePrimaryEnvironment: (() => null) as never,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
  useEnvironmentsWithScope: (() => new Set<string>()) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: (() => new Map()) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimarySettingsAvailable: (() => true) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOptionalSettingsScope: (() => null) as never,
  useSettingsScope: (() => ({
    environment:
      state.status === undefined
        ? null
        : { serverConfig: { agentMemoryStatus: { limit: state.status } } },
  })) as never,
}));
vi.mock(import("./useScopedSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  useScopedSettings: (() => ({ agentMemoryLimit: state.limit })) as never,
  useUpdateScopedSettings: (() => (patch: unknown) => {
    state.updates.push(patch);
  }) as never,
  useScopedSettingsMixed: (() => false) as never,
  useClearScopedSettings: (() => () => {}) as never,
  useClearProjectOverrides: (() => () => {}) as never,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { AgentMemoryLimitRow } from "./SettingsPanels";

const reset = (limit: typeof state.limit, status: typeof state.status = undefined) => {
  state.limit = limit;
  state.status = status;
  state.updates = [];
};

describe("AgentMemoryLimitRow", () => {
  it("shows Auto (8 GiB) by default and explains the stop", async () => {
    await page.viewport(1100, 400);
    reset("auto");
    await using view = await render(<AgentMemoryLimitRow />);
    expect(view.container.textContent).toContain("Auto (8 GiB)");
    expect(view.container.textContent).toContain(
      "Stops an agent that reaches its own memory limit",
    );
    expect(view.container.textContent).toContain("A change applies to the next launch.");
  });

  it("claims swap is held off only while the limit applies", async () => {
    await page.viewport(1100, 400);
    const cases = [
      ["auto", undefined, true],
      ["auto", { state: "enforced" }, true],
      ["off", { state: "enforced" }, false],
      ["auto", { state: "not-enforced", reason: "windows" }, false],
    ] as const;
    for (const [limit, status, shown] of cases) {
      reset(limit, status);
      await using view = await render(<AgentMemoryLimitRow />);
      expect(view.container.textContent?.includes("Agent memory is never swapped.")).toBe(shown);
    }
  });

  it("sends the chosen GiB value through the settings update", async () => {
    await page.viewport(1100, 400);
    reset("auto");
    await using view = await render(<AgentMemoryLimitRow />);
    await view.getByRole("combobox", { name: "Agent memory limit" }).click();
    await page.getByRole("option", { name: "12 GiB" }).click();
    expect(state.updates).toEqual([{ agentMemoryLimit: 12 }]);
  });

  it("shows a value another client already stored", async () => {
    await page.viewport(1100, 400);
    reset(16);
    await using view = await render(<AgentMemoryLimitRow />);
    expect(view.container.textContent).toContain("16 GiB");
  });

  it("names Windows as the refusal and keeps the chosen value visible", async () => {
    await page.viewport(1100, 400);
    reset(12, { state: "not-enforced", reason: "windows" });
    await using view = await render(<AgentMemoryLimitRow />);
    expect(view.container.textContent).toContain("Not enforced on Windows");
    expect(view.container.textContent).toContain("12 GiB");
  });

  it("names each known refusal and a generic one for an unknown reason", async () => {
    await page.viewport(1100, 500);
    const cases = [
      [
        { state: "not-enforced", reason: "no-user-manager" } as const,
        "Not enforced: no systemd user manager",
      ],
      [
        { state: "not-enforced", reason: "no-memory-controller" } as const,
        "Not enforced: the systemd user manager has no memory controller",
      ],
      [
        { state: "degraded", reason: "no-oom-policy" } as const,
        "Enforced, but a kill cannot be attributed on this systemd",
      ],
      [
        { state: "not-enforced", reason: "a-newer-refusal" } as const,
        "Not enforced on this system",
      ],
    ] as const;
    for (const [status, text] of cases) {
      reset("auto", status);
      await using view = await render(<AgentMemoryLimitRow />);
      expect(view.container.textContent).toContain(text);
    }
  });
});
