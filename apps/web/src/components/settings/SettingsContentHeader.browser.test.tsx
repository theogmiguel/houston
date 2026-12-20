import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { SettingsContentHeader } from "./SettingsContentHeader";

const WINDOW_WIDTH = 390;

/** The frameless window's native buttons, as a width: the room a header's end must leave. */
function nativeControlsInset(container: HTMLElement): number {
  const probe = document.createElement("div");
  probe.style.width = "var(--workspace-native-controls-inset)";
  container.append(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}

describe("SettingsContentHeader", () => {
  it.each([
    { name: "phone", phone: true },
    { name: "desktop", phone: false },
  ])("keeps its actions clear of the native window buttons ($name)", async ({ phone }) => {
    const container = document.createElement("div");
    container.className = "custom-chrome";
    container.style.cssText = `width: ${WINDOW_WIDTH}px;`;
    await using screen = await render(
      <SettingsContentHeader phone={phone} breadcrumb={<span>Settings</span>}>
        <button type="button" aria-label="Restore defaults">
          R
        </button>
      </SettingsContentHeader>,
      { container, router: false },
    );

    const inset = nativeControlsInset(container);
    const action = screen.getByRole("button", { name: "Restore defaults" }).element();

    expect(inset).toBeGreaterThan(0);
    expect(action.getBoundingClientRect().right).toBeLessThanOrEqual(WINDOW_WIDTH - inset);
  });

  it("reserves nothing where the window has no frameless buttons", async () => {
    const container = document.createElement("div");
    container.style.cssText = `width: ${WINDOW_WIDTH}px;`;
    await using screen = await render(
      <SettingsContentHeader phone breadcrumb={<span>Settings</span>}>
        <button type="button" aria-label="Restore defaults">
          R
        </button>
      </SettingsContentHeader>,
      { container, router: false },
    );

    const action = screen.getByRole("button", { name: "Restore defaults" }).element();

    expect(WINDOW_WIDTH - action.getBoundingClientRect().right).toBeLessThan(24);
  });
});
