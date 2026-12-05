import { describe, expect, it } from "vite-plus/test";

import {
  MAX_MCP_FAILURE_REASON_CHARS,
  McpServerNoticeLedger,
  mcpFailureReason,
  mcpSignInNoticeText,
  mcpSignInServerName,
  mcpStartupFailureText,
} from "./mcpSignInNotice.ts";

describe("mcpSignInServerName", () => {
  it.each(["notion", "my-server_2", "claude.ai Gmail", "x".repeat(256)])("keeps %s", (name) => {
    expect(mcpSignInServerName(name)).toBe(name);
  });

  it.each([
    ["empty", ""],
    ["padded", " notion"],
    ["over-long", "x".repeat(257)],
    ["newline", "a\nb"],
    ["escape", "a\u001b[31mb"],
    ["bidi override", "a‮b"],
    ["line separator", "a b"],
  ])("refuses a %s name", (_label, name) => {
    expect(mcpSignInServerName(name)).toBeUndefined();
  });
});

describe("mcpSignInNoticeText", () => {
  it("names the server and the agent", () => {
    expect(mcpSignInNoticeText("notion", "Claude")).toEqual({
      title: "MCP server notion needs a sign-in",
      message: "The notion MCP server needs a sign-in before Claude can use it.",
    });
  });
});

describe("McpServerNoticeLedger", () => {
  it("lets a thread announce each server once", () => {
    const ledger = new McpServerNoticeLedger();
    expect(ledger.claim("thread-1", "linear")).toBe(true);
    expect(ledger.claim("thread-1", "linear")).toBe(false);
    expect(ledger.claim("thread-1", "notion")).toBe(true);
    expect(ledger.claim("thread-2", "linear")).toBe(true);
  });

  it("does not confuse thread and server boundaries", () => {
    const ledger = new McpServerNoticeLedger();
    expect(ledger.claim("a", "bc")).toBe(true);
    expect(ledger.claim("ab", "c")).toBe(true);
  });
});

describe("startup failure text", () => {
  it("bounds a provider's reason and strips control characters", () => {
    const text = mcpStartupFailureText("linear", `boom\u001b[31m\n${"x".repeat(1000)}`);
    expect(text.reason.length).toBeLessThanOrEqual(MAX_MCP_FAILURE_REASON_CHARS + 1);
    expect(text.reason).not.toMatch(/[\u0000-\u001f]/u);
    expect(text.message).toContain("failed to start");
  });

  it("names a missing reason", () => {
    expect(mcpFailureReason("  \n ")).toBe("The server reported no reason.");
  });
});
