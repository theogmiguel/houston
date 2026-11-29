import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { BotsRow } from "./LabsSettingsPanel";

const mocks = vi.hoisted(() => ({
  enabled: false,
  stopping: 0,
  updates: [] as Array<Record<string, unknown>>,
  listeners: new Set<() => void>(),
}));

vi.mock("./useScopedSettings", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  };
  const snapshot = () => mocks.enabled;
  return {
    useScopedSettings: () => ({
      botsEnabled: useSyncExternalStore(subscribe, snapshot),
    }),
    useScopedSettingsMixed: () => false,
    useScopedSettingSource: () => "environment",
    useScopedSettingsWriteAllowed: () => true,
    useUpdateScopedSettings: () => (patch: Record<string, unknown>) => {
      mocks.updates.push(patch);
      if (typeof patch.botsEnabled === "boolean") {
        mocks.enabled = patch.botsEnabled;
        for (const listener of mocks.listeners) listener();
      }
    },
    useClearScopedSettings: () => () => {},
    useClearProjectOverrides: () => () => {},
  };
});

vi.mock("../../state/bots", () => ({
  useBots: () => ({ data: { state: "off", stopping: mocks.stopping, bots: [] } }),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => "env" as never,
}));

it("shows the Labs Bots switch with its current value", async () => {
  mocks.enabled = false;
  mocks.updates = [];
  await using screen = await render(<BotsRow />, { router: "/settings/labs" });
  expect(screen.container.textContent).toContain("Bots");
  expect(screen.container.textContent).toContain("A bot needs a Claude account.");
  await expect
    .element(screen.getByRole("switch", { name: "Bots" }))
    .toHaveAttribute("aria-checked", "false");
});

it("turns on from the switch and back off, keeping the current value", async () => {
  mocks.enabled = false;
  mocks.updates = [];
  mocks.stopping = 3;
  await using screen = await render(<BotsRow />, { router: "/settings/labs" });
  const toggle = screen.container.querySelector<HTMLElement>('[role="switch"][aria-label="Bots"]');

  expect(toggle).not.toBeNull();
  await act(() => toggle!.click());
  await expect
    .element(screen.getByRole("switch", { name: "Bots" }))
    .toHaveAttribute("aria-checked", "true");
  expect(mocks.updates.at(-1)).toEqual({ botsEnabled: true });
  expect(screen.container.textContent).toContain("Stopping 3 bot runs");

  await act(() => toggle!.click());
  await expect
    .element(screen.getByRole("switch", { name: "Bots" }))
    .toHaveAttribute("aria-checked", "false");
  expect(mocks.updates.at(-1)).toEqual({ botsEnabled: false });
  mocks.stopping = 0;
});

it("says how many bot runs are still stopping after it is turned off", async () => {
  mocks.enabled = false;
  mocks.stopping = 2;
  await using screen = await render(<BotsRow />, { router: "/settings/labs" });
  expect(screen.container.textContent).toContain("Stopping 2 bot runs");
  mocks.stopping = 0;
});
