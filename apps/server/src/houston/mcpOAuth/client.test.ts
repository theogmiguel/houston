// @effect-diagnostics globalFetchInEffect:off -- approving a sign-in is one local HTTP request.
// @effect-diagnostics nodeBuiltinImport:off -- the test uses `fetch` against local fakes.
// @effect-diagnostics preferSchemaOverJson:off -- the fakes parse their own test payloads.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { FetchHttpClient } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as McpOAuthClient from "./client.ts";
import { McpUpstreamServers } from "./servers.ts";
import {
  type FakeMcpServer,
  type FakeOAuthServer,
  makeMemorySecretStore,
  startFakeMcpServer,
  startFakeOAuthServer,
} from "./testkit.ts";

const OWNER = "environment";
const SERVER = "linear";
const INPUT = { owner: OWNER, server: SERVER };

const clientLayer = (input: {
  readonly auth: FakeOAuthServer;
  readonly mcp: FakeMcpServer;
  readonly store: ReturnType<typeof makeMemorySecretStore>;
}) =>
  McpOAuthClient.layer.pipe(
    Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, input.store.service)),
    Layer.provide(
      Layer.succeed(
        McpUpstreamServers,
        McpUpstreamServers.of({
          resolve: (owner, server) =>
            Effect.succeed(
              owner === OWNER && server === SERVER ? { url: input.mcp.url } : undefined,
            ),
          list: Effect.succeed([INPUT]),
        }),
      ),
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeCrypto.layer),
  );

interface Fakes {
  readonly auth: FakeOAuthServer;
  readonly mcp: FakeMcpServer;
  readonly store: ReturnType<typeof makeMemorySecretStore>;
}

/** Approves the sign-in on the fake authorization server and returns the redirect address. */
const approve = (authorizationUrl: string) =>
  Effect.promise(async () => {
    const response = await fetch(authorizationUrl, { redirect: "manual" });
    const location = response.headers.get("location");
    if (location === null) throw new Error(`authorize returned HTTP ${response.status}`);
    return location;
  });

const signIn = (
  client: McpOAuthClient.McpOAuthClient["Service"],
  clientOptions: {
    readonly client?: { readonly clientId: string; readonly clientSecret?: string };
  } = {},
) =>
  Effect.gen(function* () {
    const started = yield* client.signIn({ ...INPUT, callbackMode: "paste", ...clientOptions });
    const callbackUrl = yield* approve(started.authorizationUrl);
    yield* client.completeSignIn({ ...INPUT, callbackUrl });
    return started;
  });

const runClient = <A, E>(
  effect: (client: McpOAuthClient.McpOAuthClient["Service"], fake: Fakes) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const auth = yield* Effect.acquireRelease(startFakeOAuthServer(), (server) =>
        Effect.sync(() => server.close()),
      );
      const mcp = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
        Effect.sync(() => server.close()),
      );
      const fake: Fakes = { auth, mcp, store: makeMemorySecretStore() };
      mcp.state.authorizationServerOrigin = auth.origin;
      return yield* Effect.gen(function* () {
        const client = yield* McpOAuthClient.McpOAuthClient;
        return yield* effect(client, fake);
      }).pipe(Effect.provide(clientLayer(fake)));
    }),
  );

