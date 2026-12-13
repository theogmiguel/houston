import { RegistryContext } from "@effect/atom-react";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { AnchoredToastProvider, ToastProvider } from "../ui/toast";
import { AboutSettingsPanel } from "./SettingsPanels";
import { inviteMessage } from "./inviteMessage";

vi.mock(import("../../env"), async (original) => ({
  ...(await original()),
  isDesktopHost: true,
}));

const captureDir = import.meta.env.VITE_HOUSTON_CAPTURE_DIR as string | undefined;
const capturesEnabled = Boolean(captureDir?.trim());

function savedSettings(language: string): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, language });
  return {
    [Symbol.dispose]: () => {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      localStorage.removeItem("houston:client-settings:v1");
    },
  };
}

async function mountAbout(withPasteBox = false) {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ToastProvider>
        <AnchoredToastProvider>
          <AboutSettingsPanel />
          {withPasteBox ? (
            <div style={{ width: "min(720px, calc(100% - 32px))", margin: "16px auto" }}>
              <label htmlFor="pasted-invite">Pasted invite message</label>
              <textarea
                id="pasted-invite"
                rows={4}
                style={{ width: "100%", boxSizing: "border-box", resize: "none" }}
              />
            </div>
          ) : null}
        </AnchoredToastProvider>
      </ToastProvider>
    </RegistryContext.Provider>,
  );
}

describe("AboutSettingsPanel invite row (desktop host)", () => {
  it("shows the invite row beside the version rows and copies the message", async () => {
    using _settings = savedSettings("en");
    await using screen = await mountAbout();

    await expect.element(page.getByRole("button", { name: "Check for Updates" })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Invite someone" })).toBeVisible();

    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Copy invite message" }).click();

    expect(write).toHaveBeenCalledWith(inviteMessage("en"));
    await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
  });
});

describe.skipIf(!capturesEnabled)("invite walkthrough captures (desktop host)", () => {
  it("walks About to the copied confirmation and the pasted message, plus the fallback and error cases", async () => {
    using _settings = savedSettings("en");
    document.documentElement.classList.remove("dark");
    await page.viewport(1440, 900);
    const directory = captureDir!.trim().replace(/\/+$/u, "");

    // 01: the About panel as it stands (before on origin/main, after with the row).
    {
      await using _screen = await mountAbout();
      await expect.element(page.getByRole("heading", { name: "Invite someone" })).toBeVisible();
      await page.screenshot({ path: `${directory}/01-about.png` });
    }

    // 02: activate Invite someone; the anchored copied confirmation shows.
    let copied = "";
    {
      await using screen = await mountAbout();
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockImplementation(async (value: string) => {
          copied = value;
        });
      await screen.getByRole("button", { name: "Copy invite message" }).click();
      await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
      expect(write).toHaveBeenCalledWith(inviteMessage("en"));
      await page.screenshot({ path: `${directory}/02-copied.png` });
      write.mockRestore();
    }

    // 03: the copied value pasted into a text field.
    {
      await using screen = await mountAbout(true);
      const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
      await screen.getByRole("button", { name: "Copy invite message" }).click();
      await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
      expect(write.mock.calls[0]?.[0]).toBe(inviteMessage("en"));
      await page.getByLabelText("Pasted invite message").fill(copied);
      const area = document.getElementById("pasted-invite") as HTMLTextAreaElement | null;
      expect(area?.value).toBe(copied);
      if (area) {
        area.setSelectionRange(0, 0);
        area.scrollLeft = 0;
        area.blur();
      }
      await vi.waitFor(() => {
        expect(area?.scrollLeft).toBe(0);
        expect(area?.selectionStart).toBe(0);
      });
      await page.screenshot({ path: `${directory}/03-pasted.png` });
      write.mockRestore();
    }

    // 04: fallback case - Clipboard API unavailable, execCommand copy succeeds.
    {
      await using screen = await mountAbout();
      const originalClipboard = navigator.clipboard;
      Object.defineProperty(navigator, "clipboard", {
        value: undefined,
        configurable: true,
      });
      Object.defineProperty(document, "execCommand", {
        value: () => true,
        configurable: true,
        writable: true,
      });
      try {
        await screen.getByRole("button", { name: "Copy invite message" }).click();
        await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
        expect(page.getByText("Could not copy invite message").elements()).toHaveLength(0);
        await page.screenshot({ path: `${directory}/04-fallback-copied.png` });
      } finally {
        Object.defineProperty(navigator, "clipboard", {
          value: originalClipboard,
          configurable: true,
        });
      }
    }

    // 05: writeTextToClipboard rejecting - the error toast names the failure.
    {
      await using screen = await mountAbout();
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockRejectedValue(new Error("Permission denied"));
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      await screen.getByRole("button", { name: "Copy invite message" }).click();
      await expect.element(page.getByText("Could not copy invite message")).toBeVisible();
      await expect.element(page.getByText(/Failed to copy invite message/u)).toBeVisible();
      let lastX = Number.NaN;
      await vi.waitFor(() => {
        const rect = page
          .getByText("Could not copy invite message")
          .element()
          .getBoundingClientRect();
        if (rect.x !== lastX) {
          lastX = rect.x;
          throw new Error("error toast is still moving");
        }
      });
      await page.screenshot({ path: `${directory}/05-error.png` });
      write.mockRestore();
      consoleError.mockRestore();
    }
  });
});
