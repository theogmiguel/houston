// @effect-diagnostics globalFetchInEffect:off -- approving a sign-in is one local HTTP request.
// @effect-diagnostics nodeBuiltinImport:off -- the test approves the sign-in against a local fake.
// @effect-diagnostics preferSchemaOverJson:off -- the test reads its own fake payloads.
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentId } from "@houston-app/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpBody, HttpRouter } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpOAuthClient from "./client.ts";
import * as McpOAuthProxy from "./proxy.ts";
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
const HOUSTON_TOKEN = "houston-provider-token-without-dots";
const PATH = `/mcp/upstream/${OWNER}/${SERVER}`;

const resolverLayer = (url: string) =>
  Layer.succeed(
    McpUpstreamServers,
    McpUpstreamServers.of({
      resolve: (owner, server) =>
        Effect.succeed(owner === OWNER && server === SERVER ? { url } : undefined),
    }),
  );

const clientLayer = (input: {
  readonly url: string;
  readonly store: ReturnType<typeof makeMemorySecretStore>;
}) =>
  McpOAuthClient.layer.pipe(
    Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, input.store.service)),
    Layer.provide(resolverLayer(input.url)),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeCrypto.layer),
  );

const proxyLayer = (input: {
  readonly url: string;
  readonly store: ReturnType<typeof makeMemorySecretStore>;
  readonly scopes: ReadonlyArray<string>;
}) => {
  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-mcp-oauth-proxy-test"),
    requestNamespace: "provider-session",
    thread: undefined,
    client: undefined,
    capabilities: new Set(input.scopes as McpInvocationContext.McpCapability[]),
    issuedAt: 1,
  };
  return McpOAuthProxy.makeProxyRouteLayer().pipe(
    Layer.provide(
      Layer.succeed(
        McpHttpServer.McpRequestAuthenticator,
        McpHttpServer.McpRequestAuthenticator.of({
          authenticate: (request) =>
            Effect.succeed(
              request.headers.authorization === `Bearer ${HOUSTON_TOKEN}` ? scope : undefined,
            ),
        }),
      ),
    ),
    Layer.provide(resolverLayer(input.url)),
    Layer.provide(
      clientLayer({ url: input.url, store: input.store }).pipe(
        Layer.provide(resolverLayer(input.url)),
      ),
    ),
    Layer.provide(FetchHttpClient.layer),
  );
};

const approve = (authorizationUrl: string) =>
  Effect.promise(async () => {
    const response = await fetch(authorizationUrl, { redirect: "manual" });
    const location = response.headers.get("location");
    if (location === null) throw new Error(`authorize returned HTTP ${response.status}`);
    return location;
  });

const ACCESS_SECRET_NAME = `mcp-oauth-${OWNER}-${SERVER}-access`;

/** The bearer the proxy should send, read the same way the client stored it. */
const storedAuthorization = (store: ReturnType<typeof makeMemorySecretStore>): string => {
  const bytes = store.stored.get(ACCESS_SECRET_NAME);
  if (bytes === undefined) throw new Error("no access token was stored");
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
    token: string;
    tokenType: string;
  };
  return `${parsed.tokenType} ${parsed.token}`;
};

interface Harness {
  readonly auth: FakeOAuthServer;
  readonly mcp: FakeMcpServer;
  readonly store: ReturnType<typeof makeMemorySecretStore>;
  readonly http: HttpClient.HttpClient;
}

const setup = (scopes: ReadonlyArray<string> = ["orchestration"]) =>
  Effect.gen(function* () {
    const auth = yield* Effect.acquireRelease(startFakeOAuthServer(), (server) =>
      Effect.sync(() => server.close()),
    );
    const mcp = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
      Effect.sync(() => server.close()),
    );
    const store = makeMemorySecretStore();
    mcp.state.authorizationServerOrigin = auth.origin;

    yield* Effect.gen(function* () {
      const client = yield* McpOAuthClient.McpOAuthClient;
      const started = yield* client.signIn({ owner: OWNER, server: SERVER, callbackMode: "paste" });
      const callbackUrl = yield* approve(started.authorizationUrl);
      yield* client.completeSignIn({ owner: OWNER, server: SERVER, callbackUrl });
    }).pipe(Effect.provide(clientLayer({ url: mcp.url, store })));
    // Discovery probed the upstream during sign-in; only proxy traffic is under test.
    mcp.requests.length = 0;

    yield* HttpRouter.serve(proxyLayer({ url: mcp.url, store, scopes }), {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.build);

    const http = yield* HttpClient.HttpClient;
    return { auth, mcp, store, http } satisfies Harness;
  });