describe("MCP OAuth discovery", () => {
  it.effect("reads the protected resource from a 401 challenge when the root is absent", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.mcp.state.protectedResourcePath = "/metadata/prm";
        fake.mcp.state.requireAuthorization = "Bearer unused";
        fake.mcp.state.challengeMetadataUrl = `${fake.mcp.origin}/metadata/prm`;

        const started = yield* signIn(client);
        expect(started.callbackMode).toBe("paste");
        const status = yield* client.status(INPUT);
        expect(status.state).toBe("signed-in");
      }),
    ),
  );

  it.effect("falls back to the root well-known protected resource", () =>
    runClient((client) =>
      Effect.gen(function* () {
        yield* signIn(client);
        expect((yield* client.status(INPUT)).state).toBe("signed-in");
      }),
    ),
  );

  it.effect("falls back to the OpenID configuration when RFC 8414 metadata is missing", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.oidcOnly = true;
        yield* signIn(client);
        expect((yield* client.status(INPUT)).state).toBe("signed-in");
      }),
    ),
  );

  it.effect("registers a public PKCE client dynamically with the loopback redirect", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        expect(fake.auth.requests.registrations).toHaveLength(1);
        expect(fake.auth.requests.registrations[0]).toMatchObject({
          client_name: "Houston",
          redirect_uris: ["http://127.0.0.1:27184/oauth/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
        // The fake compares the verifier's S256 challenge, so a successful exchange proves it.
        expect(fake.auth.requests.token[0]?.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      }),
    ),
  );

  it.effect("uses a supplied client when the server offers no registration", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.noRegistration = true;
        yield* signIn(client, { client: { clientId: "manual-id", clientSecret: "manual-secret" } });
        expect(fake.auth.requests.registrations).toHaveLength(0);
        expect(fake.auth.requests.authorizationRequests[0]?.clientId).toBe("manual-id");
        expect(fake.auth.requests.token[0]?.authorization).toMatch(/^Basic /);
      }),
    ),
  );

  it.effect("does not reuse a stored client after the authorization server changes", () =>
    runClient((client, fake) =>
      Effect.scoped(
        Effect.gen(function* () {
          fake.auth.state.noRegistration = true;
          yield* signIn(client, {
            client: { clientId: "manual-id", clientSecret: "manual-secret" },
          });
          const moved = yield* Effect.acquireRelease(startFakeOAuthServer(), (server) =>
            Effect.sync(() => server.close()),
          );
          moved.state.noRegistration = true;
          fake.mcp.state.authorizationServerOrigin = moved.origin;
          const error = yield* client.signIn({ ...INPUT, callbackMode: "paste" }).pipe(Effect.flip);
          expect(error.kind).toBe("registration-failed");
          expect(moved.requests.authorizationRequests).toHaveLength(0);
          expect(moved.requests.token).toHaveLength(0);
        }),
      ),
    ),
  );
});

describe("MCP OAuth loopback", () => {
  it.effect("finishes the sign-in from the loopback listener", () =>
    runClient((client) =>
      Effect.gen(function* () {
        const started = yield* client.signIn(INPUT);
        expect(started.callbackMode).toBe("loopback");
        expect(new URL(started.authorizationUrl).searchParams.get("redirect_uri")).toBe(
          "http://127.0.0.1:27184/oauth/callback",
        );
        const callbackUrl = yield* approve(started.authorizationUrl);
        const response = yield* Effect.promise(() => fetch(callbackUrl));
        const body = yield* Effect.promise(() => response.text());
        expect(response.status, body).toBe(200);
        // The listener answers only after it stored the tokens.
        expect((yield* client.status(INPUT)).state).toBe("signed-in");
      }),
    ),
  );
});

describe("MCP OAuth callbacks", () => {
  it.effect("rejects a callback whose state does not belong to the sign-in", () =>
    runClient((client) =>
      Effect.gen(function* () {
        const started = yield* client.signIn({ ...INPUT, callbackMode: "paste" });
        const callbackUrl = yield* approve(started.authorizationUrl);
        const tampered = new URL(callbackUrl);
        tampered.searchParams.set("state", "not-the-state");
        const error = yield* client
          .completeSignIn({ ...INPUT, callbackUrl: tampered.toString() })
          .pipe(Effect.flip);
        expect(error.kind).toBe("callback-rejected");
        // The refusal names the expected shape and never repeats the pasted address.
        expect(error.message).not.toContain("code-");
        expect(error.message).toContain("does not belong");
      }),
    ),
  );
});

