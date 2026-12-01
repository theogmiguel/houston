import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { WS_METHODS, WsRpcGroup } from "../rpc.ts";
import {
  HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH,
  HoustonMcpOAuthCompleteSignInInput,
  HoustonMcpOAuthCompleteSignInResult,
  HoustonMcpOAuthError,
  HoustonMcpOAuthSignInInput,
  HoustonMcpOAuthSignInResult,
  HoustonMcpOAuthStatus,
  HoustonMcpOAuthStatusInput,
} from "./mcpOAuth.ts";

describe("MCP OAuth RPC contracts", () => {
  it("registers every method under the houston namespace", () => {
    expect(WS_METHODS.houstonMcpOAuthStatus).toBe("houston.mcpOAuth.status");
    expect(WS_METHODS.houstonMcpOAuthSignIn).toBe("houston.mcpOAuth.signIn");
    expect(WS_METHODS.houstonMcpOAuthCompleteSignIn).toBe("houston.mcpOAuth.completeSignIn");
    expect(WS_METHODS.houstonMcpOAuthSignOut).toBe("houston.mcpOAuth.signOut");
    for (const method of [
      WS_METHODS.houstonMcpOAuthStatus,
      WS_METHODS.houstonMcpOAuthSignIn,
      WS_METHODS.houstonMcpOAuthCompleteSignIn,
      WS_METHODS.houstonMcpOAuthSignOut,
    ]) {
      expect(WsRpcGroup.requests.has(method), method).toBe(true);
    }
  });

  it("accepts the environment owner and a project owner, and nothing else", () => {
    const decode = Schema.decodeUnknownSync(HoustonMcpOAuthStatusInput);
    expect(decode({ owner: "environment", server: "linear" }).owner).toBe("environment");
    expect(decode({ owner: "project:proj-1", server: "linear" }).owner).toBe("project:proj-1");
    for (const owner of ["", "machine", "project:", "project: "]) {
      expect(() => decode({ owner, server: "linear" }), owner).toThrow();
    }
    expect(() =>
      decode({ owner: `project:${"x".repeat(HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH)}`, server: "x" }),
    ).toThrow();
  });

  it("takes an optional callback mode and manual client", () => {
    const decode = Schema.decodeUnknownSync(HoustonMcpOAuthSignInInput);
    expect(decode({ owner: "environment", server: "linear" }).callbackMode).toBeUndefined();
    expect(
      decode({
        owner: "environment",
        server: "linear",
        callbackMode: "paste",
        client: { clientId: "id" },
      }).callbackMode,
    ).toBe("paste");
    expect(() =>
      decode({ owner: "environment", server: "linear", callbackMode: "browser" }),
    ).toThrow();
  });

  it("returns an http authorization URL and the actual callback mode", () => {
    const decode = Schema.decodeUnknownSync(HoustonMcpOAuthSignInResult);
    expect(
      decode({ authorizationUrl: "http://127.0.0.1:27184/authorize", callbackMode: "loopback" }),
    ).toBeDefined();
    expect(() =>
      decode({ authorizationUrl: "javascript:alert(1)", callbackMode: "loopback" }),
    ).toThrow();
  });

  it("takes the pasted address and returns only a timestamp", () => {
    const decodeInput = Schema.decodeUnknownSync(HoustonMcpOAuthCompleteSignInInput);
    expect(
      decodeInput({
        owner: "environment",
        server: "linear",
        callbackUrl: "http://127.0.0.1:27184/oauth/callback?code=a&state=b",
      }),
    ).toBeDefined();
    expect(Object.keys(HoustonMcpOAuthCompleteSignInResult.fields)).toEqual(["signedInAt"]);
  });

  it("models the three status states", () => {
    const decode = Schema.decodeUnknownSync(HoustonMcpOAuthStatus);
    expect(
      decode({
        owner: "environment",
        server: "linear",
        state: "signed-in",
        expiresAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBeDefined();
    expect(
      decode({
        owner: "environment",
        server: "linear",
        state: "needs-sign-in",
        reason: "Sign in again.",
      }),
    ).toBeDefined();
    expect(decode({ owner: "environment", server: "linear", state: "signed-out" })).toBeDefined();
    expect(() =>
      decode({ owner: "environment", server: "linear", state: "needs-sign-in" }),
    ).toThrow();
  });

  it("carries no cause on the error", () => {
    const error = new HoustonMcpOAuthError({
      kind: "failed",
      owner: "environment",
      server: "linear",
      message: "failed",
    });
    expect(Object.keys(error)).not.toContain("cause");
  });
});
