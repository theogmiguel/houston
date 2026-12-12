import { describe, expect, it, vi } from "vite-plus/test";
import { loadHeicTo } from "./heicTo";

vi.mock("heic-to/csp?url", () => ({
  default: "data:text/javascript,throw new Error('asset failed')",
}));

describe("loadHeicTo", () => {
  it("retries the asset import after a rejection instead of caching it", async () => {
    const first = loadHeicTo();
    await expect(first).rejects.toThrow();
    const second = loadHeicTo();
    expect(second).not.toBe(first);
    await expect(second).rejects.toThrow();
  });
});
