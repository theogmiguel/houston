import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { useSyncExternalStore } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";

import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import { PrivacyModeHost } from "./PrivacyModeHost";

const providerStore = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    email: "jane@corp.io",
    version: 0,
    listeners,
    /** Replaces the provider list the way a server push does: new objects, same or new names. */
    push(email: string) {
      providerStore.email = email;
      providerStore.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
const masking = vi.hoisted(() => ({ starts: 0 }));

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProviders: (() => {
    useSyncExternalStore(
      (listener) => {
        providerStore.listeners.add(listener);
        return () => providerStore.listeners.delete(listener);
      },
      () => providerStore.version,
    );
    return new Map([["environment-local", [{ auth: { email: providerStore.email } }]]]);
  }) as never,
}));
vi.mock(import("./domMasker"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    startDomMasker: ((...args: Parameters<typeof actual.startDomMasker>) => {
      masking.starts += 1;
      return actual.startDomMasker(...args);
    }) as never,
  };
});

describe("privacy identity", () => {
  it("keeps the document's masker when a provider push changes no name", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    providerStore.email = "jane@corp.io";
    masking.starts = 0;
    await using screen = await render(
      <>
        <p>Signed in as jane@corp.io</p>
        <PrivacyModeHost />
      </>,
      { router: false },
    );
    await vi.waitFor(() => expect(masking.starts).toBe(1));

    for (let push = 0; push < 5; push++) await act(() => providerStore.push("jane@corp.io"));

    expect(masking.starts).toBe(1);
    expect(screen.container.textContent).toContain("Signed in as ‹account›");
  });

  it("builds a new masker when a provider push brings a new name", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    providerStore.email = "jane@corp.io";
    masking.starts = 0;
    await using screen = await render(
      <>
        <p>Signed in as jane@corp.io, mail joe@corp.io</p>
        <PrivacyModeHost />
      </>,
      { router: false },
    );
    await vi.waitFor(() => expect(masking.starts).toBe(1));
    expect(screen.container.textContent).toContain("Signed in as ‹account›, mail ‹e-mail›");

    await act(() => providerStore.push("joe@corp.io"));

    // A signed-in account reads as an account; any other address stays an e-mail.
    await vi.waitFor(() => expect(masking.starts).toBe(2));
    await vi.waitFor(() =>
      expect(screen.container.textContent).toContain("Signed in as ‹e-mail›, mail ‹account›"),
    );
  });
});
