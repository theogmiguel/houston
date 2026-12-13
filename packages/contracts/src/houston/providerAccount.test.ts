import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ServerProvider } from "../server.ts";
import { providerAccountLabel, ServerProviderAccount } from "./providerAccount.ts";

const decodeProvider = Schema.decodeUnknownSync(ServerProvider);
const decodeAccount = Schema.decodeUnknownSync(ServerProviderAccount);
const encodeAccount = Schema.encodeSync(ServerProviderAccount);

const upstreamProvider = {
  instanceId: "claude",
  driver: "claudeAgent",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-12T12:00:00.000Z",
  models: [],
};

describe("ServerProviderAccount", () => {
  it("decodes a provider without an account, as upstream snapshots have none", () => {
    const provider = decodeProvider(upstreamProvider);
    expect("account" in provider).toBe(false);
  });

  it("carries the account on a ServerProvider", () => {
    const account = {
      id: "9f86d081884c7d659a2feaa0c55ad015",
      email: "dev@example.com",
      plan: "Max",
      organization: "Acme",
    };
    expect(decodeProvider({ ...upstreamProvider, account }).account).toEqual(account);
  });

  it("requires an id and leaves the display fields out when unknown", () => {
    expect(decodeAccount({ id: "opaque" })).toEqual({ id: "opaque" });
    expect(() => decodeAccount({ email: "dev@example.com" })).toThrow();
    expect(() => decodeAccount({ id: "  " })).toThrow();
  });

  it("bounds every field", () => {
    expect(decodeAccount({ id: "x".repeat(128) }).id).toHaveLength(128);
    expect(() => decodeAccount({ id: "x".repeat(129) })).toThrow();
    expect(() =>
      decodeAccount({ id: "opaque", email: `${"x".repeat(320)}@example.com` }),
    ).toThrow();
  });

  it("keeps unknown optional fields off the encoded value", () => {
    expect(encodeAccount({ id: "opaque", email: "dev@example.com" })).toEqual({
      id: "opaque",
      email: "dev@example.com",
    });
  });
});

describe("providerAccountLabel", () => {
  it("names the email with its plan and organization", () => {
    expect(
      providerAccountLabel({
        id: "opaque",
        email: "dev@example.com",
        plan: "Max",
        organization: "Acme",
      }),
    ).toBe("dev@example.com · Max · Acme");
  });

  it("falls back to what is known and states an unknown account", () => {
    expect(providerAccountLabel({ id: "opaque", email: "dev@example.com" })).toBe(
      "dev@example.com",
    );
    expect(providerAccountLabel({ id: "opaque", plan: "Max" })).toBe("Max");
    expect(providerAccountLabel({ id: "opaque" })).toBe("Account unknown");
    expect(providerAccountLabel(undefined)).toBe("Account unknown");
  });

  it("redacts only the email when the surface asks for it", () => {
    expect(
      providerAccountLabel(
        { id: "opaque", email: "dev@example.com", plan: "Max", organization: "Acme" },
        { formatEmail: () => "hidden" },
      ),
    ).toBe("hidden · Max · Acme");
  });
});
