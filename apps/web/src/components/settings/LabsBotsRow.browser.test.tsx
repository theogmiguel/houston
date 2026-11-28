import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { BotsRow } from "./LabsSettingsPanel";

const mocks = vi.hoisted(() => ({
  enabled: false,
  stopping: 0,
  updates: [] as Array<Record<string, unknown>>,
}));

vi.mock("./useScopedSettings", () => ({
  useScopedSettings: () => ({ botsEnabled: mocks.enabled }),
  useScopedSettingsMixed: () => false,
  useScopedSettingSource: () => "environment",
  useScopedSettingsWriteAllowed: () => true,
  useUpdateScopedSettings: () => (patch: Record<string, unknown>) => {
    mocks.updates.push(patch);
  },
  useClearScopedSettings: () => () => {},
  useClearProjectOverrides: () => () => {},
}));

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

it("says how many bot runs are still stopping after it is turned off", async () => {
  mocks.enabled = false;
  mocks.stopping = 2;
  await using screen = await render(<BotsRow />, { router: "/settings/labs" });
  expect(screen.container.textContent).toContain("Stopping 2 bot runs");
  mocks.stopping = 0;
});
