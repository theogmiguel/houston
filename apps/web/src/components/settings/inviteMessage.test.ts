// @effect-diagnostics nodeBuiltinImport:off - compares the constant against the install guide on disk.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { INVITE_RELEASES_URL, inviteMessage } from "./inviteMessage";

describe("inviteMessage", () => {
  it("composes one message naming Windows and Linux with the releases URL in English", () => {
    const message = inviteMessage("en");

    expect(message).toContain("Houston");
    expect(message).toContain("Windows");
    expect(message).toContain("installer");
    expect(message).toContain("Linux");
    expect(message).toContain(".deb");
    expect(message).toContain(".AppImage");
    expect(message).toContain("architecture");
    expect(message).toContain(INVITE_RELEASES_URL);
  });

  it("composes the same message in Brazilian Portuguese with the URL unchanged", () => {
    const message = inviteMessage("pt-BR");

    expect(message).toContain("Houston");
    expect(message).toContain("Windows");
    expect(message).toContain("instalador");
    expect(message).toContain("Linux");
    expect(message).toContain(".deb");
    expect(message).toContain(".AppImage");
    expect(message).toContain("arquitetura");
    expect(message).toContain(INVITE_RELEASES_URL);
    expect(message).not.toBe(inviteMessage("en"));
  });

  it("falls back to English for an unsupported locale", () => {
    expect(inviteMessage("fr")).toBe(inviteMessage("en"));
  });

  it("carries no personal content beyond the fixed message and link", () => {
    for (const locale of ["en", "pt-BR"] as const) {
      const message = inviteMessage(locale);
      expect(message).not.toMatch(/@|\\d+\\.\\d+\\.\\d+/u);
      expect(message.split(INVITE_RELEASES_URL)).toHaveLength(2);
    }
  });
});

describe("INVITE_RELEASES_URL", () => {
  it("equals the releases link in docs/user/install.md so the two cannot drift", () => {
    const installGuide = NodeFS.readFileSync(
      new URL("../../../../../docs/user/install.md", import.meta.url),
      "utf8",
    );

    expect(INVITE_RELEASES_URL).toBe("https://github.com/theogmiguel/houston/releases");
    expect(installGuide).toContain(INVITE_RELEASES_URL);
  });
});
