import { RegistryContext } from "@effect/atom-react";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { AnchoredToastProvider, ToastProvider } from "../ui/toast";
import { AboutSettingsPanel } from "./SettingsPanels";
import { inviteMessage } from "./inviteMessage";
import { searchSettings } from "./settingsSearch";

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
            <div style={{ padding: "16px" }}>
              <label htmlFor="pasted-invite">Pasted invite message</label>
              <textarea id="pasted-invite" rows={4} style={{ width: "100%" }} />
            </div>
          ) : null}
        </AnchoredToastProvider>
      </ToastProvider>
    </RegistryContext.Provider>,
  );
}

describe("AboutSettingsPanel invite row (browser host)", () => {
  it("shows the invite row and copies the English message with the anchored confirmation, making no request", async () => {
    using _settings = savedSettings("en");
    await using screen = await mountAbout();

    await expect.element(page.getByRole("heading", { name: "Invite someone" })).toBeVisible();
    await expect
      .element(page.getByText(/Copy a short message with the download link to send yourself/u))
      .toBeVisible();

    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(window, "fetch");
    fetchSpy.mockClear();

    await screen.getByRole("button", { name: "Copy invite message" }).click();

    expect(write).toHaveBeenCalledWith(inviteMessage("en"));
    await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("shows the error toast when writeTextToClipboard rejects, and the panel stays usable", async () => {
    using _settings = savedSettings("en");
    await using screen = await mountAbout();

    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new Error("Permission denied"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await screen.getByRole("button", { name: "Copy invite message" }).click();

    await expect.element(page.getByText("Could not copy invite message")).toBeVisible();
    await expect.element(page.getByText(/Failed to copy invite message/u)).toBeVisible();
    expect(consoleError).toHaveBeenCalled();

    // The panel stays usable: a later click can still copy.
    write.mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Copy invite message" }).click();
    await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
  });

  it("shows the copied confirmation when the Clipboard API is unavailable but the execCommand fallback succeeds", async () => {
    using _settings = savedSettings("en");
    await using screen = await mountAbout();

    const originalClipboard = navigator.clipboard;
    let fallbackText: string | undefined;
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    const execCommand = vi.fn((command: string) => {
      if (command !== "copy") return false;
      const area = document.querySelector<HTMLTextAreaElement>("textarea");
      fallbackText = area?.value;
      return true;
    });
    Object.defineProperty(document, "execCommand", {
      value: execCommand,
      configurable: true,
      writable: true,
    });
    const errorToast = page.getByText("Could not copy invite message");

    try {
      await screen.getByRole("button", { name: "Copy invite message" }).click();

      await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();
      expect(errorToast.elements()).toHaveLength(0);
      expect(execCommand).toHaveBeenCalledWith("copy");
      expect(fallbackText).toBe(inviteMessage("en"));
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it("writes nothing to stored client settings", async () => {
    using _settings = savedSettings("en");
    await using screen = await mountAbout();
    const before = getClientSettings();

    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Copy invite message" }).click();
    await expect.element(page.getByText(/^Copied!$/u)).toBeVisible();

    expect(getClientSettings()).toEqual(before);
  });

  it("finds the invite row through settings search for invite", () => {
    const hits = searchSettings("invite");

    expect(hits).toContainEqual(
      expect.objectContaining({
        id: "invite-someone",
        title: "Invite someone",
        to: "/settings/about",
      }),
    );
    const invite = hits.find((item) => item.id === "invite-someone");
    expect(invite?.searchTerms?.join(" ")).toContain("invite");
    expect(invite?.searchTerms?.join(" ")).toContain("share");
    expect(invite?.searchTerms?.join(" ")).toContain("recommend");
    expect(invite?.searchTerms?.join(" ")).toContain("link");
    expect(invite?.searchTerms?.join(" ")).toContain("download");
  });

  it("localizes the row, description, button and copied message in pt-BR", async () => {
    using _settings = savedSettings("pt-BR");
    await using screen = await mountAbout();

    await expect.element(page.getByRole("heading", { name: "Convidar alguém" })).toBeVisible();
    await expect
      .element(page.getByText(/Copie uma mensagem curta com o link de download/u))
      .toBeVisible();

    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Copiar mensagem de convite" }).click();

    expect(write).toHaveBeenCalledWith(inviteMessage("pt-BR"));
    await expect.element(page.getByText(/^Copiado!$/u)).toBeVisible();
  });
});

describe.skipIf(!capturesEnabled)("invite captures (browser host)", () => {
  it("captures the non-desktop branch About panel", async () => {
    using _settings = savedSettings("en");
    document.documentElement.classList.remove("dark");
    await page.viewport(1440, 900);
    await using _screen = await mountAbout();
    await expect.element(page.getByRole("heading", { name: "Invite someone" })).toBeVisible();

    const directory = captureDir!.trim().replace(/\/+$/u, "");
    await page.screenshot({ path: `${directory}/06-browser-host-about.png` });
  });
});
