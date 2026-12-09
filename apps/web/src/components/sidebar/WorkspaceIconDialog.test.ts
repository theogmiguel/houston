import { describe, expect, it } from "vite-plus/test";

import { defaultMonogram, firstEmoji, isValidMonogram } from "./WorkspaceIconDialog";

describe("workspace icon picker text rules", () => {
  it("takes the first emoji of pasted text, flags and keycaps included, and nothing else", () => {
    expect(firstEmoji("  🚀 launch")).toBe("🚀");
    expect(firstEmoji("🇧🇷")).toBe("🇧🇷");
    expect(firstEmoji("1️⃣")).toBe("1️⃣");
    expect(firstEmoji("👩‍💻")).toBe("👩‍💻");
    expect(firstEmoji("launch 🚀")).toBeNull();
    expect(firstEmoji("© Acme")).toBeNull();
    expect(firstEmoji("™")).toBeNull();
    expect(firstEmoji("©️")).toBe("©️");
    expect(firstEmoji("🛠️ tools")).toBe("🛠️");
    expect(firstEmoji("")).toBeNull();
  });

  it("accepts one or two letters or digits, counting a combined character once", () => {
    expect(isValidMonogram("A")).toBe(true);
    expect(isValidMonogram("CD")).toBe(true);
    expect(isValidMonogram("É9")).toBe(true);
    expect(isValidMonogram("ABC")).toBe(false);
    expect(isValidMonogram("A B")).toBe(false);
    expect(isValidMonogram("")).toBe(false);
  });

  it("starts a monogram from the initials of the name's first two words", () => {
    expect(defaultMonogram("Houston")).toBe("H");
    expect(defaultMonogram("CDV intranet reports")).toBe("CI");
    expect(defaultMonogram("  ##  ")).toBe("W");
  });
});
