import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";

import { __setClientSettingsForTests, updateClientSettings } from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import { PrivacyTerminalNote } from "./PrivacyTerminalNote";

it("says terminal output is not masked only while privacy mode is on", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  await using screen = await render(<PrivacyTerminalNote />, { router: false });
  expect(screen.container.textContent).toBe("");

  await act(() => updateClientSettings({ privacyModeEnabled: true }));
  await vi.waitFor(() => expect(screen.container.textContent).toBe("Terminal output isn’t masked"));

  await act(() => updateClientSettings({ privacyModeEnabled: false }));
  await vi.waitFor(() => expect(screen.container.textContent).toBe(""));
});
