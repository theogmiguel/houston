import { describe, expect, it } from "@effect/vitest";
import type { ServerProviderAuth } from "@houston-app/contracts";

import { readCursorAccountIdentity } from "./CursorAccountIdentity.ts";

const auth = (fields: ServerProviderAuth): ServerProviderAuth => fields;

describe("readCursorAccountIdentity", () => {
  it("keys a browser sign-in on its lowercased email", () => {
    const upper = readCursorAccountIdentity({
      auth: auth({
        status: "authenticated",
        type: "browser",
        label: "Cursor account",
        email: "Dev@Example.com",
      }),
    });
    const lower = readCursorAccountIdentity({
      auth: auth({
        status: "authenticated",
        type: "browser",
        label: "Cursor account",
        email: "dev@example.com",
      }),
    });
    const other = readCursorAccountIdentity({
      auth: auth({
        status: "authenticated",
        type: "browser",
        label: "Cursor account",
        email: "other@example.com",
      }),
    });
    expect(upper).toEqual({ id: lower!.id, email: "Dev@Example.com" });
    expect(upper!.id).not.toBe(other!.id);
  });

  it("shows no account for an API key, a missing email or a signed-out instance", () => {
    for (const fields of [
      { status: "authenticated", type: "api-key", label: "Cursor API key" },
      { status: "authenticated", type: "browser", label: "Cursor account" },
      { status: "unauthenticated" },
      { status: "unknown" },
    ] satisfies ReadonlyArray<ServerProviderAuth>) {
      expect(readCursorAccountIdentity({ auth: fields })).toBeUndefined();
    }
  });
});
