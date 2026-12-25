// @effect-diagnostics globalTimers:off -- the fake delays a refresh with a Node timer.
// @effect-diagnostics nodeBuiltinImport:off -- fakes are plain Node HTTP servers on loopback.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Base64Url from "effect/encoding/Base64Url";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

export const MCP_RESOURCE_PATH = "/mcp";

export const makeMemorySecretStore = () => {
  const stored = new Map<string, Uint8Array>();
  const service = ServerSecretStore.ServerSecretStore.of({
    get: Effect.fn("FakeSecretStore.get")((name) =>
      Effect.sync(() => Option.fromNullishOr(stored.get(name))),
    ),
    set: Effect.fn("FakeSecretStore.set")((name, value) =>
      Effect.sync(() => void stored.set(name, Uint8Array.from(value))),
    ),
    create: Effect.fn("FakeSecretStore.create")((name, value) =>
      Effect.sync(() => void stored.set(name, Uint8Array.from(value))),
    ),
    getOrCreateRandom: Effect.fn("FakeSecretStore.getOrCreateRandom")((name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing !== undefined) return existing;
        const value = new Uint8Array(bytes).fill(7);
        stored.set(name, value);
        return value;
      }),
    ),
    remove: Effect.fn("FakeSecretStore.remove")((name) =>
      Effect.sync(() => void stored.delete(name)),
    ),
  });
  return { service, stored };
};

const listen = (
  handler: (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void,
): Effect.Effect<{ readonly server: NodeHttp.Server; readonly origin: string }, never, never> =>
  Effect.callback((resume) => {
    const server = NodeHttp.createServer(handler);
    server.once("error", () => resume(Effect.die(new Error("fake server failed to listen"))));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        resume(Effect.die(new Error("expected a loopback listener")));
        return;
      }
      resume(Effect.succeed({ server, origin: `http://127.0.0.1:${address.port}` }));
    });
    return Effect.sync(() => server.close());
  });

const readBody = (request: NodeHttp.IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });

const pkce = (verifier: string) =>
  Base64Url.encode(NodeCrypto.createHash("sha256").update(verifier).digest());

export interface FakeOAuthServer {
  readonly origin: string;
  readonly requests: {
    readonly token: Array<{
      readonly grantType: string;
      readonly code: string | null;
      readonly verifier: string | null;
      readonly refreshToken: string | null;
      readonly clientId: string | null;
      readonly authorization: string | undefined;
    }>;
    readonly registrations: Array<Record<string, unknown>>;
    readonly revocations: Array<{ readonly token: string | null; readonly hint: string | null }>;
    readonly authorizationRequests: Array<{
      readonly clientId: string | null;
      readonly redirectUri: string | null;
      readonly codeChallenge: string | null;
      readonly state: string | null;
    }>;
  };
  readonly state: {
    accessExpiresIn: number;
    failRefresh: boolean;
    /** Answers every refresh with this reply, such as a gateway error or an OAuth error code. */
    refreshReply: { readonly status: number; readonly body: string } | null;
    failToken: boolean;
    refreshDelayMs: number;
    noRegistration: boolean;
    oidcOnly: boolean;
    publishRevocation: boolean;
  };
}

