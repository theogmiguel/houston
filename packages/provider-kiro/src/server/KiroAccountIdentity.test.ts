import { describe, expect, it } from "@effect/vitest";
import type { ServerProviderAuth } from "@houston-app/contracts";

import { readKiroAccountIdentity } from "./KiroAccountIdentity.ts";

describe("readKiroAccountIdentity", () => {
  it("keys the email its whoami status reports", () => {
    const first = readKiroAccountIdentity({
      auth: { status: "authenticated", label: "Kiro account", email: "Dev@Example.com" },
    });
    const second = readKiroAccountIdentity({
      auth: { status: "authenticated", label: "Kiro account", email: "dev@example.com" },
    });
    const other = readKiroAccountIdentity({
      auth: { status: "authenticated", label: "Kiro account", email: "other@example.com" },
    });
    expect(first!.id).toBe(second!.id);
    expect(first!.id).not.toBe(other!.id);
    expect(first!.email).toBe("Dev@Example.com");
  });

  it("shows no account for an API key, a missing email or a signed-out instance", () => {
    for (const auth of [
      { status: "authenticated", type: "api_key", label: "Kiro API key" },
      { status: "authenticated", label: "Kiro account" },
      { status: "unauthenticated" },
      { status: "unknown" },
    ] satisfies ReadonlyArray<ServerProviderAuth>) {
      expect(readKiroAccountIdentity({ auth })).toBeUndefined();
    }
  });
});