const withProxy = <A, E>(effect: (harness: Harness) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.scoped(
    Effect.gen(function* () {
      return yield* effect(yield* setup());
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest));

it.effect("rejects a request without a Houston MCP credential", () =>
  withProxy(({ http, mcp }) =>
    Effect.gen(function* () {
      const response = yield* http.post(PATH, {
        headers: { accept: "application/json" },
        body: HttpBody.text("{}", "application/json"),
      });
      expect(response.status).toBe(401);
      expect(response.headers["www-authenticate"]).toBe("Bearer");
      expect(mcp.requests).toHaveLength(0);
    }),
  ),
);

it.effect("replaces the caller's credential, passes the session and protocol headers through", () =>
  withProxy(({ http, mcp, store }) =>
    Effect.gen(function* () {
      const expected = storedAuthorization(store);
      mcp.state.requireAuthorization = expected;
      const response = yield* http.post(PATH, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${HOUSTON_TOKEN}`,
          "mcp-session-id": "client-session",
          "mcp-protocol-version": "2025-06-18",
        },
        body: HttpBody.text(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, "application/json"),
      });
      expect(response.status).toBe(200);
      expect(mcp.requests).toHaveLength(1);
      expect(mcp.requests[0]?.authorization).toBe(expected);
      expect(mcp.requests[0]?.authorization).not.toBe(`Bearer ${HOUSTON_TOKEN}`);
      expect(mcp.requests[0]?.sessionId).toBe("client-session");
      expect(mcp.requests[0]?.protocolVersion).toBe("2025-06-18");
      expect(response.headers["x-received-mcp-session-id"]).toBe("client-session");
    }),
  ),
);

it.effect("streams upstream SSE without buffering", () =>
  withProxy(({ http, mcp, store }) =>
    Effect.gen(function* () {
      mcp.state.requireAuthorization = storedAuthorization(store);
      mcp.state.holdSse = true;
      const response = yield* http.post(PATH, {
        headers: {
          accept: "text/event-stream",
          authorization: `Bearer ${HOUSTON_TOKEN}`,
        },
        body: HttpBody.text(`{"jsonrpc":"2.0","id":1,"method":"tools/call"}`, "application/json"),
      });
      expect(response.status).toBe(200);

      const chunks = yield* Queue.unbounded<string>();
      const finished = yield* Deferred.make<void>();
      yield* response.stream.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) => Queue.offer(chunks, chunk)),
        Effect.ensuring(Deferred.succeed(finished, undefined)),
        Effect.forkScoped,
      );

      // The first event arrives while the fake still holds the second, so nothing buffered.
      const first = yield* Queue.take(chunks).pipe(Effect.timeoutOption("2 seconds"));
      expect(first._tag).toBe("Some");
      expect(first._tag === "Some" ? first.value : "").toContain('"first"');
      expect(mcp.state.holdSse).toBe(true);

      mcp.state.releaseSse();
      yield* Deferred.await(finished).pipe(Effect.timeout("2 seconds"));
    }),
  ),
);

it.effect("refreshes once after an upstream 401 and retries with the new token", () =>
  withProxy(({ http, mcp, auth }) =>
    Effect.gen(function* () {
      mcp.state.rejectOnce = true;
      const before = auth.requests.token.filter(
        (request) => request.grantType === "refresh_token",
      ).length;
      const response = yield* http.post(PATH, {
        headers: { accept: "application/json", authorization: `Bearer ${HOUSTON_TOKEN}` },
        body: HttpBody.text("{}", "application/json"),
      });
      expect(response.status).toBe(200);
      const refreshAfter = auth.requests.token.filter(
        (request) => request.grantType === "refresh_token",
      ).length;
      expect(refreshAfter - before).toBe(1);
      expect(mcp.requests).toHaveLength(2);
      expect(mcp.requests[0]?.authorization).not.toBe(mcp.requests[1]?.authorization);
      const body = yield* response.text;
      expect(body).not.toContain("SECRET_ACCESS_");
    }),
  ),
);

it.effect("answers needs-sign-in when the refresh is refused, without leaking a token", () =>
  withProxy(({ http, mcp, auth }) =>
    Effect.gen(function* () {
      mcp.state.rejectOnce = true;
      auth.state.failRefresh = true;
      const response = yield* http.post(PATH, {
        headers: { accept: "application/json", authorization: `Bearer ${HOUSTON_TOKEN}` },
        body: HttpBody.text("{}", "application/json"),
      });
      expect(response.status).toBe(401);
      const body = yield* response.text;
      expect(body).toContain("needs_sign_in");
      expect(body).not.toContain("SECRET_ACCESS_");
      expect(body).not.toContain("SECRET_REFRESH_");
    }),
  ),
);