export const startFakeOAuthServer = Effect.fn("McpOAuthTestkit.startFakeOAuthServer")(function* () {
  const requests: FakeOAuthServer["requests"] = {
    token: [],
    registrations: [],
    revocations: [],
    authorizationRequests: [],
  };
  const state: FakeOAuthServer["state"] = {
    accessExpiresIn: 3600,
    failRefresh: false,
    refreshReply: null,
    failToken: false,
    refreshDelayMs: 0,
    noRegistration: false,
    oidcOnly: false,
    publishRevocation: true,
  };
  const codes = new Map<string, { readonly challenge: string; readonly redirectUri: string }>();
  let issued = 0;
  let origin = "";

  const metadata = () =>
    JSON.stringify({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      ...(state.noRegistration ? {} : { registration_endpoint: `${origin}/register` }),
      ...(state.publishRevocation ? { revocation_endpoint: `${origin}/revoke` } : {}),
      scopes_supported: ["mcp"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_basic"],
    });

  const json = (response: NodeHttp.ServerResponse, status: number, body: string) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  };

  const { server, origin: listenedOrigin } = yield* listen((request, response) => {
    const url = new URL(request.url ?? "/", origin);
    const path = url.pathname;

    if (
      request.method === "GET" &&
      path === "/.well-known/oauth-authorization-server" &&
      !state.oidcOnly
    ) {
      json(response, 200, metadata());
      return;
    }
    if (request.method === "GET" && path === "/.well-known/openid-configuration") {
      json(response, 200, metadata());
      return;
    }
    if (request.method === "POST" && path === "/register") {
      void readBody(request).then((body) => {
        requests.registrations.push(JSON.parse(body) as Record<string, unknown>);
        json(
          response,
          201,
          JSON.stringify({
            client_id: "dynamic-client",
            token_endpoint_auth_method: "none",
          }),
        );
      });
      return;
    }
    if (request.method === "GET" && path === "/authorize") {
      const clientId = url.searchParams.get("client_id");
      const redirectUri = url.searchParams.get("redirect_uri");
      const codeChallenge = url.searchParams.get("code_challenge");
      const clientState = url.searchParams.get("state");
      requests.authorizationRequests.push({
        clientId,
        redirectUri,
        codeChallenge,
        state: clientState,
      });
      if (redirectUri === null || codeChallenge === null) {
        json(response, 400, JSON.stringify({ error: "invalid_request" }));
        return;
      }
      const code = `code-${++issued}`;
      codes.set(code, { challenge: codeChallenge, redirectUri });
      const location = new URL(redirectUri);
      location.searchParams.set("code", code);
      if (clientState !== null) location.searchParams.set("state", clientState);
      location.searchParams.set("iss", origin);
      response.writeHead(302, { location: location.toString() });
      response.end();
      return;
    }
    if (request.method === "POST" && path === "/token") {
      void readBody(request).then((body) => {
        const form = new URLSearchParams(body);
        const grantType = form.get("grant_type") ?? "";
        const code = form.get("code");
        const verifier = form.get("code_verifier");
        const refreshToken = form.get("refresh_token");
        const clientId = form.get("client_id");
        requests.token.push({
          grantType,
          code,
          verifier,
          refreshToken,
          clientId,
          authorization: request.headers.authorization,
        });
        const issue = () => {
          const n = ++issued;
          json(
            response,
            200,
            JSON.stringify({
              access_token: `SECRET_ACCESS_${n}`,
              token_type: "Bearer",
              expires_in: state.accessExpiresIn,
              refresh_token: `SECRET_REFRESH_${n}`,
            }),
          );
        };
        if (grantType === "authorization_code") {
          const pending = code === null ? undefined : codes.get(code);
          if (
            state.failToken ||
            pending === undefined ||
            verifier === null ||
            pkce(verifier) !== pending.challenge
          ) {
            json(response, 400, JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          if (code !== null) codes.delete(code);
          issue();
          return;
        }
        if (grantType === "refresh_token") {
          if (state.refreshReply !== null) {
            json(response, state.refreshReply.status, state.refreshReply.body);
            return;
          }
          if (state.failRefresh || refreshToken === null) {
            json(response, 400, JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          const wait = () =>
            state.refreshDelayMs > 0 ? setTimeout(issue, state.refreshDelayMs) : issue();
          wait();
          return;
        }
        json(response, 400, JSON.stringify({ error: "unsupported_grant_type" }));
      });
      return;
    }
    if (request.method === "POST" && path === "/revoke") {
      void readBody(request).then((body) => {
        const form = new URLSearchParams(body);
        requests.revocations.push({
          token: form.get("token"),
          hint: form.get("token_type_hint"),
        });
        response.writeHead(200).end();
      });
      return;
    }
    response.writeHead(404).end();
  });

  origin = listenedOrigin;
  return {
    origin,
    requests,
    state,
    close: () => server.close(),
  } satisfies FakeOAuthServer & { readonly close: () => void };
});

export interface FakeMcpServer {
  readonly url: string;
  readonly origin: string;
  readonly requests: Array<{
    readonly method: string;
    readonly authorization: string | undefined;
    readonly sessionId: string | undefined;
    readonly protocolVersion: string | undefined;
    readonly body: string;
  }>;
  readonly state: {
    requireAuthorization: string | undefined;
    challengeMetadataUrl: string | undefined;
    holdSse: boolean;
    /** Rejects the next request with 401, as an upstream rotating its token would. */
    rejectOnce: boolean;
    /** Where this resource serves its protected-resource metadata. */
    protectedResourcePath: string;
    /** The authorization server the protected-resource metadata names. */
    authorizationServerOrigin: string | undefined;
    /** Answers every non-metadata request with a 307 to this address. */
    redirectTo: string | undefined;
    /** Lets the held SSE response write its second event. */
    releaseSse: () => void;
  };
}

export const startFakeMcpServer = Effect.fn("McpOAuthTestkit.startFakeMcpServer")(function* () {
  const requests: FakeMcpServer["requests"] = [];
  let release: (() => void) | undefined;
  const state: FakeMcpServer["state"] = {
    requireAuthorization: undefined,
    challengeMetadataUrl: undefined,
    holdSse: false,
    rejectOnce: false,
    protectedResourcePath: "/.well-known/oauth-protected-resource",
    authorizationServerOrigin: undefined,
    redirectTo: undefined,
    releaseSse: () => {
      release?.();
      release = undefined;
    },
  };

  const { server, origin } = yield* listen((request, response) => {
    void readBody(request).then((body) => {
      const authorization = request.headers.authorization;
      requests.push({
        method: request.method ?? "",
        authorization,
        sessionId: request.headers["mcp-session-id"] as string | undefined,
        protocolVersion: request.headers["mcp-protocol-version"] as string | undefined,
        body,
      });
      if (
        request.method === "GET" &&
        new URL(request.url ?? "/", origin).pathname === state.protectedResourcePath &&
        state.authorizationServerOrigin !== undefined
      ) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            resource: `${origin}${MCP_RESOURCE_PATH}`,
            authorization_servers: [state.authorizationServerOrigin],
            scopes_supported: ["mcp"],
          }),
        );
        return;
      }
      if (state.redirectTo !== undefined) {
        response.writeHead(307, { location: state.redirectTo });
        response.end();
        return;
      }
      if (state.rejectOnce) {
        state.rejectOnce = false;
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "token_expired" }));
        return;
      }
      if (
        state.requireAuthorization !== undefined &&
        authorization !== state.requireAuthorization
      ) {
        response.writeHead(401, {
          "content-type": "application/json",
          ...(state.challengeMetadataUrl === undefined
            ? {}
            : { "www-authenticate": `Bearer resource_metadata="${state.challengeMetadataUrl}"` }),
        });
        response.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const headers = {
        "mcp-session-id": "upstream-session-1",
        "mcp-protocol-version": "2025-06-18",
        "x-received-mcp-session-id": String(request.headers["mcp-session-id"] ?? ""),
        "x-received-mcp-protocol-version": String(request.headers["mcp-protocol-version"] ?? ""),
      };
      if (request.method === "DELETE") {
        response.writeHead(204, headers).end();
        return;
      }
      if (
        request.method === "GET" ||
        String(request.headers.accept).includes("text/event-stream")
      ) {
        response.writeHead(200, {
          ...headers,
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        });
        response.write(`data: ${JSON.stringify({ event: "first" })}\n\n`);
        if (state.holdSse) {
          release = () => {
            response.write(`data: ${JSON.stringify({ event: "second" })}\n\n`);
            response.end();
          };
          return;
        }
        response.end();
        return;
      }
      response.writeHead(200, { ...headers, "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { body } }));
    });
  });

  return {
    url: `${origin}${MCP_RESOURCE_PATH}`,
    origin,
    requests,
    state,
    close: () => server.close(),
  } satisfies FakeMcpServer & { readonly close: () => void };
});
