import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  value: "off" as "auto" | "off",
  status: undefined as { state: "available" | "not-available"; reason?: string } | undefined,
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
        : {
            serverConfig: {
              agentMemoryStatus: {
                limit: { state: "enforced" },
                pressureStop: state.status,
              },
            },
          },
  })) as never,
}));
vi.mock(import("./useScopedSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  useScopedSettings: (() => ({ agentMemoryPressureStop: state.value })) as never,
  useUpdateScopedSettings: (() => (patch: unknown) => {
    state.updates.push(patch);
  }) as never,
  useScopedSettingsMixed: (() => false) as never,
  useClearScopedSettings: (() => () => {}) as never,
  useClearProjectOverrides: (() => () => {}) as never,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { AgentMemoryPressureRow } from "./SettingsPanels";

const reset = (value: typeof state.value, status: typeof state.status = undefined) => {
  state.value = value;
  state.status = status;
  state.updates = [];
};

describe("AgentMemoryPressureRow", () => {
  it("shows Off by default and says why the stop ships off", async () => {
    await page.viewport(1100, 400);
    reset("off");
    await using view = await render(<AgentMemoryPressureRow />);
    expect(view.container.textContent).toContain("Off");
    expect(view.container.textContent).toContain(
      "Stops the largest agent when memory pressure stays above 10% for 60 s",
    );
    expect(view.container.textContent).toContain(
      "Ships off until a measurement shows it stops only under synthetic overcommit.",
    );
  });

  it("shows On when another client turned it on", async () => {
    await page.viewport(1100, 400);
    reset("auto");
    await using view = await render(<AgentMemoryPressureRow />);
    expect(view.container.textContent).toContain("On");
  });

  it("sends both choices through the settings update", async () => {
    await page.viewport(1100, 400);
    reset("off");
    await using view = await render(<AgentMemoryPressureRow />);
    await view.getByRole("combobox", { name: "Stop agents under memory pressure" }).click();
    await page.getByRole("option", { name: "On" }).click();
    expect(state.updates).toEqual([{ agentMemoryPressureStop: "auto" }]);

    await view.getByRole("combobox", { name: "Stop agents under memory pressure" }).click();
    await page.getByRole("option", { name: "Off" }).click();
    expect(state.updates).toEqual([
      { agentMemoryPressureStop: "auto" },
      { agentMemoryPressureStop: "off" },
    ]);
  });

  it("names each known refusal and a generic one for an unknown reason", async () => {
    await page.viewport(1100, 500);
    const cases = [
      [{ state: "not-available", reason: "windows" } as const, "Not available on Windows"],
      [
        { state: "not-available", reason: "no-pressure-files" } as const,
        "Not available: this system does not report memory pressure",
      ],
      [
        { state: "not-available", reason: "a-newer-refusal" } as const,
        "Not available on this system",
      ],
    ] as const;
    for (const [status, text] of cases) {
      reset("auto", status);
      await using view = await render(<AgentMemoryPressureRow />);
      expect(view.container.textContent).toContain(text);
      expect(view.container.textContent).toContain("On");
    }
  });

  it("says nothing extra when the stop is available", async () => {
    await page.viewport(1100, 400);
    reset("auto", { state: "available" });
    await using view = await render(<AgentMemoryPressureRow />);
    expect(view.container.textContent).not.toContain("Not available");
  });
});
