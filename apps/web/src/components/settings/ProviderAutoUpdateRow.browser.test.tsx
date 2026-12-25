import type { ServerProvider } from "@houston-app/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ProviderAutoUpdateRow } from "./ProviderAutoUpdateRow";
import { SettingsRowLayoutContext } from "./settingsLayout";

const row = (props: { allProviders: boolean; liveProvider?: ServerProvider }) => (
  <SettingsRowLayoutContext value="line">
    <ProviderAutoUpdateRow
      liveProvider={props.liveProvider}
      instanceEnabled
      allProviders={props.allProviders}
      updateChecks
      readOnly={false}
      onChange={vi.fn()}
    />
  </SettingsRowLayoutContext>
);

it("shows why an automatic update failed on a one-line row", async () => {
  const screen = await render(
    row({
      allProviders: false,
      liveProvider: {
        autoUpdate: {
          checkedAt: "2026-01-01T00:00:00.000Z",
          outcome: "failed",
          message: "Update failed",
          command: "npm install -g agent",
          exitCode: 243,
          stderrTail: "EACCES: permission denied",
        },
      } as unknown as ServerProvider,
    }),
  );

  await expect.element(screen.getByText(/exit 243/).first()).toBeVisible();
  await expect.element(screen.getByText("EACCES: permission denied")).toBeVisible();
});

it("says what holds a locked switch", async () => {
  const screen = await render(row({ allProviders: true }));

  await expect.element(screen.getByText("On for every provider in Connections.")).toBeVisible();
});