describe("MCP OAuth refreshes", () => {
  it.effect("does not refresh a token that is still valid", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        const before = fake.auth.requests.token.length;
        const token = yield* client.accessToken(INPUT);
        expect(token._tag).toBe("Some");
        expect(fake.auth.requests.token).toHaveLength(before);
      }),
    ),
  );

  it.effect("refreshes an expired token", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        yield* signIn(client);
        const token = yield* client.accessToken(INPUT);
        expect(token._tag).toBe("Some");
        expect(fake.auth.requests.token.at(-1)?.grantType).toBe("refresh_token");
        expect((yield* client.status(INPUT)).state).toBe("signed-in");
      }),
    ),
  );

  it.effect("reports when the user signed in, and keeps it across a refresh", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        const started = yield* client.signIn({ ...INPUT, callbackMode: "paste" });
        const callbackUrl = yield* approve(started.authorizationUrl);
        const completed = yield* client.completeSignIn({ ...INPUT, callbackUrl });
        const signedIn = yield* client.status(INPUT);
        expect(signedIn).toMatchObject({ state: "signed-in", signedInAt: completed.signedInAt });

        yield* client.accessToken(INPUT);
        expect(fake.auth.requests.token.at(-1)?.grantType).toBe("refresh_token");
        expect(yield* client.status(INPUT)).toMatchObject({ signedInAt: completed.signedInAt });
      }),
    ),
  );

  it.effect("moves to needs-sign-in when a refresh is refused", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        yield* signIn(client);
        fake.auth.state.failRefresh = true;
        const token = yield* client.accessToken(INPUT);
        expect(token._tag).toBe("None");
        const status = yield* client.status(INPUT);
        expect(status.state).toBe("needs-sign-in");
        expect(status.state === "needs-sign-in" ? status.reason : "").toContain("Sign in again");
        expect(JSON.stringify(status)).not.toContain("SECRET_");
      }),
    ),
  );

  it.effect("keeps the refresh token when the token endpoint is unavailable", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        yield* signIn(client);
        for (const reply of [
          { status: 503, body: "upstream unavailable" },
          { status: 429, body: JSON.stringify({ error: "slow_down" }) },
          { status: 400, body: JSON.stringify({ error: "invalid_request" }) },
          { status: 200, body: "not a token" },
        ]) {
          fake.auth.state.refreshReply = reply;
          const token = yield* client.accessToken(INPUT);
          expect(token._tag, `HTTP ${reply.status}`).toBe("None");
          expect([...fake.store.stored.keys()].some((name) => name.endsWith("-refresh"))).toBe(
            true,
          );
          expect((yield* client.status(INPUT)).state).toBe("signed-in");
        }
        fake.auth.state.refreshReply = null;
        expect((yield* client.accessToken(INPUT))._tag).toBe("Some");
      }),
    ),
  );

  it.effect("deletes the tokens only when the server rejects the grant or the client", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        for (const [status, error] of [
          [400, "invalid_grant"],
          [401, "invalid_client"],
        ] as const) {
          yield* signIn(client);
          fake.auth.state.refreshReply = { status, body: JSON.stringify({ error }) };
          expect((yield* client.accessToken(INPUT))._tag, error).toBe("None");
          expect([...fake.store.stored.keys()].some((name) => name.endsWith("-refresh"))).toBe(
            false,
          );
          expect((yield* client.status(INPUT)).state).toBe("needs-sign-in");
        }
      }),
    ),
  );

  it.effect("shares one refresh between concurrent callers", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        yield* signIn(client);
        const refreshCalls = fake.auth.requests.token.filter(
          (request) => request.grantType === "refresh_token",
        ).length;
        fake.auth.state.refreshDelayMs = 100;
        const results = yield* Effect.all([client.accessToken(INPUT), client.accessToken(INPUT)], {
          concurrency: "unbounded",
        });
        expect(results.every((result) => result._tag === "Some")).toBe(true);
        const refreshAfter = fake.auth.requests.token.filter(
          (request) => request.grantType === "refresh_token",
        ).length;
        expect(refreshAfter - refreshCalls).toBe(1);
      }),
    ),
  );

  it.effect("revokes the tokens and reports signed-out", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        const result = yield* client.signOut(INPUT);
        expect(result.signedOut).toBe(true);
        expect(fake.auth.requests.revocations.map((entry) => entry.hint)).toEqual([
          "refresh_token",
          "access_token",
        ]);
        expect(fake.store.stored.size).toBe(0);
        expect((yield* client.status(INPUT)).state).toBe("signed-out");
      }),
    ),
  );

  it.effect("keeps the stored access token out of an exchange failure", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.failToken = true;
        const started = yield* client.signIn({ ...INPUT, callbackMode: "paste" });
        const callbackUrl = yield* approve(started.authorizationUrl);
        const error = yield* client.completeSignIn({ ...INPUT, callbackUrl }).pipe(Effect.flip);
        expect(JSON.stringify(error)).not.toContain("SECRET_");
        expect(error.kind).toBe("failed");
      }),
    ),
  );
});

describe("MCP OAuth status", () => {
  it.effect("reports signed-out before a sign-in", () =>
    runClient((client) =>
      Effect.gen(function* () {
        expect((yield* client.status(INPUT)).state).toBe("signed-out");
      }),
    ),
  );

  it.effect("refuses a server that is not configured", () =>
    runClient((client) =>
      Effect.gen(function* () {
        const error = yield* client
          .signIn({ owner: OWNER, server: "not-configured", callbackMode: "paste" })
          .pipe(Effect.flip);
        expect(error.kind).toBe("not-configured");
      }),
    ),
  );
});

