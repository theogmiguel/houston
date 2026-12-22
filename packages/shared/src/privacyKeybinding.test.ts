import { STATIC_KEYBINDING_COMMANDS } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_KEYBINDINGS, DEFAULT_RESOLVED_KEYBINDINGS } from "./keybindings.ts";

describe("privacy.toggle default", () => {
  it("is a keybinding command", () => {
    expect(STATIC_KEYBINDING_COMMANDS).toContain("privacy.toggle");
  });

  it("is bound once, to a chord no other default uses, in every focus context", () => {
    const rules = DEFAULT_KEYBINDINGS.filter((rule) => rule.command === "privacy.toggle");
    expect(rules).toEqual([{ key: "mod+alt+shift+p", command: "privacy.toggle" }]);
    const sameChord = DEFAULT_KEYBINDINGS.filter((rule) => rule.key === "mod+alt+shift+p");
    expect(sameChord).toHaveLength(1);
  });

  it("compiles to a resolved shortcut", () => {
    const resolved = DEFAULT_RESOLVED_KEYBINDINGS.find((rule) => rule.command === "privacy.toggle");
    expect(resolved?.shortcut).toMatchObject({
      key: "p",
      altKey: true,
      shiftKey: true,
      modKey: true,
    });
    expect(resolved?.whenAst).toBeUndefined();
  });
});
