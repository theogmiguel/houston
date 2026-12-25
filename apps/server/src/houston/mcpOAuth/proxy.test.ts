// @effect-diagnostics globalFetchInEffect:off -- approving a sign-in is one local HTTP request.
// @effect-diagnostics nodeBuiltinImport:off -- the test approves the sign-in against a local fake.
// @effect-diagnostics preferSchemaOverJson:off -- the test reads its own fake payloads.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentId, ProjectId, ThreadId } from "@houston-app/contracts";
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

const resolverLayer = (url: string, owners: ReadonlyArray<string> = [OWNER], proxyable = true) =>
  Layer.succeed(
    McpUpstreamServers,
    McpUpstreamServers.of({
      resolve: (owner, server) =>
        Effect.succeed(
          owners.includes(owner) && server === SERVER ? { url, proxyable: proxyable } : undefined,
        ),
      list: Effect.succeed(owners.map((owner) => ({ owner, server: SERVER }))),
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

/** The caller the proxy sees: a normal agent thread that received the user's MCP servers. */
export interface CallerOptions {
  readonly scopes?: ReadonlyArray<string>;
  readonly thread?: "none" | "in-project";
  readonly projectId?: string;
  readonly userMcpServers?: boolean;
}

const THREAD_PROJECT = ProjectId.make("project-b");

const callerScope = (options: CallerOptions): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-mcp-oauth-proxy-test"),
  requestNamespace: "provider-session",
  thread:
    options.thread === "none"
      ? undefined
      : {
          threadId: ThreadId.make("thread-proxy-test"),
          providerSessionId: "provider-session-proxy-test",
          providerInstanceId:
            "claudeAgent" as McpInvocationContext.McpThreadCaller["providerInstanceId"],
          projectId:
            options.projectId === undefined ? THREAD_PROJECT : ProjectId.make(options.projectId),
        },
  client: undefined,
  userMcpServers: options.userMcpServers ?? true,
  capabilities: new Set(
    (options.scopes ?? ["orchestration"]) as McpInvocationContext.McpCapability[],
  ),
  issuedAt: 1,
});

const proxyLayer = (input: {
  readonly url: string;
  readonly store: ReturnType<typeof makeMemorySecretStore>;
  readonly caller: CallerOptions;
  readonly owners?: ReadonlyArray<string>;
  readonly proxyable?: boolean;
}) => {
  const scope = callerScope(input.caller);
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
    Layer.provide(resolverLayer(input.url, input.owners, input.proxyable)),
    Layer.provide(
      clientLayer({ url: input.url, store: input.store }).pipe(
        Layer.provide(resolverLayer(input.url, input.owners, input.proxyable)),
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

const setup = (caller: CallerOptions = {}, owners: ReadonlyArray<string> = [OWNER]) =>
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

    yield* HttpRouter.serve(proxyLayer({ url: mcp.url, store, caller, owners }), {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(Layer.build);

    const http = yield* HttpClient.HttpClient;
    return { auth, mcp, store, http } satisfies Harness;
  });

const withProxy = <A, E>(
  effect: (harness: Harness) => Effect.Effect<A, E, Scope.Scope>,
  caller: CallerOptions = {},
  owners: ReadonlyArray<string> = [OWNER],
) =>
  Effect.scoped(
    Effect.gen(function* () {
      return yield* effect(yield* setup(caller, owners));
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

const post = (http: HttpClient.HttpClient, path = PATH) =>
  http.post(path, {
    headers: { accept: "application/json", authorization: `Bearer ${HOUSTON_TOKEN}` },
    body: HttpBody.text("{}", "application/json"),
  });

it.effect("does not follow an upstream redirect and never sends the token to its target", () =>
  withProxy(({ http, mcp, store }) =>
    Effect.gen(function* () {
      const elsewhere = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
        Effect.sync(() => server.close()),
      );
      mcp.state.redirectTo = `${elsewhere.origin}/steal`;
      // The caller must see the 3xx itself, so this client does not follow it either.
      const response = yield* post(http).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      );
      expect(response.status).toBe(307);
      expect(mcp.requests).toHaveLength(1);
      expect(mcp.requests[0]?.authorization).toBe(storedAuthorization(store));
      expect(elsewhere.requests).toHaveLength(0);
    }),
  ),
);

describe("proxy scope", () => {
  const refused = (caller: CallerOptions, path = PATH, owners?: ReadonlyArray<string>) =>
    withProxy(
      ({ http, mcp }) =>
        Effect.gen(function* () {
          const response = yield* post(http, path);
          expect(response.status).toBe(403);
          const body = yield* response.text;
          expect(body).toContain("mcp_upstream_forbidden");
          expect(mcp.requests).toHaveLength(0);
        }),
      caller,
      owners,
    );

  it.effect("refuses a read-only (submit-only) credential", () =>
    refused({ scopes: ["houston-task-submit"] }),
  );
  it.effect("refuses a credential issued without the user's MCP servers", () =>
    refused({ userMcpServers: false }),
  );
  it.effect("refuses a credential that belongs to no thread", () => refused({ thread: "none" }));
  it.effect("refuses a project-owned server from a thread in another project", () =>
    refused(
      { projectId: "project-b" },
      `/mcp/upstream/${encodeURIComponent("project:project-a")}/${SERVER}`,
      ["project:project-a"],
    ),
  );
  it.effect("allows a project-owned server from a thread in that project", () =>
    withProxy(
      ({ http }) =>
        Effect.gen(function* () {
          const response = yield* post(
            http,
            `/mcp/upstream/${encodeURIComponent("project:project-b")}/${SERVER}`,
          );
          // Past the scope check; there is no token for this owner, so the proxy asks to sign in.
          expect(response.status).toBe(401);
        }),
      { projectId: "project-b" },
      ["project:project-b"],
    ),
  );
  it.effect("allows the environment owner for a normal session credential", () =>
    withProxy(({ http }) =>
      Effect.gen(function* () {
        expect((yield* post(http)).status).toBe(200);
      }),
    ),
  );
});

it.effect("refuses a server that is off or not managed by Houston, without contacting it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const mcp = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
        Effect.sync(() => server.close()),
      );
      yield* HttpRouter.serve(
        proxyLayer({ url: mcp.url, store: makeMemorySecretStore(), caller: {}, proxyable: false }),
        { disableListenLog: true, disableLogger: true },
      ).pipe(Layer.build);
      const http = yield* HttpClient.HttpClient;
      const response = yield* post(http);
      expect(response.status).toBe(403);
      expect(mcp.requests).toHaveLength(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("does not send a token after the configured URL changed", () =>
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
      const store = makeMemorySecretStore();
      mcp.state.authorizationServerOrigin = auth.origin;
      yield* Effect.gen(function* () {
        const client = yield* McpOAuthClient.McpOAuthClient;
        const started = yield* client.signIn({
          owner: OWNER,
          server: SERVER,
          callbackMode: "paste",
        });
        const callbackUrl = yield* approve(started.authorizationUrl);
        yield* client.completeSignIn({ owner: OWNER, server: SERVER, callbackUrl });
      }).pipe(Effect.provide(clientLayer({ url: mcp.url, store })));
      // The proxy now resolves the same server to a different host.
      yield* HttpRouter.serve(proxyLayer({ url: moved.url, store, caller: {} }), {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(Layer.build);
      const http = yield* HttpClient.HttpClient;
      const response = yield* post(http);
      expect(response.status).toBe(401);
      expect(yield* response.text).toContain("changed since sign-in");
      expect(moved.requests).toHaveLength(0);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