describe("MCP OAuth tokens are bound to their URL", () => {
  const ACCESS = `mcp-oauth-${OWNER}-${SERVER}-access`;
  const REFRESH = `mcp-oauth-${OWNER}-${SERVER}-refresh`;

  /** The client resolves the server through `current.url`, which a test moves after sign-in. */
  const runMovable = <A, E>(
    effect: (
      client: McpOAuthClient.McpOAuthClient["Service"],
      fake: Fakes & { readonly moved: FakeMcpServer; readonly current: { url: string } },
    ) => Effect.Effect<A, E>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const auth = yield* Effect.acquireRelease(startFakeOAuthServer(), (server) =>
          Effect.sync(() => server.close()),
        );
        const mcp = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
          Effect.sync(() => server.close()),
        );
        const moved = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
          Effect.sync(() => server.close()),
        );
        mcp.state.authorizationServerOrigin = auth.origin;
        const store = makeMemorySecretStore();
        const current = { url: mcp.url };
        const layer = McpOAuthClient.layer.pipe(
          Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, store.service)),
          Layer.provide(
            Layer.succeed(
              McpUpstreamServers,
              McpUpstreamServers.of({
                resolve: (owner, server) =>
                  Effect.succeed(
                    owner === OWNER && server === SERVER ? { url: current.url } : undefined,
                  ),
                list: Effect.succeed([INPUT]),
              }),
            ),
          ),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(NodeCrypto.layer),
        );
        return yield* Effect.gen(function* () {
          const client = yield* McpOAuthClient.McpOAuthClient;
          return yield* effect(client, { auth, mcp, store, moved, current });
        }).pipe(Effect.provide(layer));
      }),
    );

  const expectDiscarded = (
    client: McpOAuthClient.McpOAuthClient["Service"],
    store: Fakes["store"],
  ) =>
    Effect.gen(function* () {
      const status = yield* client.status(INPUT);
      expect(status.state).toBe("needs-sign-in");
      expect(status.state === "needs-sign-in" ? status.reason : "").toBe(
        `The URL configured for ${SERVER} changed since sign-in. Sign in again.`,
      );
      expect(store.stored.has(ACCESS)).toBe(false);
      expect(store.stored.has(REFRESH)).toBe(false);
    });

  it.effect("accessToken never returns the old token for a changed URL and deletes it", () =>
    runMovable((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        expect(fake.store.stored.has(ACCESS)).toBe(true);
        fake.current.url = fake.moved.url;
        const token = yield* client.accessToken(INPUT);
        expect(token._tag).toBe("None");
        yield* expectDiscarded(client, fake.store);
        expect(fake.moved.requests).toHaveLength(0);
      }),
    ),
  );

  it.effect("a refresh after the URL changed is not attempted and the tokens are deleted", () =>
    runMovable((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        const refreshesBefore = fake.auth.requests.token.filter(
          (request) => request.grantType === "refresh_token",
        ).length;
        fake.current.url = fake.moved.url;
        const refreshed = yield* client.refreshAfterRejection(INPUT);
        expect(refreshed._tag).toBe("None");
        expect(
          fake.auth.requests.token.filter((request) => request.grantType === "refresh_token"),
        ).toHaveLength(refreshesBefore);
        yield* expectDiscarded(client, fake.store);
      }),
    ),
  );

  it.effect("status deletes the stale tokens and reports the URL change", () =>
    runMovable((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        fake.current.url = fake.moved.url;
        yield* expectDiscarded(client, fake.store);
      }),
    ),
  );

  it.effect("a URL that only differs in spelling keeps the sign-in", () =>
    runMovable((client, fake) =>
      Effect.gen(function* () {
        yield* signIn(client);
        fake.current.url = new URL(fake.mcp.url).toString();
        expect((yield* client.status(INPUT)).state).toBe("signed-in");
        expect(fake.store.stored.has(ACCESS)).toBe(true);
      }),
    ),
  );
});

describe("MCP OAuth status transitions", () => {
  it.effect("is needs-sign-in after a failed sign-in and connected once signed in", () =>
    runClient((client, fake) =>
      Effect.gen(function* () {
        fake.auth.state.accessExpiresIn = 1;
        yield* signIn(client);
        fake.auth.state.failRefresh = true;
        yield* client.accessToken(INPUT);
        expect((yield* client.status(INPUT)).state).toBe("needs-sign-in");
        fake.auth.state.failRefresh = false;
        yield* signIn(client);
        expect((yield* client.status(INPUT)).state).toBe("signed-in");
      }),
    ),
  );
});
